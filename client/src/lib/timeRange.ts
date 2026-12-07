/**
 * Hora de inicio y hora de fin de un momento (del sábado, de un día de campamento, de la grilla o del día modelo).
 * Se guarda como hora de inicio + minutos; acá se pasa de eso a «hasta qué hora y qué día» y al revés.
 *
 * Reglas, para que sea cómodo y no se cuelen errores:
 * - Lo normal es que termine el mismo día: alcanza con poner la hora de fin.
 * - La madrugada (antes de las 05:00) cuenta como la noche de ese mismo día: el juego nocturno de 23:00 a 01:00 no
 *   pide elegir «día siguiente».
 * - Si termina otro día (el viaje de vuelta de 20:00 a 10:00), se elige «el día siguiente».
 * - Si la hora de fin es antes que la de inicio el mismo día (almuerzo de 13:00 a 12:00), no se acepta: avisa.
 * - Si el mismo día dura más de 12 horas, avisa (nadie almuerza 15 horas).
 */
export const DAY_MIN = 24 * 60;
/** Antes de esta hora es madrugada: la noche del día anterior. */
const DAWN = 5 * 60;
/** Lo más largo que puede durar un momento: una semana (lo mismo que acepta la API). */
export const MAX_MOMENT_MIN = 7 * DAY_MIN;
/** Más que esto en el mismo día, se avisa. */
export const LONG_SAME_DAY_MIN = 12 * 60;

export const isHhmm = (t: string | null | undefined): t is string => !!t && /^\d{2}:\d{2}/.test(t);
const clock = (t: string) => {
  const [h, m] = t.slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};
export const hhmmOf = (m: number) => {
  const t = ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/** Hasta qué hora termina un momento y cuántos días después (0 = ese mismo día, contando su madrugada). */
export function endOf(time: string | null | undefined, durationMin: number | string | null | undefined): { end: string; days: number } | null {
  if (!isHhmm(time)) return null;
  const n = Number(durationMin);
  if (durationMin === '' || durationMin == null || !Number.isFinite(n) || n <= 0) return null;
  const s = clock(time);
  const e = s + n;
  let days = Math.floor(e / DAY_MIN);
  // Termina de madrugada: es la noche del día anterior a ese
  if (days >= 1 && e % DAY_MIN < DAWN && s >= DAWN) days -= 1;
  return { end: hhmmOf(e), days };
}

/** Los minutos entre la hora de inicio y la de fin, `days` días después. O por qué no se puede. */
export function durationFrom(time: string | null | undefined, end: string, days: number): { min: number } | { error: string } {
  if (!isHhmm(time)) return { error: 'Poné primero la hora de inicio' };
  const s = clock(time);
  const e = clock(end);
  let total = days * DAY_MIN + e;
  // Una hora de fin de madrugada es la noche de ese día (de 23:00 a 01:00), salvo que el momento empiece de madrugada
  if (e < DAWN && s >= DAWN) total += DAY_MIN;
  const min = total - s;
  if (min <= 0) return { error: days ? 'Termina antes de empezar' : 'Termina antes de empezar. Si es al otro día, elegí «el día siguiente».' };
  if (min > MAX_MOMENT_MIN) return { error: 'Un momento puede durar hasta una semana' };
  return { min };
}

/** Aviso si algo del mismo día dura demasiado (probablemente la hora de fin está mal). */
export function longWarning(durationMin: number | string | null | undefined, days: number): string | null {
  const n = Number(durationMin);
  if (!days && n > LONG_SAME_DAY_MIN) return `Dura ${durationText(n)} en el mismo día: ¿está bien la hora de fin?`;
  return null;
}

/** «45 min», «2 h 30 min», «1 día 14 h». */
export function durationText(m: number | null | undefined) {
  if (!m || m <= 0) return '';
  const d = Math.floor(m / DAY_MIN);
  const h = Math.floor((m % DAY_MIN) / 60);
  const mm = m % 60;
  const parts = [d ? `${d} ${d === 1 ? 'día' : 'días'}` : '', h ? `${h} h` : '', mm ? `${mm} min` : ''].filter(Boolean);
  return parts.join(' ');
}

/** «dom 18/1»: el día `days` días después de `date`. */
export function dayAfter(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const w = d.toLocaleDateString('es-AR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
  return `${w} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
}

/** «hasta 10:00 del día siguiente (dom 18/1)» o «hasta 15:45». */
export function untilText(time: string | null | undefined, durationMin: number | string | null | undefined, date?: string | null) {
  const r = endOf(time, durationMin);
  if (!r) return '';
  if (!r.days) return r.end;
  const which = r.days === 1 ? 'del día siguiente' : `de ${r.days} días después`;
  return `${r.end} ${which}${date ? ` (${dayAfter(date, r.days)})` : ''}`;
}
