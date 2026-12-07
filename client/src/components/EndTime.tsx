import { useEffect, useState, type FocusEvent } from 'react';
import { dayAfter, durationFrom, durationText, endOf, longWarning } from '../lib/timeRange';
import { Input, Select } from './ui';

/**
 * «Hasta»: la hora de fin de un momento, en vez de escribir los minutos. Lo normal es el mismo día (la madrugada
 * cuenta como esa noche); si `multiDay`, se puede elegir que termine al día siguiente o después (el viaje de vuelta).
 * Una hora de fin antes del inicio no se acepta: avisa y, al salir del campo, vuelve a lo que estaba.
 */
export function EndTime({
  start,
  durationMin,
  onChange,
  date,
  multiDay = false,
  compact = false,
  label = 'Hora de fin',
}: {
  start: string;
  durationMin: string | number | null | undefined;
  /** Los minutos nuevos ('' si no tiene hora de fin). */
  onChange: (durationMin: string) => void;
  /** La fecha del momento, para decir qué día es «el día siguiente». */
  date?: string | null;
  multiDay?: boolean;
  /** En una tabla: sin la línea de «Dura …» (salvo avisos). */
  compact?: boolean;
  label?: string;
}) {
  const cur = endOf(start, durationMin);
  const [text, setText] = useState(cur?.end ?? '');
  const [days, setDays] = useState(cur?.days ?? 0);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [askDay, setAskDay] = useState(false);

  // Lo que cambia de afuera (otra hora de inicio, los minutos de una ficha) manda, salvo mientras se corrige un error
  useEffect(() => {
    if (err) return;
    const r = endOf(start, durationMin);
    setText(r?.end ?? '');
    setDays(r?.days ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, durationMin]);

  const apply = (t: string, d: number) => {
    setText(t);
    setDays(d);
    setNote(null);
    if (!t) {
      setErr(null);
      if (durationMin !== '' && durationMin != null) onChange('');
      return;
    }
    const r = durationFrom(start, t, d);
    if ('error' in r) {
      setErr(r.error);
      return;
    }
    setErr(null);
    onChange(String(r.min));
  };
  // Al salir del campo con una hora imposible, vuelve a lo que estaba (lo que se ve es lo que se guarda)
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null) || !err) return;
    const r = endOf(start, durationMin);
    setText(r?.end ?? '');
    setDays(r?.days ?? 0);
    setErr(null);
    setNote('Quedó como estaba: la hora de fin era antes del inicio.');
  };

  const night = /^0[0-4]:/.test(text);
  const showDays = multiDay && (days > 0 || askDay);
  const n = Number(durationMin) || 0;
  const warn = !err ? longWarning(n, days) : null;
  return (
    <div className="end-time" onBlur={onBlur}>
      <Input type="time" value={text} onChange={(e) => apply(e.target.value, days)} invalid={!!err} aria-label={label} />
      {showDays ? (
        <Select value={String(days)} onChange={(e) => apply(text, Number(e.target.value))} aria-label="Qué día termina" className="end-days">
          <option value="0">{night ? 'esa misma noche' : 'el mismo día'}</option>
          {[1, 2, 3].map((k) => (
            <option key={k} value={k}>
              {k === 1 ? 'el día siguiente' : `${k} días después`}
              {date ? ` (${dayAfter(date, k)})` : ''}
            </option>
          ))}
        </Select>
      ) : null}
      {err ? (
        <span className="end-msg is-error" role="alert">
          {err}
          {multiDay && !days && text ? (
            <button type="button" className="end-fix" onMouseDown={(e) => e.preventDefault()} onClick={() => apply(text, 1)}>
              Termina al día siguiente
            </button>
          ) : null}
        </span>
      ) : warn ? (
        <span className="end-msg is-warn" role="status">
          {warn}
        </span>
      ) : note ? (
        <span className="end-msg is-warn">{note}</span>
      ) : !compact && n > 0 ? (
        <span className="end-msg muted">Dura {durationText(n)}</span>
      ) : null}
      {multiDay && !showDays && !err ? (
        <button type="button" className="end-other" onClick={() => setAskDay(true)}>
          ¿Termina otro día?
        </button>
      ) : null}
    </div>
  );
}
