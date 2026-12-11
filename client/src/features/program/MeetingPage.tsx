import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, FilePlus2, GripVertical, Lock, Megaphone, Wand2, Plus, Printer, Save, Trash2, X } from 'lucide-react';
import { campDayMinute, formatDate, MEETING_RESPONSIBLE_PRESETS, meetingResponsibleLabel, meetingSchema, modelDayFor, sameMoment, splitMeetingNotes } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { adultName, useAdults } from '../../lib/queries';
import { useToast } from '../../lib/toast';
import { Button, Card, ConfirmButton, Empty, ErrorBox, Field, Input, LinkButton, Loading, PageHeader, Select, Textarea } from '../../components/ui';
import { UnitSelect, useProgramUnit } from './common';
import { ColorSwatches, momentStyle } from '../../components/MomentColors';
import { useModelDay } from '../camps/ModelDay';
import { ModelAsk } from '../camps/CampGridCard';
import type { MeetingItemRow, MeetingResponse, SheetSummary } from './types';
import { draftDates, draftWhen, readDraft, removeDraft, writeDraft, type MeetingDraft } from './meetingDraft';
import { DuplicateMeetingDialog, longDay } from './MeetingDuplicate';
import { EndTime } from '../../components/EndTime';
import { dayAfter, durationText, endOf } from '../../lib/timeRange';
import { reorderMoments } from './reorderMoments';

interface Row {
  key: number;
  time: string;
  activitySheetId: string;
  title: string;
  responsibleAdultId: string;
  /** Responsable escrito a mano (párroco, Jefatura, dos personas…). */
  responsibleText: string;
  /** Está eligiendo «Otro»: muestra el campo para escribir. */
  other: boolean;
  durationMin: string;
  notes: string;
  materials: string;
  /** Color en el cronograma (clave de la paleta). */
  color: string | null;
}

/** Las fechas de un campamento, de la primera a la última. */
function campDates(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 62) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** El próximo sábado (o hoy, si es sábado). */
function upcomingSaturday() {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  return iso(d);
}
/** Suma minutos a una hora HH:MM. */
const addMinutes = (time: string, m: number) => {
  const [h, mm] = time.split(':').map(Number);
  const t = (h * 60 + mm + m) % (24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
const isTime = (t: string) => /^\d{2}:\d{2}$/.test(t);
/**
 * Minuto del día para ordenar. La madrugada (antes de las 05:00) cuenta como el final del día: en un campamento,
 * el juego nocturno de las 00:30 va después de la velada, no antes del desayuno.
 */
const dayMinute = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h < 5 ? h + 24 : h) * 60 + m;
};
/** Minutos entre dos horas HH:MM (null si falta alguna o la segunda no es posterior). */
const minutesBetween = (from: string, to: string) => {
  if (!isTime(from) || !isTime(to)) return null;
  const d = dayMinute(to) - dayMinute(from);
  return d > 0 && d <= 600 ? d : null;
};
/** Ordena por hora los momentos que la tienen; los que todavía no tienen hora quedan en su lugar. */
function sortByTime<T extends { time: string }>(rs: T[]): T[] {
  const timed = rs
    .map((r, i) => ({ r, i }))
    .filter((x) => isTime(x.r.time))
    .sort((a, b) => dayMinute(a.r.time) - dayMinute(b.r.time) || a.i - b.i)
    .map((x) => x.r);
  let k = 0;
  const out = rs.map((r) => (isTime(r.time) ? timed[k++] : r));
  return out.every((r, i) => r === rs[i]) ? rs : out;
}

let seq = 0;
const toRow = (i: MeetingItemRow): Row => {
  // Momentos viejos con el responsable y los materiales escritos en las notas: pasan a su campo
  const old = splitMeetingNotes(i.notes, { who: !!i.responsibleAdultId || !!i.responsibleText, materials: !!i.materials });
  return {
  key: ++seq,
  time: i.time ? i.time.slice(0, 5) : '',
  activitySheetId: i.activitySheetId ?? '',
  title: i.title ?? '',
  responsibleAdultId: i.responsibleAdultId ?? '',
  responsibleText: i.responsibleAdultId ? '' : i.responsibleText || old.who,
  other: !i.responsibleAdultId && !!(i.responsibleText || old.who),
  durationMin: i.durationMin?.toString() ?? '',
  notes: old.notes,
  materials: i.materials || old.materials,
  color: i.color ?? null,
  };
};
const emptyRow = (time = ''): Row => ({ key: ++seq, time, activitySheetId: '', title: '', responsibleAdultId: '', responsibleText: '', other: false, durationMin: '', notes: '', materials: '', color: null });

/** Un momento tal como queda en el borrador (sin la clave interna de la pantalla). */
type DraftRow = Omit<Row, 'key'>;
const toDraftRow = ({ key: _key, ...r }: Row): DraftRow => r;
const fromDraftRow = (r: DraftRow): Row => ({ ...emptyRow(), ...r, key: ++seq });
/** Firma de lo guardado: cada vez que alguien guarda, los momentos se vuelven a crear y cambia. */
const savedSig = (p: MeetingResponse['program']) => (p ? `${p.id}:${p.items.map((i) => i.id ?? '').join(',')}:${p.notes ?? ''}` : 'nuevo');
const sameDraft = (d: MeetingDraft<DraftRow>, rows: Row[], notes: string) => d.notes === notes && JSON.stringify(d.rows) === JSON.stringify(rows.map(toDraftRow));

type GridItem = { time: string; title: string; durationMin: number | null; color?: string | null };
const gridEnd = (g: GridItem) => {
  const r = endOf(g.time, g.durationMin);
  return r ? `${r.end}${r.days ? ` (${r.days === 1 ? 'día siguiente' : `${r.days} días después`})` : ''}` : '';
};
/** Un momento de la grilla común del Grupo: fijo (se cambia en el campamento del Grupo). */
function GridLine({ g }: { g: GridItem }) {
  return (
    <div className={`meeting-item grid-line${g.color ? ' mc colored' : ''}`} style={momentStyle(g.color)}>
      <div className="meeting-summary is-fixed" title="Es de la grilla común del Grupo: se cambia en el campamento del Grupo">
        <span className="ms-time">
          {g.time}
          {g.durationMin ? <span className="ms-end"> a {gridEnd(g)}</span> : null}
        </span>
        <span className="ms-what">
          <strong>{g.title}</strong>
          <span className="ms-sheet">Grilla del Grupo</span>
        </span>
        <span className="ms-who">Todos</span>
        <span className="ms-dur">{durationText(g.durationMin)}</span>
        <span className="ms-icons">
          <Lock className="ms-lock" aria-label="Fijo" />
        </span>
      </div>
    </div>
  );
}
/** Un momento que empezó el día anterior y sigue hoy (el viaje de vuelta que sale a la noche y llega a la mañana). */
interface Carried {
  title: string;
  from: string;
  fromDate: string;
  end: string | null;
  who: string;
  color: string | null;
}
function CarryLine({ c }: { c: Carried }) {
  return (
    <div className={`meeting-item grid-line${c.color ? ' mc colored' : ''}`} style={momentStyle(c.color)}>
      <div className="meeting-summary is-fixed" title="Empezó el día anterior: se cambia en ese día">
        <span className="ms-time">{c.end ? <>hasta {c.end}</> : 'Todo el día'}</span>
        <span className="ms-what">
          <strong>{c.title}</strong>
          <span className="ms-sheet">
            Sigue del {dayAfter(c.fromDate, 0)} (desde las {c.from})
          </span>
        </span>
        <span className="ms-who">{c.who}</span>
        <span className="ms-dur" />
        <span className="ms-icons">
          <Lock className="ms-lock" aria-label="Del día anterior" />
        </span>
      </div>
    </div>
  );
}

