/**
 * Reordenar los momentos del programa de un día (arrastrándolos o con las flechas).
 *
 * El orden del programa lo da la hora, así que mover un momento sin tocar las horas no serviría: al guardar
 * volvería a su lugar. Por eso, al moverlo se recalculan las horas del tramo que cambió:
 * - el tramo va desde el lugar de donde salió hasta adonde llegó;
 * - empieza a la hora en que empezaba el primero de ese tramo, y los momentos van uno detrás del otro, cada uno
 *   con su duración (la duración no cambia);
 * - los momentos de antes y de después del tramo no se tocan.
 * Un momento sin duración dura hasta donde empezaba el siguiente (y se le anota esa duración). Si no se puede saber,
 * los que vienen detrás en el tramo quedan sin hora, para acomodarlos a mano.
 */

export interface MomentTiming {
  time: string;
  durationMin: string;
}

const isTime = (t: string) => /^\d{2}:\d{2}$/.test(t);
/** Minuto del día; la madrugada (antes de las 05:00) cuenta como el final del día. */
const dayMinute = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h < 5 ? h + 24 : h) * 60 + m;
};
const fromDayMinute = (n: number) => {
  const t = n % (24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
/** Hasta las 05:00 del día siguiente: más allá, una hora ya no se puede ordenar en este día. */
const DAY_LIMIT = 29 * 60;
/** Lo más largo que se completa solo (como al poner la hora de inicio): 10 horas. */
const MAX_FILL = 600;

/** Cuánto dura un momento: lo que tiene cargado o, si no tiene, hasta donde empieza el siguiente. */
function lengthOf(rows: MomentTiming[], i: number): { min: number; filled: boolean } | null {
  const n = Number(rows[i].durationMin);
  if (rows[i].durationMin !== '' && Number.isFinite(n) && n > 0) return { min: n, filled: false };
  const r = rows[i];
  const next = rows[i + 1];
  if (!next || !isTime(r.time) || !isTime(next.time)) return null;
  const d = dayMinute(next.time) - dayMinute(r.time);
  return d > 0 && d <= MAX_FILL ? { min: d, filled: true } : null;
}

export interface ReorderResult<T> {
  rows: T[];
  /** Momentos que tenían hora y la perdieron (no se pudo calcular): hay que ponérsela a mano. */
  untimed: number;
}

/** Mueve el momento de la posición `from` a la posición `to` y recalcula las horas del tramo. */
export function reorderMoments<T extends MomentTiming>(rows: T[], from: number, to: number): ReorderResult<T> {
  if (from === to || from < 0 || to < 0 || from >= rows.length || to >= rows.length) return { rows, untimed: 0 };
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  // Las duraciones se miran en el orden de antes (un momento sin duración dura hasta el que lo seguía).
  const lengths = new Map<T, { min: number; filled: boolean } | null>(rows.map((r, i) => [r, lengthOf(rows, i)]));
  // Hora de arranque del tramo: la del primer lugar del tramo; si ese no tenía hora, cuando termina el anterior.
  let cursor: number | null = null;
  if (isTime(rows[lo].time)) cursor = dayMinute(rows[lo].time);
  else if (lo > 0 && isTime(rows[lo - 1].time)) {
    const prev = lengths.get(rows[lo - 1]);
    cursor = prev ? dayMinute(rows[lo - 1].time) + prev.min : null;
  }
  const out = [...rows];
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  let untimed = 0;
  for (let k = lo; k <= hi; k++) {
    const r = out[k];
    const len = lengths.get(r) ?? null;
    if (cursor === null || cursor >= DAY_LIMIT) {
      cursor = null;
      if (r.time !== '') {
        out[k] = { ...r, time: '' };
        untimed++;
      }
      continue;
    }
    out[k] = { ...r, time: fromDayMinute(cursor), ...(len?.filled ? { durationMin: String(len.min) } : {}) };
    cursor = len ? cursor + len.min : null;
  }
  return { rows: out, untimed };
}
