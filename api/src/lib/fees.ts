/**
 * Cuotas y pagos: utilidades que usan Contabilidad (cuotas y pagos) y Cobros de Secretaría.
 *  - Meses cerrados: no se puede registrar nada con fecha de un mes cerrado.
 *  - Lo pagado de un cargo sale de sus imputaciones (de pagos no anulados).
 *  - Recibos correlativos por año: R-<año>-0001.
 */
import { QueryTypes, type Transaction as SqlTx } from 'sequelize';
import { MONTH_NAMES, round2 } from '../shared';
import { sequelize } from '../db';
import { MemberGuardian } from '../models';
import { Charge, FamilyPerson, PeriodClose } from '../models/treasury';
import { badRequest } from './errors';

export const monthKey = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });

export async function isClosed(iso: string, transaction?: SqlTx) {
  const { year, month } = monthKey(iso);
  return Boolean(await PeriodClose.findOne({ where: { year, month }, transaction }));
}
export async function assertOpen(iso: string, transaction?: SqlTx) {
  if (await isClosed(iso, transaction)) {
    const { year, month } = monthKey(iso);
    throw badRequest(`${MONTH_NAMES[month - 1]} de ${year} está cerrado: no se puede modificar. Para corregir usá "Anular".`);
  }
}

/** Recalcula lo pagado y el estado de un cargo a partir de sus imputaciones (de pagos no anulados). */
export async function refreshCharge(chargeId: string, transaction: SqlTx) {
  const charge = await Charge.findByPk(chargeId, { transaction });
  if (!charge) return;
  const [row] = await sequelize.query<{ paid: string | null }>(
    `SELECT COALESCE(SUM(pa.amount),0) AS paid FROM payment_allocations pa
     JOIN payments p ON p.id = pa.payment_id AND p.deleted_at IS NULL AND p.voided = false
     WHERE pa.charge_id = :id`,
    { type: QueryTypes.SELECT, replacements: { id: chargeId }, transaction },
  );
  const paid = round2(Number(row?.paid ?? 0));
  const status = charge.status === 'anulado' ? 'anulado' : paid >= charge.amount - 0.001 ? 'pagado' : paid > 0 ? 'parcial' : 'pendiente';
  if (charge.paidAmount !== paid || charge.status !== status) await charge.update({ paidAmount: paid, status }, { transaction });
}

/** Próximo número de recibo del año (correlativo, con bloqueo para que no se repita). */
export async function nextReceiptNumber(year: number, transaction: SqlTx) {
  await sequelize.query('SELECT pg_advisory_xact_lock(155000155)', { transaction });
  const [row] = await sequelize.query<{ n: number | null }>(
    `SELECT MAX(CAST(SUBSTRING(receipt_number FROM 8) AS INTEGER)) AS n FROM payments WHERE receipt_number LIKE :prefix`,
    { type: QueryTypes.SELECT, replacements: { prefix: `R-${year}-%` }, transaction },
  );
  return `R-${year}-${String((row?.n ?? 0) + 1).padStart(4, '0')}`;
}

/**
 * Grupos de hermanos: protagonistas de la misma familia para cobrar o que comparten algún responsable.
 * Devuelve una función que da el mismo valor para los hermanos.
 */
export async function siblingOrder(memberIds: string[], transaction?: SqlTx) {
  const links: { memberId: string; guardianId: string }[] = (
    await MemberGuardian.findAll({ where: { memberId: memberIds }, attributes: ['memberId', 'guardianId'], transaction })
  ).map((l) => ({ memberId: l.memberId, guardianId: l.guardianId }));
  for (const f of await FamilyPerson.findAll({ where: { memberId: memberIds }, attributes: ['memberId', 'familyId'], transaction }))
    links.push({ memberId: f.memberId!, guardianId: `familia:${f.familyId}` });
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) && parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  for (const id of memberIds) parent.set(id, id);
  const byGuardian = new Map<string, string[]>();
  for (const l of links) byGuardian.set(l.guardianId, [...(byGuardian.get(l.guardianId) ?? []), l.memberId]);
  for (const ids of byGuardian.values()) for (const id of ids.slice(1)) parent.set(find(id), find(ids[0]));
  return parent.size ? find : (x: string) => x;
}
