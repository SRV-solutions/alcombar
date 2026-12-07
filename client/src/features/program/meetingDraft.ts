import { formatDate } from '@shared';

/**
 * Borradores del programa del sábado: lo que se editó y no se guardó queda en este navegador, por persona, unidad y
 * fecha, hasta que se guarda o se descarta. Así, si te vas a otra pantalla, cambiás de día o se cierra la pestaña, al
 * volver está todo como lo dejaste. No viaja al servidor: el resto del equipo lo ve recién cuando lo guardás.
 */
const PREFIX = 'alconbar:sabado-borrador:';
/** Pasado este tiempo, un borrador que nadie retomó se borra solo. */
const MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;

export interface MeetingDraft<R> {
  rows: R[];
  notes: string;
  /** Firma de lo guardado cuando se empezó a editar: si cambió, alguien guardó después del borrador. */
  base: string;
  /** Cuándo se tocó por última vez (ISO). */
  savedAt: string;
}

const keyOf = (userId: string, unitId: string, date: string) => `${PREFIX}${userId}:${unitId}:${date}`;

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readDraft<R>(userId: string, unitId: string, date: string): MeetingDraft<R> | null {
  const s = store();
  if (!s || !userId || !unitId || !date) return null;
  try {
    const raw = s.getItem(keyOf(userId, unitId, date));
    if (!raw) return null;
    const d = JSON.parse(raw) as MeetingDraft<R>;
    if (!Array.isArray(d.rows) || typeof d.savedAt !== 'string') return null;
    return d;
  } catch {
    return null;
  }
}

export function writeDraft<R>(userId: string, unitId: string, date: string, d: MeetingDraft<R>) {
  const s = store();
  if (!s || !userId || !unitId || !date) return;
  try {
    s.setItem(keyOf(userId, unitId, date), JSON.stringify(d));
  } catch {
    // Sin lugar en el navegador o en modo privado: el aviso de «cambios sin guardar» sigue estando
  }
}

export function removeDraft(userId: string, unitId: string, date: string) {
  const s = store();
  if (!s || !userId || !unitId || !date) return;
  try {
    s.removeItem(keyOf(userId, unitId, date));
  } catch {
    /* nada */
  }
}

/** Las fechas con borrador de una unidad (de la más cercana a la más lejana). De paso borra los muy viejos. */
export function draftDates(userId: string, unitId: string): string[] {
  const s = store();
  if (!s || !userId || !unitId) return [];
  const prefix = `${PREFIX}${userId}:${unitId}:`;
  const out: string[] = [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      let old = true;
      try {
        const d = JSON.parse(s.getItem(k) ?? '') as MeetingDraft<unknown>;
        old = !(Date.now() - new Date(d.savedAt).getTime() < MAX_AGE_MS);
      } catch {
        /* roto: se borra */
      }
      if (old) s.removeItem(k);
      else if (k.startsWith(prefix)) out.push(k.slice(prefix.length));
    }
  } catch {
    return out;
  }
  return out.sort();
}

/** «hoy a las 18:30», «ayer a las 21:05» o «el 06/12/2026 a las 10:00». */
export function draftWhen(savedAt: string) {
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (day(d) === day(today)) return `hoy a las ${hm}`;
  if (day(d) === day(yesterday)) return `ayer a las ${hm}`;
  return `el ${formatDate(day(d))} a las ${hm}`;
}