/** Intercala los momentos de la grilla entre los de la unidad, por hora (los de la unidad sin hora quedan donde están). */
function interleave<R, G extends { time: string }>(rows: R[], grid: G[], timeOf: (r: R) => string): ({ kind: 'r'; r: R; i: number } | { kind: 'g'; g: G })[] {
  const out: ({ kind: 'r'; r: R; i: number } | { kind: 'g'; g: G })[] = [];
  let gi = 0;
  rows.forEach((r, i) => {
    const t = timeOf(r);
    if (/^\d{2}:\d{2}$/.test(t)) while (gi < grid.length && campDayMinute(grid[gi].time) <= campDayMinute(t)) out.push({ kind: 'g', g: grid[gi++] });
    out.push({ kind: 'r', r, i });
  });
  while (gi < grid.length) out.push({ kind: 'g', g: grid[gi++] });
  return out;
}

/** Programa → Programa del sábado: la grilla de la reunión de una unidad, con fichas o momentos sueltos. */
export function MeetingPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const { unitId, setUnitId, unit, options, loading } = useProgramUnit('view');
  const date = params.get('date') || upcomingSaturday();
  const setDate = (d: string) => {
    if (d !== date && dirtyRef.current) toast.info(`Lo que no guardaste del ${formatDate(date)} quedó como borrador: lo encontrás al volver a ese día`);
    const n = new URLSearchParams(params);
    n.set('date', d);
    if (unitId) n.set('unitId', unitId);
    setParams(n, { replace: true });
  };
  const q = useQuery({
    queryKey: ['program-meeting', unitId, date],
    queryFn: () => api.get<MeetingResponse>(`/program/meetings${qs({ unitId, date })}`),
    enabled: !!unitId && !!date,
    refetchOnWindowFocus: false,
  });
  // El día anterior: lo que empezó ahí y termina hoy (un viaje de noche) se muestra al principio
  const prevDate = useMemo(() => {
    const d = new Date(`${date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }, [date]);
  const prevQ = useQuery({
    queryKey: ['program-meeting', unitId, prevDate],
    queryFn: () => api.get<MeetingResponse>(`/program/meetings${qs({ unitId, date: prevDate })}`),
    enabled: !!unitId && !!date,
    refetchOnWindowFocus: false,
  });
  const carried: Carried[] = (prevQ.data?.program?.items ?? []).flatMap((i) => {
    const r = endOf(i.time, i.durationMin);
    if (!r || r.days < 1 || !i.time) return [];
    return [{ title: i.title?.trim() || i.sheet?.name || 'Momento', from: i.time.slice(0, 5), fromDate: prevDate, end: r.days === 1 ? r.end : null, who: meetingResponsibleLabel(i), color: i.color ?? null }];
  });
  const dates = useQuery({ queryKey: ['program-meeting-dates', unitId], queryFn: () => api.get<string[]>(`/program/meetings/dates${qs({ unitId })}`), enabled: !!unitId });
  const sheets = useQuery({ queryKey: ['program-sheets', unitId, '', ''], queryFn: () => api.get<SheetSummary[]>(`/program/sheets${qs({ unitId })}`), enabled: !!unitId });
  const canEdit = !!q.data?.canEdit;
  const adults = useAdults(canEdit);

  const [rows, setRows] = useState<Row[]>([]);
  const [notes, setNotes] = useState('');
  const [dirty, setDirty] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  /** El momento que se está editando: los demás quedan plegados en un renglón resumen. */
  const [openKey, setOpenKey] = useState<number | null>(null);
  const linked = useRef<string | null>(null);
  const navigate = useNavigate();
  const { can, me } = useAuth();
  const userId = me?.user.id ?? '';
  /** El borrador que se recuperó al entrar (o el que quedó viejo porque alguien guardó después). */
  const [draftNote, setDraftNote] = useState<{ savedAt: string; stale?: MeetingDraft<DraftRow> } | null>(null);
  /** De qué unidad y día son las filas que se están editando, y cómo estaba lo guardado al cargarlas. */
  const loadedFor = useRef<{ unitId: string; date: string; base: string } | null>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty && canEdit;
  const [dupOpen, setDupOpen] = useState(false);

  // Cargar lo guardado cada vez que cambia la unidad, la fecha o vuelve del servidor.
  useEffect(() => {
    if (!q.data) return;
    const p = q.data.program;
    // Siempre en orden de hora, y todo plegado: se ve el día entero de un vistazo
    let loaded = sortByTime(p ? p.items.map(toRow) : []);
    const base = savedSig(p);
    loadedFor.current = unitId ? { unitId, date, base } : null;
    setNotes(p?.notes ?? '');
    setDirty(false);
    setRowErrors({});
    setOpenKey(null);
    setDraftNote(null);
    // Vuelve de crear una ficha para un momento (?vincular=<ficha>&fila=<n>): se vincula y se guarda solo
    const link = params.get('vincular');
    const fila = Number(params.get('fila'));
    if (link && linked.current !== link) {
      linked.current = link;
      const n = new URLSearchParams(params);
      n.delete('vincular');
      n.delete('fila');
      setParams(n, { replace: true });
      if (Number.isInteger(fila) && loaded[fila] && !loaded[fila].activitySheetId) {
        loaded = loaded.map((r, j) => (j === fila ? { ...r, activitySheetId: link } : r));
        setRows(loaded);
        void persist(loaded, p?.notes ?? '', 'Ficha creada y vinculada al momento');
        return;
      }
    }
    // Lo que se dejó sin guardar en este día: vuelve tal cual (si nadie guardó después)
    const draft = q.data.canEdit && unitId ? readDraft<DraftRow>(userId, unitId, date) : null;
    if (draft) {
      if (sameDraft(draft, loaded, p?.notes ?? '')) removeDraft(userId, unitId, date);
      else if (draft.base === base) {
        setRows(sortByTime(draft.rows.map(fromDraftRow)));
        setNotes(draft.notes);
        setDirty(true);
        setDraftNote({ savedAt: draft.savedAt });
        return;
      } else setDraftNote({ savedAt: draft.savedAt, stale: draft });
    }
    setRows(loaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, unitId, date]);

  // Mientras hay cambios sin guardar, quedan como borrador en este navegador (del día que se está editando)
  useEffect(() => {
    const at = loadedFor.current;
    if (!dirty || !canEdit || !at) return;
    writeDraft<DraftRow>(userId, at.unitId, at.date, { rows: rows.map(toDraftRow), notes, base: at.base, savedAt: new Date().toISOString() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, notes, dirty]);
  /** Vuelve a lo guardado y tira el borrador. */
  const discardDraft = () => {
    removeDraft(userId, unitId, date);
    const p = q.data?.program ?? null;
    if (loadedFor.current) loadedFor.current.base = savedSig(p);
    setRows(sortByTime(p ? p.items.map(toRow) : []));
    setNotes(p?.notes ?? '');
    setDirty(false);
    setRowErrors({});
    setOpenKey(null);
    setDraftNote(null);
    toast.ok('Borrador descartado');
  };
  /** Recupera un borrador aunque después alguien haya guardado: al guardarlo, reemplaza lo de ellos. */
  const recoverStaleDraft = () => {
    const d = draftNote?.stale;
    if (!d) return;
    if (loadedFor.current) loadedFor.current.base = savedSig(q.data?.program ?? null);
    setRows(sortByTime(d.rows.map(fromDraftRow)));
    setNotes(d.notes);
    setDirty(true);
    setOpenKey(null);
    setDraftNote({ savedAt: d.savedAt });
  };
  const otherDrafts = useMemo(
    () => (canEdit ? draftDates(userId, unitId).filter((d) => d !== date) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId, unitId, date, canEdit, dirty],
  );

  const sheetById = useMemo(() => new Map((sheets.data ?? []).map((s) => [s.id, s])), [sheets.data]);
  // Momentos que se pisan con el siguiente: terminan después de que el otro empieza
  const overlaps = useMemo(() => {
    const out = new Map<number, string>();
    rows.forEach((r, i) => {
      const next = rows[i + 1];
      const n = Number(r.durationMin);
      if (!next || !n || !/^\d{2}:\d{2}$/.test(r.time) || !/^\d{2}:\d{2}$/.test(next.time)) return;
      const gap = minutesBetween(r.time, next.time);
      const end = addMinutes(r.time, n);
      const name = next.title.trim() || sheetById.get(next.activitySheetId)?.name || 'el siguiente momento';
      if (gap === null) out.set(r.key, `Empieza a la misma hora o después que «${name}» (${next.time}): revisá el orden.`);
      else if (n > gap) out.set(r.key, `Se pisa ${n - gap} min con «${name}»: termina a las ${end} y el otro empieza a las ${next.time}.`);
    });
    return out;
  }, [rows, sheetById]);
  const sheetGroups = useMemo(() => {
    const all = sheets.data ?? [];
    return {
      today: all.filter((s) => s.date === date),
      others: all.filter((s) => s.date !== date).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
    };
  }, [sheets.data, date]);
  const adultOptions = useMemo(() => (adults.data ?? []).filter((a) => a.status !== 'baja').sort((a, b) => a.lastName.localeCompare(b.lastName)), [adults.data]);
  // Primero los de la unidad; después el resto del Grupo (un sinodal de otra unidad que viene a dar un taller)
  const unitAdults = useMemo(() => adultOptions.filter((a) => (a.assignments ?? []).some((c) => c.unitId === unitId)), [adultOptions, unitId]);
  const otherAdults = useMemo(() => adultOptions.filter((a) => !unitAdults.includes(a)), [adultOptions, unitAdults]);
  const pickResponsible = (key: number, value: string) => {
    if (value === '__otro') update(key, { responsibleAdultId: '', other: true });
    else if (value.startsWith('txt:')) update(key, { responsibleAdultId: '', other: true, responsibleText: value.slice(4) });
    else update(key, { responsibleAdultId: value, other: false, responsibleText: '' });
  };

  const update = (key: number, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  /**
   * Cambiar la hora de inicio corre el momento entero (dura lo mismo, termina más tarde o más temprano). Los demás no
   * se tocan: si se pisan, se avisa abajo. Si todavía no tenía hora de fin, dura hasta que empieza el siguiente.
   */
  const changeTime = (key: number, time: string) => {
    setRows((rs) => {
      const i = rs.findIndex((r) => r.key === key);
      if (i < 0) return rs;
      const r = rs[i];
      const next = rs[i + 1];
      const fill = isTime(time) && r.durationMin === '' && next ? minutesBetween(time, next.time) : null;
      return rs.map((x, j) => (j === i ? { ...x, time, ...(fill ? { durationMin: String(fill) } : {}) } : x));
    });
    setDirty(true);
  };
  /**
   * Cambiar la hora de fin: si el siguiente empezaba justo cuando este terminaba (iban pegados), se corre con él para
   * seguir pegado. Si había un hueco entre los dos, no se toca.
   */
  const changeDuration = (key: number, durationMin: string) => {
    setRows((rs) => {
      const i = rs.findIndex((r) => r.key === key);
      if (i < 0) return rs;
      const n = Number(durationMin);
      const start = rs[i].time;
      const old = Number(rs[i].durationMin);
      const next = rs[i + 1];
      const glued = isTime(start) && old > 0 && old <= 600 && !!next && next.time === addMinutes(start, old);
      const shift = glued && durationMin !== '' && Number.isFinite(n) && n > 0 && n <= 600;
      return rs.map((r, j) => (j === i ? { ...r, durationMin } : j === i + 1 && shift ? { ...r, time: addMinutes(start, n) } : r));
    });
    setDirty(true);
  };
  /** Acomoda los momentos por hora (al salir del campo de hora o de minutos, y antes de guardar). */
  const resort = () => setRows((rs) => sortByTime(rs));
  /**
   * Mover un momento a otro lugar (arrastrándolo o con las flechas). Como el orden lo da la hora, se recalculan las
   * horas del tramo que cambió: uno detrás del otro, cada uno con su duración (ver reorderMoments).
   */
  const moveTo = (from: number, to: number) => {
    const r = reorderMoments(rows, from, to);
    if (r.rows === rows) return;
    setRows(r.rows);
    setDirty(true);
    if (r.untimed) toast.info(r.untimed === 1 ? 'Un momento quedó sin hora: ponésela a mano.' : `${r.untimed} momentos quedaron sin hora: ponéselas a mano.`);
  };
  const canMove = (i: number, d: -1 | 1) => !!rows[i] && !!rows[i + d];
  const move = (i: number, d: -1 | 1) => {
    if (canMove(i, d)) moveTo(i, i + d);
  };

  // Arrastrar un momento desde su manija (con el mouse o con el dedo). Mientras se arrastra, el momento sigue al
  // puntero y los otros se corren para dejarle lugar; al soltarlo se mueve. Cerca del borde de la pantalla, se desplaza sola.
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ key: number; from: number; to: number; dy: number; h: number } | null>(null);
  const dragRef = useRef<{ key: number; from: number; to: number; startY: number; clientY: number; mid: number; others: number[]; raf: number } | null>(null);
  const followPointer = (clientY: number) => {
    const d = dragRef.current;
    if (!d) return;
    d.clientY = clientY;
    const dy = clientY + window.scrollY - d.startY;
    const center = d.mid + dy;
    d.to = d.others.filter((m) => m < center).length;
    const to = d.to;
    setDrag((x) => (x && (x.dy !== dy || x.to !== to) ? { ...x, dy, to } : x));
  };
  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, key: number, from: number) => {
    if (e.button !== 0 || rows.length < 2 || !listRef.current) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId); // así los movimientos siguen llegando aunque el dedo salga de la manija
    } catch {
      /* sin captura igual anda mientras el puntero pase por la manija */
    }
    const sy = window.scrollY;
    const boxes = [...listRef.current.querySelectorAll<HTMLElement>('[data-row-key]')].map((el) => {
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { key: Number(el.dataset.rowKey), mid: b.top + sy + b.height / 2, h: b.height + Math.max(parseFloat(cs.marginTop) || 0, parseFloat(cs.marginBottom) || 0) };
    });
    const me = boxes.find((b) => b.key === key);
    if (!me) return;
    const d = { key, from, to: from, startY: e.clientY + sy, clientY: e.clientY, mid: me.mid, others: boxes.filter((b) => b.key !== key).map((b) => b.mid), raf: 0 };
    dragRef.current = d;
    setDrag({ key, from, to: from, dy: 0, h: me.h });
    document.body.classList.add('is-dragging');
    const edge = 72;
    const tick = () => {
      if (dragRef.current !== d) return;
      const y = d.clientY;
      const v = y < edge ? -Math.ceil((edge - y) / 6) : y > window.innerHeight - edge ? Math.ceil((y - (window.innerHeight - edge)) / 6) : 0;
      if (v) {
        window.scrollBy(0, v);
        followPointer(y);
      }
      d.raf = requestAnimationFrame(tick);
    };
    d.raf = requestAnimationFrame(tick);
  };
  const endDrag = (drop: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    dragRef.current = null;
    document.body.classList.remove('is-dragging');
    setDrag(null);
    if (drop && d.to !== d.from) moveTo(d.from, d.to);
  };
  useEffect(() => () => document.body.classList.remove('is-dragging'), []);
  /** Con el teclado, desde la manija: flechas arriba y abajo (Escape suelta sin mover). */
  const gripKey = (e: React.KeyboardEvent<HTMLButtonElement>, key: number, i: number) => {
    if (e.key === 'Escape') return endDrag(false);
    const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!d || !canMove(i, d)) return;
    e.preventDefault();
    moveTo(i, i + d);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`[data-row-key="${key}"] .ms-grip`)?.focus());
  };
  /** Mientras se arrastra: cuánto se corre cada momento (el arrastrado sigue al puntero; los del medio le dejan lugar). */
  const dragShift = (key: number, i: number) => {
    if (!drag) return 0;
    if (drag.key === key) return drag.dy;
    if (drag.from < drag.to) return i > drag.from && i <= drag.to ? -drag.h : 0;
    return i >= drag.to && i < drag.from ? drag.h : 0;
  };
  const sortable = rows.length > 1;
  const add = () => {
    // Empieza cuando termina el último momento con hora; queda abierto para completarlo y los demás se pliegan
    const last = [...rows].reverse().find((r) => isTime(r.time));
    const next = last ? (Number(last.durationMin) > 0 ? addMinutes(last.time, Number(last.durationMin)) : '') : rows.length ? '' : '14:30';
    const row = emptyRow(next);
    setRows(sortByTime([...rows, row]));
    setOpenKey(row.key);
    setDirty(true);
    requestAnimationFrame(() => document.querySelector('.meeting-item.open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const remove = (key: number) => {
    setRows((rs) => rs.filter((r) => r.key !== key));
    setDirty(true);
  };
  /** Crear la ficha REME de un momento: guarda lo que haya cambiado, abre la ficha nueva y al volver queda vinculada. */
  const createSheetFor = async (i: number) => {
    const r = rows[i];
    if (dirty && !(await persist(rows, notes))) return;
    navigate(`/programa/fichas/nueva${qs({ unitId, date, nombre: r.title.trim(), min: r.durationMin, volver: 'sabado', fila: String(i) })}`);
  };
  const canCreateSheet = !!unitId && can('activities', 'create', unitId);
  const pickSheet = (key: number, id: string) => {
    const s = sheetById.get(id);
    const row = rows.find((r) => r.key === key);
    update(key, { activitySheetId: id, ...(s?.durationMin && !row?.durationMin ? { durationMin: String(s.durationMin) } : {}) });
  };

  /** Guarda el programa (las filas que se le pasan). Devuelve si salió bien. */
  const payloadFor = (rowsArg: Row[], notesArg: string, dateArg: string) => ({
    unitId,
    date: dateArg,
    notes: notesArg,
    items: rowsArg.map((r) => ({
      time: r.time,
      activitySheetId: r.activitySheetId || null,
      title: r.title,
      responsibleAdultId: r.responsibleAdultId || null,
      responsibleText: r.responsibleAdultId ? null : r.responsibleText.trim() || null,
      durationMin: r.durationMin,
      notes: r.notes,
      materials: r.materials,
      color: r.color,
    })),
  });
  const persist = async (rowsArg: Row[], notesArg: string, okMessage = 'Programa guardado'): Promise<boolean> => {
    const payload = payloadFor(rowsArg, notesArg, date);
    const check = meetingSchema.safeParse(payload);
    if (!check.success) {
      const errs: Record<number, string> = {};
      for (const i of check.error.issues) if (i.path[0] === 'items' && typeof i.path[1] === 'number') errs[rowsArg[i.path[1]].key] ??= i.message;
      setRowErrors(errs);
      // Se abre el primer momento con problema, para verlo sin buscarlo
      const firstBad = rowsArg.find((r) => errs[r.key]);
      if (firstBad) setOpenKey(firstBad.key);
      toast.error(Object.keys(errs).length ? 'Revisá los momentos marcados' : check.error.issues[0].message);
      return false;
    }
    setBusy(true);
    try {
      await api.put('/program/meetings', payload);
      removeDraft(userId, unitId, date);
      setDraftNote(null);
      toast.ok(okMessage);
      setDirty(false);
      setRowErrors({});
      await qc.invalidateQueries({ queryKey: ['program-meeting', unitId, date] });
      void qc.invalidateQueries({ queryKey: ['program-meeting-dates', unitId] });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.details) toast.error(`${e.message}: ${Object.values(e.details)[0]}`);
      else toast.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const sorted = sortByTime(rows);
    if (sorted !== rows) setRows(sorted);
    void persist(sorted, notes);
  };
  /** Duplicar: primero se guarda lo que haya sin guardar (si falla, no se abre), así se copia lo que se ve. */
  const openDuplicate = async () => {
    if (dirty) {
      const sorted = sortByTime(rows);
      if (sorted !== rows) setRows(sorted);
      if (!(await persist(sorted, notes))) return;
    }
    setDupOpen(true);
  };
  /** Trae a este día los momentos de otro (queda sin guardar, para revisarlo). */
  const copyFrom = async (from: string) => {
    if (!from) return;
    try {
      const r = await qc.fetchQuery({ queryKey: ['program-meeting', unitId, from], queryFn: () => api.get<MeetingResponse>(`/program/meetings${qs({ unitId, date: from })}`) });
      const items = r.program?.items ?? [];
      if (!items.length) {
        toast.info(`El ${formatDate(from)} no tiene momentos`);
        return;
      }
      setRows(sortByTime([...rows, ...items.map(toRow)]));
      if (!notes.trim() && r.program?.notes) setNotes(r.program.notes);
      setOpenKey(null);
      setDirty(true);
      toast.ok(`Se copiaron ${items.length} momentos del ${formatDate(from)}: revisalos y guardá`);
    } catch (e) {
      toast.error(e);
    }
  };
  /** Antes de irse a otro día o volver al campamento, se guarda lo que haya sin guardar (si falla, se queda). */
  const leave = async (go: () => void) => {
    if (canEdit && dirty) {
      const sorted = sortByTime(rows);
      if (!(await persist(sorted, notes, 'Programa guardado'))) return;
    }
    go();
  };
  // El campamento de este día: el que se eligió al entrar (?campamento=) o el primero que incluye la fecha
  const camp = q.data?.camps?.find((c) => c.id === params.get('campamento')) ?? q.data?.camps?.[0] ?? null;
  const campDays = camp ? campDates(camp.startDate, camp.endDate) : [];
  const campDay = campDays.indexOf(date);
  const backToCamp = camp ? `/campamentos/${camp.id}?tab=programa` : '';
  // La grilla común del Grupo para este día (la del campamento del Grupo): lo que la unidad no tiene ya cargado
  const gridDay = q.data?.camps?.find((c) => c.gridDay)?.gridDay ?? null;
  const gridShown = (gridDay?.items ?? []).filter(
    (g) => !rows.some((r) => sameMoment({ time: r.time, title: r.title.trim() || sheetById.get(r.activitySheetId)?.name || null }, g)),
  );
  const merged = interleave(rows, gridShown, (r) => r.time);
  // Día modelo: solo en un día de campamento sin grilla del Grupo
  const model = useModelDay(!!camp);
  const [modelAsk, setModelAsk] = useState(false);
  const isFirst = campDay === 0;
  const isLast = campDay >= 0 && campDay === campDays.length - 1;
  const bringModel = (o: { startTime: string; endTime: string }) => {
    const pick = modelDayFor(model.data?.items ?? [], { first: isFirst, last: isLast, startTime: o.startTime || null, endTime: o.endTime || null });
    const fresh = pick.filter((m) => !rows.some((r) => sameMoment({ time: r.time, title: r.title.trim() || null }, m)));
    if (!fresh.length) {
      toast.ok('Ya estaba todo el día modelo');
      return;
    }
    setRows(sortByTime([...rows, ...fresh.map((m) => ({ ...emptyRow(m.time), title: m.title, responsibleText: 'Todos', other: true, durationMin: m.durationMin?.toString() ?? '', color: m.color ?? null }))]));
    setOpenKey(null);
    setDirty(true);
    toast.ok(`Se agregaron ${fresh.length} momentos del día modelo: revisalos y guardá`);
  };
  const adultById = new Map(adultOptions.map((a) => [a.id, a]));
  /** Lo que se ve de un momento cuando está plegado. */
  const summaryOf = (r: Row) => {
    const sheet = r.activitySheetId ? sheetById.get(r.activitySheetId) : null;
    const n = Number(r.durationMin);
    const who = r.responsibleAdultId ? adultById.get(r.responsibleAdultId) : null;
    const until = endOf(r.time, r.durationMin);
    return {
      end: until ? until.end : '',
      endDay: until?.days ? `del ${dayAfter(date, until.days)}` : '',
      name: r.title.trim() || sheet?.name || '',
      sheetExtra: sheet ? (r.title.trim() ? `${sheet.code} · ${sheet.name}` : sheet.code) : '',
      who: who ? `${who.firstName} ${who.lastName}` : r.responsibleText.trim(),
      dur: n > 0 ? durationText(n) : '',
    };
  };

  if (loading) return <Loading />;
  if (!options.length) return <Empty>No tenés unidades para armar el programa del sábado.</Empty>;

  const total = rows.reduce((t, r) => t + (Number(r.durationMin) || 0), 0);
  const saved = q.data?.program;
  // También lo impreso va en orden de hora, aunque se haya guardado en otro orden
  const unitPrint = sortByTime((saved?.items ?? []).map((i) => ({ ...i, time: i.time?.slice(0, 5) ?? '' }))).map((i) => ({
    time: i.time,
    what: i.sheet ? `${i.sheet.name} (${i.sheet.code})` : i.title ?? '',
    extra: [i.sheet && i.title ? i.title : '', i.notes ?? '', i.materials ? 'Materiales: ' + i.materials : ''].filter(Boolean).join(' · '),
    who: meetingResponsibleLabel(i),
    dur: (() => {
      const r = endOf(i.time, i.durationMin);
      return `${durationText(i.durationMin)}${r?.days ? ` (hasta ${r.end} del ${dayAfter(date, r.days)})` : ''}`;
    })(),
  }));
  const gridPrint = (gridDay?.items ?? [])
    .filter((g) => !(saved?.items ?? []).some((i) => sameMoment({ time: i.time, title: i.title ?? i.sheet?.name ?? null }, g)))
    .map((g) => ({ time: g.time, what: g.title, extra: 'Grilla del Grupo', who: 'Todos', dur: durationText(g.durationMin) }));
  const carriedPrint = carried.map((c) => ({ time: '', what: c.title, extra: `Sigue del ${dayAfter(c.fromDate, 0)} (desde las ${c.from})`, who: c.who, dur: c.end ? `hasta ${c.end}` : 'todo el día' }));
  const printRows = [...carriedPrint, ...interleave(unitPrint, gridPrint, (r) => r.time).map((e) => (e.kind === 'r' ? e.r : e.g))];
  const readTable = (
    <table className="print-table">
      <thead>
        <tr>
          <th style={{ width: '12%' }}>Hora</th>
          <th style={{ width: 'auto' }}>Actividad</th>
          <th style={{ width: '24%' }}>Responsable</th>
          <th style={{ width: '12%' }}>Duración</th>
        </tr>
      </thead>
      <tbody>
        {printRows.map((r, i) => (
          <tr key={i}>
            <td>{r.time || '—'}</td>
            <td>
              <strong>{r.what}</strong>
              {r.extra ? <div>{r.extra}</div> : null}
            </td>
            <td>{r.who || '—'}</td>
            <td>{r.dur || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <>
      <PageHeader
        title={camp ? 'Cronograma del campamento' : 'Programa del sábado'}
        crumbs={camp ? [{ to: '/campamentos', label: 'Campamentos y salidas' }, { to: backToCamp, label: camp.name }] : undefined}
        sub={
          camp
            ? 'Cada día del campamento se arma acá, con los mismos momentos que un sábado. Pasás de un día a otro con las flechas y volvés al campamento cuando quieras: lo que no guardaste se guarda solo.'
            : 'La grilla de la reunión: qué se hace, a qué hora, quién lo lleva. Podés usar fichas de la unidad o momentos sueltos (formación, juego, merienda).'
        }
        actions={
          <>
            {/* Siempre los mismos botones, en el mismo lugar: que «Guardar» no salte de renglón al aparecer «Imprimir» */}
            <Button
              variant="secondary"
              onClick={() => window.print()}
              disabled={dirty || !saved}
              title={dirty ? 'Guardá antes de imprimir' : !saved ? 'Guardá el programa para imprimirlo' : undefined}
            >
              <Printer /> Imprimir
            </Button>
            {canEdit ? (
              <Button onClick={save} loading={busy} disabled={!dirty}>
                <Save /> Guardar programa
              </Button>
            ) : null}
          </>
        }
      />
      <div className="toolbar no-print">
        <UnitSelect value={unitId} onChange={setUnitId} options={options} />
        <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Fecha" style={{ width: 'auto' }} />
        {dates.data?.length ? (
          <Select value={dates.data.includes(date) ? date : ''} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Programas guardados" style={{ width: 'auto' }}>
            <option value="">Programas guardados ({dates.data.length})</option>
            {dates.data.map((d) => (
              <option key={d} value={d}>
                {formatDate(d)}
              </option>
            ))}
          </Select>
        ) : null}
        {date !== upcomingSaturday() ? (
          <Button variant="ghost" onClick={() => setDate(upcomingSaturday())}>
            <CalendarDays /> Próximo sábado
          </Button>
        ) : null}
      </div>
      {otherDrafts.length ? (
        <div className="draft-days no-print" id="meeting-other-drafts">
          <span className="muted">Borradores sin guardar:</span>
          {otherDrafts.map((d) => (
            <Button key={d} size="sm" variant="ghost" onClick={() => setDate(d)}>
              {formatDate(d)}
            </Button>
          ))}
        </div>
      ) : null}

      {camp ? (
        <div className="camp-bar mb no-print" id="camp-bar">
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void leave(() => navigate(backToCamp))}>
            <ArrowLeft /> Volver al campamento
          </Button>
          <div className="camp-bar-day">
            <strong>{camp.name}</strong>
            <span className="muted">
              {campDay >= 0 ? `Día ${campDay + 1} de ${campDays.length} · ` : ''}
              {longDay(date)}
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Button variant="ghost" size="sm" disabled={campDay <= 0} onClick={() => void leave(() => setDate(campDays[campDay - 1]))} aria-label="Día anterior">
              <ChevronLeft /> <span className="camp-bar-txt">Anterior</span>
            </Button>
            <Button variant="ghost" size="sm" disabled={campDay < 0 || campDay >= campDays.length - 1} onClick={() => void leave(() => setDate(campDays[campDay + 1]))} aria-label="Día siguiente">
              <span className="camp-bar-txt">Siguiente</span> <ChevronRight />
            </Button>
          </div>
        </div>
      ) : null}
      {q.data?.camps && q.data.camps.filter((c) => c.id !== camp?.id && c.id !== camp?.parentCampId).length ? (
        <div className="alert alert-info mb no-print">
          Este día es parte de{' '}
          {q.data.camps.map((c, i) => (
            <span key={c.id}>
              {i ? ' y ' : ''}
              <Link to={`/campamentos/${c.id}`}>«{c.name}»</Link>
            </span>
          ))}
          : lo que cargues acá es el cronograma de ese día y se ve en el campamento.
        </div>
      ) : null}
      {q.isLoading || !q.data ? (
        q.error ? <ErrorBox error={q.error} /> : <Loading />
      ) : canEdit ? (
        <div className="no-print">
          {draftNote?.stale ? (
            <div className="alert alert-warn mb draft-alert" id="meeting-draft-stale">
              <span>
                Tenés un borrador de este día que dejaste sin guardar ({draftWhen(draftNote.savedAt)}), pero después alguien guardó cambios en el programa. Si recuperás el
                borrador y lo guardás, reemplaza lo de ellos.
              </span>
              <span className="row" style={{ gap: 6 }}>
                <Button size="sm" variant="secondary" onClick={recoverStaleDraft}>
                  Ver mi borrador
                </Button>
                <Button size="sm" variant="ghost" onClick={discardDraft}>
                  Descartarlo
                </Button>
              </span>
            </div>
          ) : dirty && draftNote ? (
            <div className="alert alert-info mb draft-alert" id="meeting-draft">
              <span>
                <strong>Borrador sin guardar</strong> ({draftWhen(draftNote.savedAt)}): está como lo dejaste. Guardalo para que lo vea el resto del equipo.
              </span>
              <span className="row" style={{ gap: 6 }}>
                <Button size="sm" loading={busy} onClick={save}>
                  <Save /> Guardar
                </Button>
                <ConfirmButton size="sm" variant="ghost" title="Descartar el borrador" message="Se pierden los cambios que no guardaste y queda el programa como estaba guardado." confirmLabel="Descartar" onConfirm={async () => discardDraft()}>
                  Descartar borrador
                </ConfirmButton>
              </span>
            </div>
          ) : dirty ? (
            <div className="alert alert-warn mb" id="meeting-dirty">
              Hay cambios sin guardar. Si te vas, quedan como borrador en este dispositivo hasta que los guardes.
            </div>
          ) : null}
          <Card
            title={`${unit?.name ?? ''} · ${formatDate(date)}`}
            actions={
              saved ? (
                <span className="row" style={{ gap: 6 }}>
                <Button size="sm" variant="secondary" id="btn-duplicate" loading={busy && !dupOpen} disabled={!saved.items.length && !rows.length} onClick={() => void openDuplicate()} title="Copiar este programa a otra fecha">
                  <Copy /> Duplicar
                </Button>
                <ConfirmButton
                  size="sm"
                  title="Borrar programa"
                  message={`¿Borrar el programa del ${formatDate(date)}? Las fichas no se borran.`}
                  confirmLabel="Borrar"
                  onConfirm={async () => {
                    try {
                      await api.del(`/program/meetings${qs({ unitId, date })}`);
                      removeDraft(userId, unitId, date);
                      toast.ok('Programa borrado');
                      await qc.invalidateQueries({ queryKey: ['program-meeting', unitId, date] });
                      void qc.invalidateQueries({ queryKey: ['program-meeting-dates', unitId] });
                    } catch (e) {
                      toast.error(e);
                    }
                  }}
                >
                  <Trash2 /> Borrar
                </ConfirmButton>
                </span>
              ) : null
            }
          >
            {gridDay && (gridDay.serviceLabel || gridDay.theme) ? (
              <div className={`grid-banner${gridDay.mine ? ' mine' : ''}`}>
                <Megaphone size={16} aria-hidden />
                <span>
                  {gridDay.serviceLabel ? <>Servicio: <strong>{gridDay.serviceLabel}</strong>{gridDay.mine ? ' · le toca a tu unidad' : ''}</> : null}
                  {gridDay.theme ? <>{gridDay.serviceLabel ? ' · ' : ''}{gridDay.theme}</> : null}
                </span>
              </div>
            ) : null}
            {!rows.length && !gridShown.length && !carried.length ? (
              <Empty icon={<CalendarDays />}>
                {saved ? 'El programa quedó vacío.' : 'Todavía no hay programa para este día.'} Agregá el primer momento.
              </Empty>
            ) : (
              <div className={`meeting-list${sortable ? ' sortable' : ''}${drag ? ' sorting' : ''}`} ref={listRef}>
                <div className="meeting-head" aria-hidden>
                  <span>Hora</span>
                  <span>Actividad</span>
                  <span>Responsable</span>
                  <span>Duración</span>
                </div>
                {carried.map((c, k) => (
                  <CarryLine key={`c-${k}`} c={c} />
                ))}
                {merged.map((m) => m.kind === 'g' ? <GridLine key={`g-${m.g.time}-${m.g.title}`} g={m.g} /> : ((r: Row, i: number) => {
                  const sheet = r.activitySheetId ? sheetById.get(r.activitySheetId) : null;
                  const open = openKey === r.key;
                  const sum = summaryOf(r);
                  const warn = overlaps.get(r.key) || rowErrors[r.key];
                  return (
                    <div
                      key={r.key}
                      data-row-key={r.key}
                      className={`meeting-item${open ? ' open' : ''}${r.color ? ' mc colored' : ''}${drag?.key === r.key ? ' dragging' : ''}`}
                      style={drag ? { ...momentStyle(r.color), transform: `translateY(${dragShift(r.key, i)}px)` } : momentStyle(r.color)}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          className="ms-grip"
                          aria-label={`Mover «${sum.name || 'este momento'}» (arrastrá, o usá las flechas arriba y abajo)`}
                          title="Arrastrá para cambiar el orden: las horas se acomodan solas"
                          onPointerDown={(e) => startDrag(e, r.key, i)}
                          onPointerMove={(e) => followPointer(e.clientY)}
                          onPointerUp={() => endDrag(true)}
                          onPointerCancel={() => endDrag(false)}
                          onLostPointerCapture={() => endDrag(false)}
                          onKeyDown={(e) => gripKey(e, r.key, i)}
                        >
                          <GripVertical aria-hidden />
                        </button>
                      ) : null}
                      <button type="button" className="meeting-summary" aria-expanded={open} onClick={() => setOpenKey(open ? null : r.key)} title={open ? 'Plegar' : 'Desplegar para editar'}>
                        <span className="ms-time">
                          {r.time || <span className="muted">Sin hora</span>}
                          {sum.end ? <span className="ms-end"> a {sum.end}</span> : null}
                          {sum.endDay ? <span className="ms-endday">{sum.endDay}</span> : null}
                        </span>
                        <span className="ms-what">
                          <strong>{sum.name || <span className="muted">Momento sin nombre</span>}</strong>
                          {sum.sheetExtra ? <span className="ms-sheet">{sum.sheetExtra}</span> : null}
                        </span>
                        <span className="ms-who">{sum.who || <span className="muted">Sin responsable</span>}</span>
                        <span className="ms-dur">{sum.dur}</span>
                        <span className="ms-icons">
                          {warn ? <AlertTriangle className="ms-warn" aria-label="Tiene un aviso" /> : null}
                          <ChevronDown className="ms-chevron" aria-hidden />
                        </span>
                      </button>
                      {open ? (
                    <div className="meeting-row">
                      <Field label="Desde">
                        <Input type="time" value={r.time} onChange={(e) => changeTime(r.key, e.target.value)} onBlur={resort} />
                      </Field>
                      <div className="what stack" style={{ gap: 6 }}>
                        <Field label="Ficha (opcional)">
                          <Select value={r.activitySheetId} onChange={(e) => pickSheet(r.key, e.target.value)} aria-label="Ficha del momento">
                            <option value="">— Sin ficha (momento suelto) —</option>
                            {sheetGroups.today.length ? (
                              <optgroup label="Fichas de este día">
                                {sheetGroups.today.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.code} · {s.name}
                                  </option>
                                ))}
                              </optgroup>
                            ) : null}
                            <optgroup label="Otras fichas de la unidad">
                              {sheetGroups.others.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.code} · {s.name}
                                  {s.date ? ` (${formatDate(s.date)})` : ''}
                                </option>
                              ))}
                            </optgroup>
                          </Select>
                        </Field>
                        <Input
                          placeholder={sheet ? 'Título (opcional, si no usa el de la ficha)' : 'Título: formación, juego, merienda…'}
                          value={r.title}
                          onChange={(e) => update(r.key, { title: e.target.value })}
                          invalid={!!rowErrors[r.key]}
                          aria-label="Título"
                        />
                        <Input placeholder="Notas o comentarios" value={r.notes} onChange={(e) => update(r.key, { notes: e.target.value })} aria-label="Notas" />
                        <Input placeholder="Materiales: carpas, mazas, pelotas…" value={r.materials} maxLength={300} onChange={(e) => update(r.key, { materials: e.target.value })} aria-label="Materiales" />
                        <ColorSwatches value={r.color} onChange={(k) => update(r.key, { color: k })} label="Color del momento" />
                        <div className="meeting-sheet-line">
                        {sheet ? (
                          <Link to={`/programa/fichas/${sheet.id}`} className="meeting-sheet-link">
                            <ExternalLink size={14} /> Ver la ficha {sheet.code}
                          </Link>
                        ) : canCreateSheet && !r.activitySheetId ? (
                          <button type="button" className="meeting-sheet-link" disabled={busy} onClick={() => void createSheetFor(i)}>
                            <FilePlus2 size={14} /> Crear la ficha REME de este momento
                          </button>
                        ) : null}
                        {rowErrors[r.key] ? <span className="error" style={{ color: 'var(--danger)', fontSize: '0.82rem' }}>{rowErrors[r.key]}</span> : null}
                        {sheet && sheet.status !== 'aprobada' && sheet.status !== 'realizada' && sheet.status !== 'evaluada' ? (
                          <span className="muted" style={{ fontSize: '0.82rem' }}>
                            Ojo: la ficha todavía no está aprobada.
                          </span>
                        ) : null}
                        </div>
                      </div>
                      <Field label="Responsable">
                        <Select value={r.other ? '__otro' : r.responsibleAdultId} onChange={(e) => pickResponsible(r.key, e.target.value)}>
                          <option value="">—</option>
                          {unitAdults.length ? (
                            <optgroup label={`De ${unit?.name ?? 'la unidad'}`}>
                              {unitAdults.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.lastName}, {a.firstName}
                                  {a.totem ? ` «${a.totem}»` : ''}
                                </option>
                              ))}
                            </optgroup>
                          ) : null}
                          <optgroup label="Otro">
                            {MEETING_RESPONSIBLE_PRESETS.map((p) => (
                              <option key={p} value={`txt:${p}`}>
                                {p}
                              </option>
                            ))}
                            <option value="__otro">Otro (escribirlo)…</option>
                          </optgroup>
                          <optgroup label="Otros adultos del Grupo">
                            {otherAdults.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.lastName}, {a.firstName}
                                {a.totem ? ` «${a.totem}»` : ''}
                              </option>
                            ))}
                          </optgroup>
                        </Select>
                        {r.other ? (
                          <Input
                            style={{ marginTop: 4 }}
                            value={r.responsibleText}
                            maxLength={120}
                            placeholder="Quién lo lleva: Párroco, Puma y Aldi…"
                            aria-label="Responsable (otro)"
                            onChange={(e) => update(r.key, { responsibleText: e.target.value })}
                          />
                        ) : null}
                      </Field>
                      <Field label="Hasta">
                        <EndTime start={r.time} durationMin={r.durationMin} onChange={(v) => changeDuration(r.key, v)} date={date} multiDay />
                      </Field>
                      <div className="row-actions" style={{ paddingTop: 22 }}>
                        {/* Subir o bajar uno: se recalculan las horas de los dos, cada uno con su duración */}
                        {canMove(i, -1) ? (
                          <Button variant="ghost" size="sm" className="btn-icon" onClick={() => move(i, -1)} aria-label="Subir" title="Subir">
                            <ArrowUp />
                          </Button>
                        ) : null}
                        {canMove(i, 1) ? (
                          <Button variant="ghost" size="sm" className="btn-icon" onClick={() => move(i, 1)} aria-label="Bajar" title="Bajar">
                            <ArrowDown />
                          </Button>
                        ) : null}
                        <Button variant="ghost" size="sm" className="btn-icon" onClick={() => remove(r.key)} aria-label="Quitar este momento" title="Quitar este momento">
                          <X />
                        </Button>
                      </div>
                    </div>
                      ) : null}
                      {overlaps.get(r.key) ? (
                        <div className="meeting-overlap" role="alert">
                          <AlertTriangle size={14} /> {overlaps.get(r.key)}
                        </div>
                      ) : null}
                    </div>
                  );
                })(m.r, m.i))}
              </div>
            )}
            <div className="row mt" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span className="row" style={{ gap: 8 }}>
                <Button variant="secondary" onClick={add} className="meeting-add">
                  <Plus /> Agregar momento
                </Button>
                {camp && !gridDay?.items.length ? (
                  <Button
                    variant="ghost"
                    id="btn-bring-model"
                    disabled={!model.data}
                    title="Diana, comidas, izado, arrío, celebración y silencio con sus horarios (el día modelo del Grupo)"
                    onClick={() => ((isFirst && !camp.startTime) || (isLast && !camp.endTime) ? setModelAsk(true) : bringModel({ startTime: camp.startTime ?? '', endTime: camp.endTime ?? '' }))}
                  >
                    <Wand2 /> Traer el día modelo
                  </Button>
                ) : null}
                {!rows.length && (dates.data ?? []).some((d) => d !== date) ? (
                  <Select value="" onChange={(e) => void copyFrom(e.target.value)} aria-label="Copiar de otro día" id="meeting-copy-from" style={{ width: 'auto' }}>
                    <option value="">Copiar de otro día…</option>
                    {(dates.data ?? [])
                      .filter((d) => d !== date)
                      .map((d) => (
                        <option key={d} value={d}>
                          {longDay(d)} {d.slice(0, 4) !== date.slice(0, 4) ? d.slice(0, 4) : ''}
                        </option>
                      ))}
                  </Select>
                ) : null}
                <LinkButton to={`/programa/fichas/nueva${qs({ unitId })}`} variant="ghost">
                  Crear una ficha nueva
                </LinkButton>
              </span>
              {total ? <span className="muted">Duración total: {durationText(total)}</span> : null}
            </div>
            {dupOpen && unitId ? (
              <DuplicateMeetingDialog
                unitId={unitId}
                unitName={unit?.name ?? 'la unidad'}
                from={date}
                count={rows.length}
                payload={(to) => payloadFor(sortByTime(rows), notes, to)}
                onClose={() => setDupOpen(false)}
                onDone={(to) => {
                  setDupOpen(false);
                  setDate(to);
                }}
              />
            ) : null}
            {modelAsk && camp ? (
              <ModelAsk
                hasItems={false}
                day={{ first: isFirst, last: isLast }}
                startTime={camp.startTime ?? ''}
                endTime={camp.endTime ?? ''}
                onClose={() => setModelAsk(false)}
                onApply={(o) => {
                  setModelAsk(false);
                  bringModel(o);
                }}
              />
            ) : null}
            <div className="mt">
              <Field label="Notas del día" hint="Avisos, qué traer, quién abre la sede…">
                <Textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setDirty(true);
                  }}
                />
              </Field>
            </div>
          </Card>
        </div>
      ) : !saved ? (
        <Empty icon={<CalendarDays />}>No hay programa cargado para el {formatDate(date)}.</Empty>
      ) : (
        <div className="no-print">
          <Card title={`${unit?.name ?? ''} · ${formatDate(date)}`}>
            {readTable}
            {saved.notes ? <p style={{ whiteSpace: 'pre-wrap' }}>{saved.notes}</p> : null}
          </Card>
        </div>
      )}

      {saved ? (
        <div className="print-only print-sheet">
          <div className="print-head">
            <div>
              <div className="brand">ALCONBAR · Grupo Scout 155 Divina Providencia</div>
              <div>{unit?.name}</div>
            </div>
            <div className="code">{formatDate(date)}</div>
          </div>
          <h2 style={{ margin: '0 0 10px' }}>Programa del sábado</h2>
          {readTable}
          {saved.notes ? <p style={{ whiteSpace: 'pre-wrap' }}>{saved.notes}</p> : null}
        </div>
      ) : null}
    </>
  );
}
