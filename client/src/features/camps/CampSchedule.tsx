import { useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FilePlus2, Lock, Pencil, Trash2 } from 'lucide-react';
import { campDayMinute, campGridSchema, foldMomentTitle, MEETING_RESPONSIBLE_PRESETS, meetingSchema, momentColorInfo, sameMoment, splitMeetingNotes } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { adultName, useAdults, useUnits } from '../../lib/queries';
import { useToast } from '../../lib/toast';
import { Button, Checkbox, ConfirmButton, Field, Input, Modal, Select } from '../../components/ui';
import { ColorSwatches, momentStyle } from '../../components/MomentColors';
import { EndTime } from '../../components/EndTime';
import { durationText, untilText } from '../../lib/timeRange';
import { useModelDay } from './ModelDay';
import { campDatesList, shortDay } from './CampGridCard';
import type { SheetSummary } from '../program/types';
import type { CampDetail, CampProgramItem, GridDay } from './types';

/** Alto de media hora en la grilla (px). */
const HALF = 44;
const PX = HALF / 30;
const isTime = (t: string | null | undefined): t is string => !!t && /^\d{2}:\d{2}/.test(t);
const hhmm = (m: number) => {
  const t = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
const minuteOf = (t: string | null | undefined) => (isTime(t) ? campDayMinute(t.slice(0, 5)) : 99_999);
const itemName = (i: CampProgramItem) => i.title?.trim() || i.sheet?.name || 'Actividad';
type GridItem = GridDay['items'][number];

interface Block {
  key: string;
  kind: 'u' | 'g';
  start: number;
  end: number;
  title: string;
  sub: string;
  color: string | null;
  item?: CampProgramItem;
  g?: GridItem;
  /** Termina otro día: acá se corta y sigue en la columna siguiente. */
  goesOn?: boolean;
  /** Viene del día anterior (el viaje de vuelta que salió a la noche): el día y la hora en que empezó. */
  fromDate?: string;
  fromStart?: number;
  lane: number;
  lanes: number;
}
/** Fin de un día de campamento en la grilla: las 05:00 del día siguiente (la madrugada es la noche de ese día). */
const DAY_END = 24 * 60 + 5 * 60;
const DAY_START = 5 * 60;
/** Acomoda los momentos que se pisan uno al lado del otro (como un calendario). */
function layout(list: Omit<Block, 'lane' | 'lanes'>[]): Block[] {
  const sorted = [...list].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Block[] = [];
  let cluster: Block[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const n = Math.max(1, ...cluster.map((e) => e.lane + 1));
    for (const e of cluster) e.lanes = n;
    cluster = [];
    clusterEnd = -1;
  };
  for (const x of sorted) {
    if (cluster.length && x.start >= clusterEnd) flush();
    const laneEnd: number[] = [];
    for (const e of cluster) laneEnd[e.lane] = Math.max(laneEnd[e.lane] ?? -1, e.end);
    let lane = 0;
    while (laneEnd[lane] !== undefined && laneEnd[lane] > x.start) lane++;
    const e = { ...x, lane, lanes: 1 };
    cluster.push(e);
    out.push(e);
    clusterEnd = Math.max(clusterEnd, x.end);
  }
  flush();
  return out;
}

type Editing =
  | { kind: 'u'; date: string; item: CampProgramItem | null; time?: string }
  | { kind: 'g'; date: string; index: number | null; time?: string }
  | { kind: 'ro'; date: string; block: Block }
  | { kind: 'day'; date: string };

/**
 * El cronograma del campamento como la planilla: un día al lado del otro y las horas hacia abajo, cada momento del
 * alto de lo que dura y con su color. Tocar un momento lo abre para cambiarlo; tocar un lugar vacío agrega uno ahí.
 */
export function CampSchedule({ c, refetch }: { c: CampDetail; refetch: () => unknown }) {
  const qc = useQueryClient();
  const p = c.program;
  const dates = campDatesList(c.startDate, c.endDate);
  const isGroupCamp = !c.ownerUnitId;
  const units = useMemo(() => [...p.units].sort((a, b) => Number(b.unit.id === c.ownerUnitId) - Number(a.unit.id === c.ownerUnitId)), [p.units, c.ownerUnitId]);
  const [who, setWho] = useState<string>(() => (isGroupCamp ? 'grid' : (c.ownerUnitId ?? units[0]?.unit.id ?? 'grid')));
  const unitView = who === 'grid' ? null : (units.find((u) => u.unit.id === who) ?? null);
  const gridEditable = isGroupCamp && p.grid.own && !!c.canEditGrid;
  const [editing, setEditing] = useState<Editing | null>(null);
  const model = useModelDay();
  const unitsQ = useUnits();
  const serviceShort = (g: GridDay) =>
    g.serviceText || g.serviceUnitIds.map((id) => unitsQ.data?.find((u) => u.id === id)?.code).filter(Boolean).join(' + ') || g.serviceLabel;

  // Los momentos sin color propio toman el de la grilla del Grupo o el del día modelo con el mismo nombre
  const colorByTitle = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of model.data?.items ?? []) if (i.color) m.set(foldMomentTitle(i.title), i.color);
    for (const d of p.grid.days) for (const i of d.items) if (i.color) m.set(foldMomentTitle(i.title), i.color);
    return m;
  }, [model.data, p.grid.days]);
  /** El color propio; si no tiene, el del momento común con el mismo nombre (o con el que empieza: «ALMUERZO + charla»). */
  const colorOf = (own: string | null | undefined, title: string) => {
    if (own) return own;
    const t = foldMomentTitle(title);
    const exact = colorByTitle.get(t);
    if (exact) return exact;
    for (const [k, c] of colorByTitle) if (t.startsWith(k) && !/[\p{L}\p{N}]/u.test(t.charAt(k.length))) return c;
    return null;
  };
  const gridOf = (date: string) => p.grid.days.find((g) => g.date === date) ?? null;

  const columns = dates.map((date, idx) => {
    const g = gridOf(date);
    const day = unitView ? (p.days.find((d) => d.date === date && d.unitId === unitView.unit.id) ?? null) : null;
    const uItems = day?.items ?? [];
    const gItems = (g?.items ?? []).filter((x) => !uItems.some((i) => sameMoment({ time: i.time, title: i.title ?? i.sheet?.name ?? null }, x)));
    const raw: { kind: 'u' | 'g'; start: number; dur: number | null; title: string; sub: string; color: string | null; item?: CampProgramItem; g?: GridItem }[] = [
      ...gItems.map((x) => ({ kind: 'g' as const, start: minuteOf(x.time), dur: x.durationMin, title: x.title, sub: 'Todos', color: colorOf(x.color, x.title), g: x })),
      ...uItems
        .filter((i) => isTime(i.time))
        .map((i) => ({
          kind: 'u' as const,
          start: minuteOf(i.time),
          dur: i.durationMin,
          title: itemName(i),
          sub: [i.responsible ? adultName(i.responsible) : i.responsibleText, i.sheet?.code].filter(Boolean).join(' · '),
          color: colorOf(i.color, itemName(i)),
          item: i,
        })),
    ].sort((a, b) => a.start - b.start);
    const pre: Omit<Block, 'lane' | 'lanes'>[] = raw.map((x, k) => {
      // Sin duración: hasta el próximo momento (entre 15 min y 1 h), o media hora
      const next = raw.slice(k + 1).find((y) => y.start > x.start);
      const guess = next ? Math.min(60, Math.max(15, next.start - x.start)) : 30;
      const len = Math.max(15, x.dur || guess);
      return { key: `${x.kind}-${k}-${x.start}`, kind: x.kind, start: x.start, end: x.start + len, title: x.title, sub: x.sub, color: x.color, item: x.item, g: x.g };
    });
    return { date, idx, g, day, pre, blocks: [] as Block[], untimed: uItems.filter((i) => !isTime(i.time)) };
  });
  // Lo que termina otro día (el viaje de vuelta de 20:00 a 10:00) sigue en la columna del día siguiente
  columns.forEach((col, k) => {
    const next = columns[k + 1];
    for (const b of col.pre) {
      if (b.end <= DAY_END) continue;
      b.goesOn = true;
      if (next)
        next.pre.push({ ...b, key: `${b.key}-sigue-${k}`, start: DAY_START, end: b.end - 24 * 60, goesOn: false, fromDate: b.fromDate ?? col.date, fromStart: b.fromStart ?? b.start });
    }
  });
  // El alto de la grilla sale de lo de cada día, no de lo que sigue de un día al otro
  const own = columns.flatMap((col) => col.pre);
  const from = Math.floor(Math.min(8 * 60, ...own.filter((b) => !b.fromDate).map((b) => b.start)) / 60) * 60;
  const to = Math.ceil(Math.max(22 * 60, ...own.filter((b) => !b.goesOn).map((b) => b.end)) / 60) * 60;
  for (const col of columns) {
    const fitted = col.pre
      .map((b) => ({ ...b, start: b.fromDate ? Math.max(b.start, from) : b.start, end: Math.min(b.end, to) }))
      .filter((b) => b.end - b.start >= 10);
    col.blocks = layout(fitted);
  }
  const height = (to - from) * PX;
  const hours: number[] = [];
  for (let m = from; m < to; m += 60) hours.push(m);
  const canAdd = who === 'grid' ? gridEditable : !!unitView?.canEdit;
  const anyUntimed = columns.some((col) => col.untimed.length);

  const onColumnClick = (date: string, ev: MouseEvent<HTMLDivElement>) => {
    if (!canAdd) return;
    const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top;
    const time = hhmm(from + Math.max(0, Math.floor(y / PX / 15) * 15));
    setEditing(who === 'grid' ? { kind: 'g', date, index: null, time } : { kind: 'u', date, item: null, time });
  };
  const openBlock = (date: string, b: Block) => {
    if (b.kind === 'u' && b.item && unitView?.canEdit) setEditing({ kind: 'u', date, item: b.item });
    else if (b.kind === 'g' && b.g && gridEditable) setEditing({ kind: 'g', date, index: (gridOf(date)?.items ?? []).indexOf(b.g) });
    else setEditing({ kind: 'ro', date, block: b });
  };
  const saved = async () => {
    await refetch();
    void qc.invalidateQueries({ queryKey: ['program-meeting'] });
  };

  return (
    <div className="cs">
      {isGroupCamp || units.length > 1 ? (
        <div className="cs-who no-print" role="tablist" aria-label="Qué cronograma ver">
          {isGroupCamp ? (
            <button type="button" role="tab" aria-selected={who === 'grid'} className={`month-chip${who === 'grid' ? ' on' : ''}`} onClick={() => setWho('grid')}>
              Grilla del Grupo
            </button>
          ) : null}
          {units.map((u) => (
            <button key={u.unit.id} type="button" role="tab" aria-selected={who === u.unit.id} className={`month-chip${who === u.unit.id ? ' on' : ''}`} onClick={() => setWho(u.unit.id)} title={u.unit.name}>
              {u.unit.code}
            </button>
          ))}
        </div>
      ) : null}
      <p className="muted cs-hint no-print">
        {canAdd
          ? 'Tocá un momento para cambiarlo (ficha, responsable, materiales, color) o un lugar vacío para agregar uno a esa hora.'
          : 'Tocá un momento para ver el detalle.'}
        {who !== 'grid' && p.grid.days.length ? ' Lo marcado «Todos» es de la grilla común del Grupo.' : ''}
      </p>
      <div className="cs-wrap">
        <div className="cs-grid" style={{ gridTemplateColumns: `46px repeat(${dates.length}, minmax(124px, 1fr))` }}>
          <div className="cs-corner" />
          {columns.map((col) => {
            const mine = !!unitView && !!col.g?.serviceUnitIds.includes(unitView.unit.id);
            return (
              <div key={col.date} className={`cs-head${mine ? ' mine' : ''}`}>
                <div className="cs-day">
                  <strong>{shortDay(col.date)}</strong>
                  <span className="cs-head-actions no-print">
                    {unitView && (unitView.canEdit || unitView.canView) ? (
                      <Link to={`/programa/sabado${qs({ unitId: unitView.unit.id, date: col.date, campamento: c.id })}`} title="Abrir el día completo (lista, imprimir, notas del día)" aria-label={`Abrir el ${shortDay(col.date)}`}>
                        <ExternalLink />
                      </Link>
                    ) : null}
                    {gridEditable ? (
                      <button type="button" onClick={() => setEditing({ kind: 'day', date: col.date })} title="Servicio y valor del día" aria-label={`Servicio y valor del ${shortDay(col.date)}`}>
                        <Pencil />
                      </button>
                    ) : null}
                  </span>
                </div>
                <span className="cs-daynum muted">
                  Día {col.idx + 1}
                  {col.idx === 0 ? ' · salida' : col.idx === dates.length - 1 ? ' · vuelta' : ''}
                </span>
                {col.g?.serviceLabel ? (
                  <span className="cs-service" title={`De servicio: ${col.g.serviceLabel}`}>
                    Servicio: {serviceShort(col.g)}
                  </span>
                ) : null}
                {col.g?.theme ? (
                  <span className="cs-theme" title={col.g.theme}>
                    {col.g.theme}
                  </span>
                ) : null}
              </div>
            );
          })}
          <div className="cs-times" style={{ height }}>
            {hours.map((m) => (
              <span key={m} style={{ top: (m - from) * PX }}>
                {hhmm(m)}
              </span>
            ))}
          </div>
          {columns.map((col) => (
            <div
              key={col.date}
              className={`cs-col${canAdd ? ' can-add' : ''}`}
              style={{ height, backgroundPositionY: `${-((from % 60) * PX)}px` }}
              onClick={(e) => onColumnClick(col.date, e)}
              title={canAdd ? 'Tocá para agregar un momento a esa hora' : undefined}
            >
              {col.blocks.map((b) => {
                const h = (b.end - b.start) * PX;
                const at = b.fromDate ?? col.date;
                return (
                  <button
                    key={b.key}
                    type="button"
                    className={`cs-item${b.color ? ' mc' : ''}${b.kind === 'g' ? ' is-grid' : ''}${h < 30 ? ' tiny' : ''}`}
                    style={{
                      top: (b.start - from) * PX,
                      height: h - 2,
                      left: `calc(${b.lane} * 100% / ${b.lanes} + 2px)`,
                      width: `calc(100% / ${b.lanes} - 4px)`,
                      ...momentStyle(b.color),
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      openBlock(at, b);
                    }}
                    title={`${b.fromDate ? `Sigue del ${shortDay(b.fromDate)}, hasta las ${hhmm(b.end)}` : hhmm(b.start)} ${b.title}${b.sub ? ` · ${b.sub}` : ''}${b.goesOn ? ' · sigue al día siguiente' : ''}`}
                  >
                    <span className="cs-it-line">
                      <span className="cs-it-time">{b.fromDate ? `↳ hasta ${hhmm(b.end)}` : hhmm(b.start)}</span> <span className="cs-it-title">{b.title}</span>
                      {b.kind === 'g' && !gridEditable ? <Lock className="cs-it-lock" aria-label="Grilla del Grupo" /> : null}
                    </span>
                    {h >= 40 && b.sub && b.kind === 'u' ? <span className="cs-it-sub">{b.sub}</span> : null}
                    {h >= 40 && (b.goesOn || b.fromDate) ? <span className="cs-it-sub">{b.goesOn ? 'Sigue al día siguiente ↓' : `Viene del ${shortDay(b.fromDate!)}`}</span> : null}
                  </button>
                );
              })}
            </div>
          ))}
          {anyUntimed ? (
            <>
              <div className="cs-times cs-untimed-label">Sin hora</div>
              {columns.map((col) => (
                <div key={col.date} className="cs-untimed">
                  {col.untimed.map((i) => (
                    <button
                      key={i.id}
                      type="button"
                      className={`cs-item static${colorOf(i.color, itemName(i)) ? ' mc' : ''}`}
                      style={momentStyle(colorOf(i.color, itemName(i)))}
                      onClick={() => (unitView?.canEdit ? setEditing({ kind: 'u', date: col.date, item: i }) : null)}
                    >
                      <span className="cs-it-title">{itemName(i)}</span>
                    </button>
                  ))}
                </div>
              ))}
            </>
          ) : null}
        </div>
      </div>

      {editing?.kind === 'u' && unitView ? (
        <UnitMomentDialog c={c} unitId={unitView.unit.id} unitName={unitView.unit.name} edit={editing} fallbackColor={(t) => colorByTitle.get(foldMomentTitle(t)) ?? null} onClose={() => setEditing(null)} onSaved={saved} />
      ) : null}
      {editing?.kind === 'g' ? <GridMomentDialog c={c} edit={editing} onClose={() => setEditing(null)} onSaved={saved} /> : null}
      {editing?.kind === 'day' ? <GridDayDialog c={c} date={editing.date} onClose={() => setEditing(null)} onSaved={saved} /> : null}
      {editing?.kind === 'ro' ? <ReadOnlyDialog c={c} date={editing.date} b={editing.block} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

// ---------------- Un momento de la unidad ----------------
type Payload = {
  time: string;
  activitySheetId: string | null;
  title: string;
  responsibleAdultId: string | null;
  responsibleText: string | null;
  durationMin: string | number;
  notes: string;
  materials: string;
  color: string | null;
};
const toPayload = (i: CampProgramItem): Payload => ({
  time: i.time ?? '',
  activitySheetId: i.sheet?.id ?? null,
  title: i.title ?? '',
  responsibleAdultId: i.responsible?.id ?? null,
  responsibleText: i.responsible ? null : (i.responsibleText ?? null),
  durationMin: i.durationMin ?? '',
  notes: i.notes ?? '',
  materials: i.materials ?? '',
  color: i.color ?? null,
});
const byTime = (a: { time: string }, b: { time: string }) => minuteOf(a.time) - minuteOf(b.time);

function UnitMomentDialog({
  c,
  unitId,
  unitName,
  edit,
  fallbackColor,
  onClose,
  onSaved,
}: {
  c: CampDetail;
  unitId: string;
  unitName: string;
  edit: Extract<Editing, { kind: 'u' }>;
  fallbackColor: (title: string) => string | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const navigate = useNavigate();
  const { can } = useAuth();
  const item = edit.item;
  const dates = campDatesList(c.startDate, c.endDate);
  const sheets = useQuery({ queryKey: ['program-sheets', unitId, '', ''], queryFn: () => api.get<SheetSummary[]>(`/program/sheets${qs({ unitId })}`) });
  const adults = useAdults(true);
  const old = item ? splitMeetingNotes(item.notes, { who: !!item.responsible || !!item.responsibleText, materials: !!item.materials }) : null;
  const [f, setF] = useState({
    date: edit.date,
    time: item?.time?.slice(0, 5) ?? edit.time ?? '',
    durationMin: item ? (item.durationMin?.toString() ?? '') : '30',
    activitySheetId: item?.sheet?.id ?? '',
    title: item?.title ?? '',
    responsibleAdultId: item?.responsible?.id ?? '',
    responsibleText: item?.responsible ? '' : item?.responsibleText || old?.who || '',
    other: !item?.responsible && !!(item?.responsibleText || old?.who),
    notes: old?.notes ?? '',
    materials: item?.materials || old?.materials || '',
    color: item?.color ?? null,
  });
  const [paintAll, setPaintAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const sheet = (sheets.data ?? []).find((s) => s.id === f.activitySheetId) ?? null;
  const name = f.title.trim() || sheet?.name || '';
  const colorChanged = (f.color ?? null) !== (item?.color ?? null);
  const inherited = !f.color && name ? fallbackColor(name) : null;
  const adultOptions = (adults.data ?? []).filter((a) => a.status !== 'baja').sort((a, b) => a.lastName.localeCompare(b.lastName));
  const unitAdults = adultOptions.filter((a) => (a.assignments ?? []).some((x) => x.unitId === unitId));
  const otherAdults = adultOptions.filter((a) => !unitAdults.includes(a));
  const sheetsToday = (sheets.data ?? []).filter((s) => s.date === f.date);
  const sheetsOther = (sheets.data ?? []).filter((s) => s.date !== f.date).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const canCreateSheet = can('activities', 'create', unitId);

  const dayOf = (d: string) => c.program.days.find((x) => x.date === d && x.unitId === unitId) ?? null;
  const rest = (d: string) => (dayOf(d)?.items ?? []).filter((i) => i.id !== item?.id).map(toPayload);

  /** Guarda el día (y el de antes, si se cambió de día). Devuelve la posición del momento en su día, o null si falló. */
  const save = async (): Promise<number | null> => {
    setError('');
    const mine: Payload = {
      time: f.time,
      activitySheetId: f.activitySheetId || null,
      title: f.title.trim(),
      responsibleAdultId: f.responsibleAdultId || null,
      responsibleText: f.responsibleAdultId ? null : f.responsibleText.trim() || null,
      durationMin: f.durationMin,
      notes: f.notes,
      materials: f.materials,
      color: f.color,
    };
    const items = [...rest(f.date), mine].sort(byTime);
    const payload = { unitId, date: f.date, notes: dayOf(f.date)?.notes ?? '', items };
    const check = meetingSchema.safeParse(payload);
    if (!check.success) {
      setError(check.error.issues[0].message);
      return null;
    }
    setBusy(true);
    try {
      await api.put('/program/meetings', payload);
      if (item && f.date !== edit.date) await api.put('/program/meetings', { unitId, date: edit.date, notes: dayOf(edit.date)?.notes ?? '', items: rest(edit.date) });
      if (paintAll && colorChanged && name) {
        const r = await api.post<{ painted: number }>('/program/meetings/paint', { unitId, from: c.startDate, to: c.endDate, title: name, color: f.color });
        toast.ok(r.painted > 1 ? `Momento guardado y ${r.painted} «${name}» pintados` : 'Momento guardado');
      } else toast.ok('Momento guardado');
      await onSaved();
      return items.indexOf(mine);
    } catch (e) {
      setError(e instanceof ApiError && e.details ? `${e.message}: ${Object.values(e.details)[0]}` : e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    try {
      await api.put('/program/meetings', { unitId, date: edit.date, notes: dayOf(edit.date)?.notes ?? '', items: rest(edit.date) });
      toast.ok('Momento quitado');
      await onSaved();
      onClose();
    } catch (e) {
      toast.error(e);
    }
  };
  const createSheet = async () => {
    const at = await save();
    if (at === null) return;
    navigate(`/programa/fichas/nueva${qs({ unitId, date: f.date, nombre: f.title.trim(), min: f.durationMin, volver: 'sabado', fila: String(at), campamento: c.id })}`);
  };
  const pickResponsible = (v: string) => {
    if (v === '__otro') set({ responsibleAdultId: '', other: true });
    else if (v.startsWith('txt:')) set({ responsibleAdultId: '', other: true, responsibleText: v.slice(4) });
    else set({ responsibleAdultId: v, other: false, responsibleText: '' });
  };

  return (
    <Modal
      wide
      title={item ? `${itemName(item)} · ${unitName}` : `Nuevo momento · ${unitName}`}
      onClose={onClose}
      footer={
        <>
          {item ? (
            <ConfirmButton size="sm" title="Quitar el momento" message={`¿Quitar «${itemName(item)}» del ${shortDay(edit.date)}?`} confirmLabel="Quitar" onConfirm={remove}>
              <Trash2 /> Quitar
            </ConfirmButton>
          ) : null}
          <span style={{ flex: 1 }} />
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={busy}
            id="btn-moment-save"
            onClick={async () => {
              if ((await save()) !== null) onClose();
            }}
          >
            Guardar
          </Button>
        </>
      }
    >
      <div className="cs-form">
        <div className="form-grid cs-form-when">
          <Field label="Día">
            <Select value={f.date} onChange={(e) => set({ date: e.target.value })}>
              {dates.map((d) => (
                <option key={d} value={d}>
                  {shortDay(d)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Desde">
            <Input type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} />
          </Field>
          <Field label="Hasta">
            <EndTime start={f.time} durationMin={f.durationMin} onChange={(v) => set({ durationMin: v })} date={f.date} multiDay />
          </Field>
        </div>
        <Field label="Ficha REME (opcional)" full>
          <Select
            value={f.activitySheetId}
            onChange={(e) => {
              const s = (sheets.data ?? []).find((x) => x.id === e.target.value);
              set({ activitySheetId: e.target.value, ...(s?.durationMin && !f.durationMin ? { durationMin: String(s.durationMin) } : {}) });
            }}
          >
            <option value="">— Sin ficha (momento suelto) —</option>
            {sheetsToday.length ? (
              <optgroup label="Fichas de este día">
                {sheetsToday.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Otras fichas de la unidad">
              {sheetsOther.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <div className="cs-sheet-line">
          {sheet ? (
            <Link to={`/programa/fichas/${sheet.id}`}>
              <ExternalLink size={14} /> Ver la ficha {sheet.code}
            </Link>
          ) : canCreateSheet && f.title.trim() ? (
            <button type="button" className="meeting-sheet-link" disabled={busy} onClick={() => void createSheet()}>
              <FilePlus2 size={14} /> Crear la ficha REME de este momento
            </button>
          ) : null}
        </div>
        <Field label={sheet ? 'Título (opcional, si no usa el de la ficha)' : 'Título'} full>
          <Input value={f.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} placeholder="Formación, juego, duchas, gran juego…" autoFocus={!item} />
        </Field>
        <Field label="Responsable" full>
          <Select value={f.other ? '__otro' : f.responsibleAdultId} onChange={(e) => pickResponsible(e.target.value)}>
            <option value="">—</option>
            {unitAdults.length ? (
              <optgroup label={`De ${unitName}`}>
                {unitAdults.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.lastName}, {a.firstName}
                    {a.totem ? ` «${a.totem}»` : ''}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Otro">
              {MEETING_RESPONSIBLE_PRESETS.map((x) => (
                <option key={x} value={`txt:${x}`}>
                  {x}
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
          {f.other ? (
            <Input style={{ marginTop: 4 }} value={f.responsibleText} maxLength={120} placeholder="Quién lo lleva: Todos, Puma y Aldi…" aria-label="Responsable (otro)" onChange={(e) => set({ responsibleText: e.target.value })} />
          ) : null}
        </Field>
        <Field label="Materiales" full>
          <Input value={f.materials} maxLength={300} onChange={(e) => set({ materials: e.target.value })} placeholder="Carpas, mazas, pelotas…" />
        </Field>
        <Field label="Notas" full>
          <Input value={f.notes} maxLength={500} onChange={(e) => set({ notes: e.target.value })} placeholder="Comentarios, qué falta resolver…" />
        </Field>
        <Field label="Color" full hint={inherited ? `Sin color propio toma el de «${name}» del día modelo o la grilla (${momentColorInfo(inherited)?.label}).` : undefined}>
          <ColorSwatches value={f.color} onChange={(k) => set({ color: k })} />
        </Field>
        {colorChanged && name ? (
          <Checkbox checked={paintAll} onChange={(e) => setPaintAll(e.target.checked)} label={`Pintar igual todos los «${name}» del campamento`} />
        ) : null}
        {error ? (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

// ---------------- La grilla común del Grupo ----------------
type GridPayloadDay = { date: string; serviceUnitIds: string[]; serviceText: string; theme: string; notes: string; items: { time: string; title: string; durationMin: string | number; color: string | null }[] };
function gridPayload(c: CampDetail): GridPayloadDay[] {
  return campDatesList(c.startDate, c.endDate).map((date) => {
    const g = c.program.grid.days.find((d) => d.date === date);
    return {
      date,
      serviceUnitIds: g?.serviceUnitIds ?? [],
      serviceText: g?.serviceText ?? '',
      theme: g?.theme ?? '',
      notes: g?.notes ?? '',
      items: (g?.items ?? []).map((i) => ({ time: i.time, title: i.title, durationMin: i.durationMin ?? '', color: i.color ?? null })),
    };
  });
}
async function putGrid(c: CampDetail, days: GridPayloadDay[]): Promise<string | null> {
  const payload = { days: days.map((d) => ({ ...d, items: [...d.items].sort(byTime) })) };
  const check = campGridSchema.safeParse(payload);
  if (!check.success) return check.error.issues[0].message;
  await api.put(`/camps/${c.id}/grid`, payload);
  return null;
}

function GridMomentDialog({ c, edit, onClose, onSaved }: { c: CampDetail; edit: Extract<Editing, { kind: 'g' }>; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const dates = campDatesList(c.startDate, c.endDate);
  const orig = edit.index !== null ? (c.program.grid.days.find((d) => d.date === edit.date)?.items[edit.index] ?? null) : null;
  const [f, setF] = useState({ date: edit.date, time: orig?.time ?? edit.time ?? '', title: orig?.title ?? '', durationMin: orig ? (orig.durationMin?.toString() ?? '') : '30', color: orig?.color ?? null });
  const [paintAll, setPaintAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const colorChanged = (f.color ?? null) !== (orig?.color ?? null);

  const run = async (change: (days: GridPayloadDay[]) => void, ok: string) => {
    setError('');
    setBusy(true);
    try {
      const days = gridPayload(c);
      change(days);
      const bad = await putGrid(c, days);
      if (bad) {
        setError(bad);
        return;
      }
      toast.ok(ok);
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const removeOrig = (days: GridPayloadDay[]) => {
    if (edit.index === null) return;
    const d = days.find((x) => x.date === edit.date);
    if (d) d.items.splice(edit.index, 1);
  };
  const save = () =>
    run((days) => {
      removeOrig(days);
      days.find((x) => x.date === f.date)?.items.push({ time: f.time, title: f.title.trim(), durationMin: f.durationMin, color: f.color });
      if (paintAll && colorChanged && f.title.trim()) {
        const t = foldMomentTitle(f.title);
        for (const d of days) for (const i of d.items) if (foldMomentTitle(i.title) === t) i.color = f.color;
      }
    }, 'Grilla guardada');

  return (
    <Modal
      title={orig ? `${orig.title} · grilla del Grupo` : 'Nuevo momento de la grilla del Grupo'}
      onClose={onClose}
      footer={
        <>
          {orig ? (
            <ConfirmButton size="sm" title="Quitar de la grilla" message={`¿Quitar «${orig.title}» del ${shortDay(edit.date)}?`} confirmLabel="Quitar" onConfirm={() => run(removeOrig, 'Momento quitado de la grilla')}>
              <Trash2 /> Quitar
            </ConfirmButton>
          ) : null}
          <span style={{ flex: 1 }} />
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={() => void save()} id="btn-grid-moment-save">
            Guardar
          </Button>
        </>
      }
    >
      <div className="cs-form">
        <p className="muted" style={{ margin: 0 }}>
          Es para todas las unidades: les aparece fijo en su cronograma, marcado «Todos».
        </p>
        <div className="form-grid cs-form-when">
          <Field label="Día">
            <Select value={f.date} onChange={(e) => set({ date: e.target.value })}>
              {dates.map((d) => (
                <option key={d} value={d}>
                  {shortDay(d)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Desde">
            <Input type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} />
          </Field>
          <Field label="Hasta">
            <EndTime start={f.time} durationMin={f.durationMin} onChange={(v) => set({ durationMin: v })} date={f.date} multiDay />
          </Field>
        </div>
        <Field label="Momento" full>
          <Input value={f.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} placeholder="Almuerzo, Izado, Fogón…" autoFocus={!orig} />
        </Field>
        <Field label="Color" full>
          <ColorSwatches value={f.color} onChange={(k) => set({ color: k })} />
        </Field>
        {colorChanged && f.title.trim() ? <Checkbox checked={paintAll} onChange={(e) => setPaintAll(e.target.checked)} label={`Pintar igual todos los «${f.title.trim()}» de la grilla`} /> : null}
        {error ? (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/** Servicio, valor o testimonio y notas de un día de la grilla del Grupo. */
function GridDayDialog({ c, date, onClose, onSaved }: { c: CampDetail; date: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const units = useUnits();
  const g = c.program.grid.days.find((d) => d.date === date);
  const [f, setF] = useState({ serviceUnitIds: g?.serviceUnitIds ?? [], serviceText: g?.serviceText ?? '', theme: g?.theme ?? '', notes: g?.notes ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ids = new Set(c.units.map((u) => u.id));
  const active = (units.data ?? []).filter((u) => u.active);
  const participants = ids.size ? active.filter((u) => ids.has(u.id)).concat(active.filter((u) => !ids.has(u.id))) : active;
  const save = async () => {
    setError('');
    setBusy(true);
    try {
      const days = gridPayload(c);
      const d = days.find((x) => x.date === date);
      if (d) Object.assign(d, f);
      const bad = await putGrid(c, days);
      if (bad) {
        setError(bad);
        return;
      }
      toast.ok('Día guardado');
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`${shortDay(date)} · grilla del Grupo`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <div className="cs-form">
        <Field label="De servicio" full>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {participants.map((u) => {
              const on = f.serviceUnitIds.includes(u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  className={`month-chip ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  title={u.name}
                  onClick={() => setF((x) => ({ ...x, serviceUnitIds: on ? x.serviceUnitIds.filter((y) => y !== u.id) : [...x.serviceUnitIds, u.id] }))}
                >
                  {u.code}
                </button>
              );
            })}
          </div>
        </Field>
        <Field label="Cómo se lee el servicio (opcional)" full hint="Si no es una unidad sola: «Todas», «Manadas»…">
          <Input value={f.serviceText} maxLength={80} onChange={(e) => setF((x) => ({ ...x, serviceText: e.target.value }))} />
        </Field>
        <Field label="Valor o testimonio del día" full>
          <Input value={f.theme} maxLength={200} onChange={(e) => setF((x) => ({ ...x, theme: e.target.value }))} placeholder="Ej: Testimonio: Pedro Bartolo · Cualidad: Técnica" />
        </Field>
        <Field label="Notas del día" full>
          <Input value={f.notes} maxLength={500} onChange={(e) => setF((x) => ({ ...x, notes: e.target.value }))} placeholder="Ej: se cena en la pizzería del pueblo" />
        </Field>
        {error ? (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/** El detalle de un momento, para quien no lo puede cambiar (o si es de la grilla del Grupo). */
function ReadOnlyDialog({ c, date, b, onClose }: { c: CampDetail; date: string; b: Block; onClose: () => void }) {
  const i = b.item;
  const rows: [string, string][] = [
    ['Día', shortDay(date)],
    ['Hora', `${hhmm(b.fromStart ?? b.start)}${(i?.durationMin ?? b.g?.durationMin) ? ` a ${untilText(hhmm(b.fromStart ?? b.start), i?.durationMin ?? b.g?.durationMin, date)}` : ''}`],
  ];
  if (i?.durationMin ?? b.g?.durationMin) rows.push(['Duración', durationText(i?.durationMin ?? b.g?.durationMin ?? null)]);
  if (i) {
    if (i.sheet) rows.push(['Ficha', `${i.sheet.code} · ${i.sheet.name}`]);
    const who = i.responsible ? adultName(i.responsible) : i.responsibleText;
    if (who) rows.push(['Responsable', who]);
    if (i.materials) rows.push(['Materiales', i.materials]);
    if (i.notes) rows.push(['Notas', i.notes]);
  }
  return (
    <Modal
      title={b.title}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Cerrar
        </Button>
      }
    >
      <dl className="cs-ro">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {b.kind === 'g' ? (
        <p className="muted">
          Es de la grilla común del Grupo: la cambia Jefatura
          {c.program.grid.campId && !c.program.grid.own ? (
            <>
              {' '}
              en <Link to={`/campamentos/${c.program.grid.campId}?tab=programa`}>«{c.program.grid.campName}»</Link>
            </>
          ) : null}
          .
        </p>
      ) : null}
      {i?.sheet ? (
        <Link to={`/programa/fichas/${i.sheet.id}`}>
          <ExternalLink size={14} /> Ver la ficha {i.sheet.code}
        </Link>
      ) : null}
    </Modal>
  );
}
