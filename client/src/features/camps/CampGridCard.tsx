import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, LayoutList, Plus, Save, Trash2, Wand2 } from 'lucide-react';
import { campDayMinute, campGridSchema, modelDayFor } from '@shared';
import { api } from '../../lib/api';
import { useUnits } from '../../lib/queries';
import { useToast } from '../../lib/toast';
import { Button, Card, Checkbox, Field, Input, Modal } from '../../components/ui';
import { EndTime } from '../../components/EndTime';
import { useModelDay } from './ModelDay';
import { ColorDot } from '../../components/MomentColors';
import type { CampDetail, CampGrid } from './types';

interface Item {
  key: number;
  time: string;
  title: string;
  durationMin: string;
  color: string | null;
}
interface Day {
  date: string;
  serviceUnitIds: string[];
  serviceText: string;
  theme: string;
  notes: string;
  items: Item[];
}
let seq = 0;
const byTime = (a: Item, b: Item) => (/^\d{2}:\d{2}$/.test(a.time) ? campDayMinute(a.time) : 9999) - (/^\d{2}:\d{2}$/.test(b.time) ? campDayMinute(b.time) : 9999);

export function campDatesList(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 62) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
/** «Sábado 11/1» */
export const shortDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  const w = d.toLocaleDateString('es-AR', { weekday: 'long', timeZone: 'UTC' });
  return `${w.charAt(0).toUpperCase()}${w.slice(1)} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
};

function fromGrid(c: CampDetail): Day[] {
  return campDatesList(c.startDate, c.endDate).map((date) => {
    const g = c.program.grid.days.find((d) => d.date === date);
    return {
      date,
      serviceUnitIds: g?.serviceUnitIds ?? [],
      serviceText: g?.serviceText ?? '',
      theme: g?.theme ?? '',
      notes: g?.notes ?? '',
      items: (g?.items ?? []).map((i) => ({ key: ++seq, time: i.time, title: i.title, durationMin: i.durationMin?.toString() ?? '', color: i.color ?? null })),
    };
  });
}

/**
 * La grilla común del campamento del Grupo (la que baja Jefatura): para cada día, qué unidad está de servicio, el
 * valor o testimonio del día y los momentos de todos. Aparece fija en el cronograma de cada unidad.
 */
export function CampGridCard({ c, refetch }: { c: CampDetail; refetch: () => unknown }) {
  const toast = useToast();
  const units = useUnits();
  const model = useModelDay();
  const [days, setDays] = useState<Day[]>(() => fromGrid(c));
  const [open, setOpen] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modelAsk, setModelAsk] = useState(false);
  useEffect(() => {
    setDays(fromGrid(c));
    setDirty(false);
  }, [c]);
  const participants = useMemo(() => {
    const ids = new Set(c.units.map((u) => u.id));
    const all = (units.data ?? []).filter((u) => u.active);
    // Primero las que participan del campamento; si todavía no hay ninguna, todas
    return ids.size ? all.filter((u) => ids.has(u.id)).concat(all.filter((u) => !ids.has(u.id))) : all;
  }, [units.data, c.units]);
  const unitName = (id: string) => units.data?.find((u) => u.id === id)?.name ?? '';
  const change = (date: string, patch: Partial<Day>) => {
    setDays((ds) => ds.map((d) => (d.date === date ? { ...d, ...patch } : d)));
    setDirty(true);
  };
  const changeItem = (date: string, key: number, patch: Partial<Item>) =>
    change(date, { items: days.find((d) => d.date === date)!.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) });

  /** Trae el día modelo a un día (o a todos), con la regla del primero y el último. Sin reemplazar lo que ya hay, salvo que se pida. */
  const applyModel = (only: string | null, o: { startTime: string; endTime: string; overwrite: boolean }) => {
    const items = model.data?.items ?? [];
    const last = days.length - 1;
    let added = 0;
    const next = days.map((d, i) => {
        if (only && d.date !== only) return d;
        if (!only && d.items.length && !o.overwrite) return d;
        const pick = modelDayFor(items, { first: i === 0, last: i === last, startTime: o.startTime || null, endTime: o.endTime || null });
        const base = o.overwrite && !only ? [] : d.items;
        const fresh = pick.filter((m) => !base.some((b) => b.time === m.time && b.title.trim().toLowerCase() === m.title.trim().toLowerCase()));
        added += fresh.length;
        return { ...d, items: [...base, ...fresh.map((m) => ({ key: ++seq, time: m.time, title: m.title, durationMin: m.durationMin?.toString() ?? '', color: m.color ?? null }))].sort(byTime) };
    });
    setDays(next);
    setDirty(true);
    toast.ok(added ? `Se agregaron ${added} momentos del día modelo` : 'Ya estaba todo el día modelo');
  };

  const save = async () => {
    const payload = {
      days: days.map((d) => ({
        date: d.date,
        serviceUnitIds: d.serviceUnitIds,
        serviceText: d.serviceText,
        theme: d.theme,
        notes: d.notes,
        items: d.items.filter((i) => i.time || i.title.trim()).map((i) => ({ time: i.time, title: i.title, durationMin: i.durationMin, color: i.color })),
      })),
    };
    const check = campGridSchema.safeParse(payload);
    if (!check.success) {
      const issue = check.error.issues[0];
      const day = typeof issue.path[1] === 'number' ? days[issue.path[1]] : null;
      toast.error(new Error(`${day ? `${shortDay(day.date)}: ` : ''}${issue.message}`));
      if (day) setOpen(day.date);
      return;
    }
    setBusy(true);
    try {
      await api.put<CampGrid>(`/camps/${c.id}/grid`, payload);
      toast.ok('Grilla guardada');
      setDirty(false);
      await refetch();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  const filled = days.filter((d) => d.items.length || d.serviceUnitIds.length || d.serviceText || d.theme).length;
  return (
    <Card
      title="Grilla común del Grupo"
      actions={
        c.canEditGrid ? (
          <div className="row no-print">
            <Button variant="secondary" size="sm" id="btn-grid-model" onClick={() => setModelAsk(true)} disabled={!model.data}>
              <Wand2 /> Armar con el día modelo
            </Button>
            <Button size="sm" id="btn-grid-save" loading={busy} disabled={!dirty} onClick={save}>
              <Save /> Guardar grilla
            </Button>
          </div>
        ) : null
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        Lo que vale para todas las unidades: qué unidad está de servicio, el valor o testimonio del día y los momentos de todos (comidas, izado, arrío, celebración,
        silencio). Aparece fijo en el cronograma de cada unidad, que completa sus actividades alrededor.
        {c.canEditGrid ? '' : ' La arma Jefatura de Grupo.'}
      </p>
      {dirty ? <div className="alert alert-warn">Hay cambios sin guardar en la grilla.</div> : null}
      {!filled && !c.canEditGrid ? <p className="muted">Todavía no se cargó la grilla.</p> : null}
      <div className="grid-days">
        {days.map((d, idx) => {
          const isOpen = open === d.date;
          const service = d.serviceText || d.serviceUnitIds.map(unitName).filter(Boolean).join(', ');
          if (!c.canEditGrid && !d.items.length && !service && !d.theme) return null;
          return (
            <section key={d.date} className={`grid-day${isOpen ? ' open' : ''}`}>
              <button type="button" className="grid-day-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : d.date)}>
                <span className="gd-date">
                  <strong>{shortDay(d.date)}</strong>
                  <span className="muted">
                    Día {idx + 1}
                    {idx === 0 ? ' · salida' : idx === days.length - 1 ? ' · vuelta' : ''}
                  </span>
                </span>
                <span className="gd-info">
                  {service ? <span className="gd-service">Servicio: {service}</span> : <span className="muted">Sin servicio</span>}
                  {d.theme ? <span className="gd-theme">{d.theme}</span> : null}
                </span>
                <span className="gd-count muted">
                  <LayoutList aria-hidden /> {d.items.length}
                </span>
                <ChevronDown className="gd-chevron" aria-hidden />
              </button>
              {isOpen ? (
                <div className="grid-day-body">
                  {!c.canEditGrid ? (
                    <ul className="grid-items-ro">
                      {d.items.map((i) => (
                        <li key={i.key}>
                          <span className="time">{i.time}</span> {i.title}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <>
                      <Field label="De servicio" full>
                        <div className="row" style={{ gap: 6 }}>
                          {participants.map((u) => {
                            const on = d.serviceUnitIds.includes(u.id);
                            return (
                              <button
                                key={u.id}
                                type="button"
                                className={`month-chip ${on ? 'on' : ''}`}
                                aria-pressed={on}
                                onClick={() => change(d.date, { serviceUnitIds: on ? d.serviceUnitIds.filter((x) => x !== u.id) : [...d.serviceUnitIds, u.id] })}
                              >
                                {u.code}
                              </button>
                            );
                          })}
                        </div>
                      </Field>
                      <div className="form-grid">
                        <Field label="Cómo se lee el servicio (opcional)" hint="Si no es una unidad sola: «Todas», «Manadas»…">
                          <Input value={d.serviceText} maxLength={80} onChange={(e) => change(d.date, { serviceText: e.target.value })} />
                        </Field>
                        <Field label="Valor o testimonio del día" hint="Ej: Amor a la Naturaleza · Testimonio de Pedro Bartolo">
                          <Input value={d.theme} maxLength={200} onChange={(e) => change(d.date, { theme: e.target.value })} />
                        </Field>
                      </div>
                      <div className="grid-items">
                        {d.items.length ? (
                          <div className="grid-item grid-item-head" aria-hidden>
                            <span>Desde</span>
                            <span>Momento</span>
                            <span>Hasta</span>
                          </div>
                        ) : null}
                        {d.items.map((i) => (
                          <div key={i.key} className="grid-item">
                            <Input
                              type="time"
                              value={i.time}
                              aria-label="Hora"
                              onChange={(e) => changeItem(d.date, i.key, { time: e.target.value })}
                              onBlur={() => change(d.date, { items: [...d.items].sort(byTime) })}
                            />
                            <Input value={i.title} placeholder="Diana, Almuerzo, Celebración…" maxLength={120} aria-label="Momento" onChange={(e) => changeItem(d.date, i.key, { title: e.target.value })} />
                            <EndTime start={i.time} durationMin={i.durationMin} onChange={(v) => changeItem(d.date, i.key, { durationMin: v })} date={d.date} multiDay compact label="Hasta" />
                            <ColorDot value={i.color} onChange={(k) => changeItem(d.date, i.key, { color: k })} label={`Color de ${i.title || 'este momento'}`} />
                            <Button variant="ghost" size="sm" aria-label={`Quitar ${i.title}`} onClick={() => change(d.date, { items: d.items.filter((x) => x.key !== i.key) })}>
                              <Trash2 />
                            </Button>
                          </div>
                        ))}
                      </div>
                      <div className="row">
                        <Button variant="secondary" size="sm" onClick={() => change(d.date, { items: [...d.items, { key: ++seq, time: '', title: '', durationMin: '', color: null }] })}>
                          <Plus /> Agregar momento
                        </Button>
                        <Button variant="ghost" size="sm" disabled={!model.data} onClick={() => applyModel(d.date, { startTime: '', endTime: '', overwrite: false })}>
                          <Wand2 /> Traer el día modelo a este día
                        </Button>
                      </div>
                      <Field label="Notas del día" full>
                        <Input value={d.notes} maxLength={500} onChange={(e) => change(d.date, { notes: e.target.value })} placeholder="Ej: se cena en la pizzería del pueblo" />
                      </Field>
                    </>
                  )}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
      {modelAsk ? (
        <ModelAsk
          onClose={() => setModelAsk(false)}
          onApply={(o) => {
            applyModel(null, o);
            setModelAsk(false);
          }}
          hasItems={days.some((d) => d.items.length)}
        />
      ) : null}
    </Card>
  );
}

/** Antes de armar con el día modelo: hora de concentración del primer día y de vuelta del último. */
export function ModelAsk({
  onClose,
  onApply,
  hasItems,
  startTime = '',
  endTime = '',
  day,
}: {
  onClose: () => void;
  onApply: (o: { startTime: string; endTime: string; overwrite: boolean }) => void;
  hasItems: boolean;
  startTime?: string;
  endTime?: string;
  /** Un solo día (desde el cronograma de la unidad): qué hora preguntar. */
  day?: { first: boolean; last: boolean };
}) {
  const [start, setStart] = useState(startTime);
  const [end, setEnd] = useState(endTime);
  const [overwrite, setOverwrite] = useState(false);
  return (
    <Modal
      title={day ? 'Traer el día modelo' : 'Armar con el día modelo'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => onApply({ startTime: start, endTime: end, overwrite })}>
            <Wand2 /> {day ? 'Traer' : 'Armar'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0 }}>
          {day
            ? day.first && day.last
              ? 'Es el día de la salida y de la vuelta: van los momentos marcados para los dos, entre la concentración y la vuelta.'
              : day.first
                ? 'Es el día de la salida: van los momentos marcados para el primer día (el desayuno no) desde la hora de concentración.'
                : 'Es el día de la vuelta: van los momentos marcados para el último día, hasta la hora de vuelta.'
            : 'Se cargan los momentos del día modelo en cada día. El primero, desde la concentración y sin lo que no va el primer día (como el desayuno); el último, hasta la vuelta.'}{' '}
          Después se cambia lo que haga falta.
        </p>
        <div className="form-grid">
          {!day || day.first ? (
            <Field label={day ? 'Hora de concentración' : 'Concentración (primer día)'} hint="Vacío: todo lo marcado para el primer día">
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
          ) : null}
          {!day || day.last ? (
            <Field label={day ? 'Hora de vuelta' : 'Vuelta (último día)'} hint="Vacío: todo lo marcado para el último día">
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
            </Field>
          ) : null}
        </div>
        {hasItems ? <Checkbox label="Reemplazar lo que ya está cargado (si no, solo se completan los días vacíos)" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> : null}
      </div>
    </Modal>
  );
}
