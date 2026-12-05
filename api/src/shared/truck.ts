/**
 * El camión del campamento: la lista de lo que lleva y los controles al cargar y descargar, para que vuelva todo.
 * En cada control se cuenta cuántas de cada cosa están (las rotas incluidas) y cuántas rotas; las que faltan salen de
 * comparar con lo que tenía que estar.
 */
import { z } from 'zod';
import { optStr, optUuid, reqStr } from './schemas';

export const TRUCK_STAGES = [
  { key: 'salida', label: 'Carga en el Grupo', short: 'Salida', hint: 'Lo que sube al camión en la sede, antes de salir.' },
  { key: 'llegada', label: 'Descarga en el campamento', short: 'Llegada', hint: 'Lo que baja del camión al llegar al campamento (si lo quieren controlar).' },
  { key: 'regreso', label: 'Carga para volver', short: 'Regreso', hint: 'Lo que sube al camión en el campamento para volver.' },
  { key: 'vuelta', label: 'Descarga en el Grupo', short: 'Vuelta', hint: 'Lo que baja en la sede: tiene que estar todo lo que salió.' },
] as const;
export type TruckStage = (typeof TRUCK_STAGES)[number]['key'];
export const TRUCK_STAGE_KEYS = TRUCK_STAGES.map((s) => s.key) as [TruckStage, ...TruckStage[]];
export const truckStageInfo = (key: string) => TRUCK_STAGES.find((s) => s.key === key) ?? null;

const qty = z.coerce.number({ invalid_type_error: 'Poné un número' }).int('Tiene que ser un número entero').min(0, 'No puede ser negativo').max(9999, 'Es demasiado');

export const truckLineSchema = z.object({
  name: reqStr(160),
  quantity: qty,
  itemId: optUuid,
  ownerUnitId: optUuid,
  notes: optStr(300),
});
export type TruckLineInput = z.input<typeof truckLineSchema>;
export const truckLinesBulkSchema = z.object({ lines: z.array(truckLineSchema).min(1, 'No hay nada para agregar').max(300, 'Son demasiadas de una vez') });
export const truckTeamSchema = z.object({ adultIds: z.array(z.string().uuid()).max(30) });
export const truckCopySchema = z.object({ fromCampId: z.string().uuid('Elegí el campamento') });
export const truckCloseSchema = z.object({ notes: optStr(2000) });
export const truckCountSchema = z
  .object({ count: qty, broken: qty.default(0), notes: optStr(300) })
  .refine((v) => v.broken <= v.count, { message: 'No puede haber más rotas que las que están', path: ['broken'] });

/**
 * Lo que tiene que estar en un control. En la carga en el Grupo, lo de la lista; después, lo que salió (lo contado en
 * la carga en el Grupo, si se hizo), así no se pide lo que nunca subió al camión.
 */
export function truckExpected(stage: string, listQuantity: number, salidaCount: number | null | undefined): number {
  if (stage === 'salida' || salidaCount === null || salidaCount === undefined) return listQuantity;
  return salidaCount;
}

/** Cómo quedó una cosa en un control. */
export function truckLineState(expected: number, c: { count: number; broken: number } | null | undefined): 'pendiente' | 'ok' | 'falta' | 'rota' | 'sobra' {
  if (!c) return 'pendiente';
  if (c.count < expected) return 'falta';
  if (c.broken > 0) return 'rota';
  if (c.count > expected) return 'sobra';
  return 'ok';
}

/**
 * Lee una lista pegada de una planilla: una cosa por renglón, con la cantidad antes o después
 * («Tablones⇥20», «20 tablones», «Caballetes x 8», «Mesas: 4»). Sin número, va 1.
 */
export function parseTruckSheet(text: string): { name: string; quantity: number }[] {
  const out: { name: string; quantity: number }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const cells = raw.split('\t').map((c) => c.trim()).filter(Boolean);
    if (!cells.length) continue;
    let name = '';
    let quantity: number | null = null;
    if (cells.length > 1) {
      // Planilla: la primera celda con letras es el nombre; la primera que es solo un número, la cantidad
      name = cells.find((c) => /\p{L}/u.test(c)) ?? '';
      const n = cells.find((c) => /^\d{1,4}$/.test(c.replace(/[.,]0+$/, '')));
      quantity = n ? Number(n.replace(/[.,]0+$/, '')) : null;
    } else {
      const line = cells[0];
      const before = /^(\d{1,4})\s*(?:x|×|u\.?|unid(?:ades)?\.?)?\s+(.+)$/iu.exec(line);
      const after = /^(.+?)\s*(?:[:=\-–]|x|×)?\s*(\d{1,4})\s*(?:u\.?|unid(?:ades)?\.?)?$/iu.exec(line);
      if (before) {
        quantity = Number(before[1]);
        name = before[2];
      } else if (after) {
        name = after[1];
        quantity = Number(after[2]);
      } else name = line;
    }
    name = name.replace(/^[-•*·\s]+/, '').replace(/[:\s]+$/, '').trim();
    if (!name || !/\p{L}/u.test(name)) continue;
    // Encabezados de la planilla
    if (/^(cosa|item|ítem|elemento|material|detalle|descripci[oó]n|nombre)s?$/iu.test(name) && quantity === null) continue;
    out.push({ name: (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 160), quantity: quantity ?? 1 });
  }
  return out;
}
