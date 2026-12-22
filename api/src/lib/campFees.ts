/**
 * Lo que se cobra de un campamento a cada inscripto.
 *
 * Sin cuotas (como siempre): un solo cargo por inscripto con el costo menos la beca.
 * Con cuotas (el campamento anual del Grupo): Administración pone el precio de los chicos y el de los adultos, cuánto
 * menos paga cada hermano y las cuotas con su vencimiento. Los campamentos de cada unidad que cuelgan del del Grupo
 * usan esas cuotas. A cada inscripto se le genera un cargo por cuota, repartiendo su precio (menos el descuento por
 * hermano y la beca) en la misma proporción que las cuotas del plan.
 */
import { Op, type Transaction as SqlTx } from 'sequelize';
import { round2 } from '../shared';
import { Adult, Member } from '../models';
import { Camp, CampEnrollment, Charge, type CampInstallment } from '../models/treasury';
import { siblingOrder } from './fees';
import { badRequest } from './errors';

const peso = (n: number) => `$ ${Math.round(n).toLocaleString('es-AR')}`;

/** El campamento que tiene las cuotas: el mismo, o el del Grupo del que cuelga. null = un solo pago. */
export async function planOf(camp: Camp, transaction?: SqlTx): Promise<Camp | null> {
  if (camp.installments?.length) return camp;
  if (!camp.parentCampId) return null;
  const parent = await Camp.findByPk(camp.parentCampId, { transaction });
  return parent?.installments?.length ? parent : null;
}

/** El campamento con cuotas y los de las unidades que cuelgan de él. */
export async function scopeOf(plan: Camp, transaction?: SqlTx): Promise<Camp[]> {
  const children = await Camp.findAll({ where: { parentCampId: plan.id }, transaction });
  return [plan, ...children];
}

/** Lo que paga en total una inscripción: precio, menos el descuento por hermano, menos la beca. */
export function enrollmentNet(e: Pick<CampEnrollment, 'cost' | 'discountPct' | 'siblingDiscount' | 'memberId'>) {
  const base = Math.max(0, e.cost - (e.memberId ? e.siblingDiscount ?? 0 : 0));
  return round2(base * (1 - e.discountPct / 100));
}

/** Reparte un total en las cuotas del plan, en la misma proporción (en pesos enteros; la última se lleva el resto). */
export function splitInstallments(net: number, plan: CampInstallment[]): number[] {
  const total = plan.reduce((s, i) => s + i.amount, 0);
  if (net <= 0 || total <= 0) return plan.map(() => 0);
  const parts = plan.map((i) => Math.round((net * i.amount) / total));
  parts[parts.length - 1] = round2(parts[parts.length - 1] + net - parts.reduce((s, v) => s + v, 0));
  return parts;
}

/**
 * Reparte el total en las cuotas sin bajar ninguna por debajo de lo que ya se pagó de ella: esas quedan en lo pagado y
 * el resto se reparte entre las demás (en la misma proporción del plan). El total tiene que ser al menos lo pagado.
 */
export function fitToPaid(net: number, plan: CampInstallment[], paid: number[]): number[] {
  const locked = new Set<number>();
  for (;;) {
    const free = plan.map((_, i) => i).filter((i) => !locked.has(i));
    const rest = round2(net - [...locked].reduce((s, i) => s + paid[i], 0));
    const parts = free.length ? splitInstallments(rest, free.map((i) => plan[i])) : [];
    const over = free.filter((i, k) => parts[k] < paid[i] - 0.001);
    if (over.length) {
      over.forEach((i) => locked.add(i));
      continue;
    }
    const out = plan.map((_, i) => (locked.has(i) ? paid[i] : parts[free.indexOf(i)]));
    // Si todas quedaron trabadas en lo pagado, lo que sobra va a la última
    if (!free.length && rest > 0.004) out[out.length - 1] = round2(out[out.length - 1] + rest);
    return out;
  }
}

const statusFor = (amount: number, paid: number): Charge['status'] => (paid >= amount - 0.001 ? 'pagado' : paid > 0 ? 'parcial' : 'pendiente');

async function personName(e: CampEnrollment, transaction?: SqlTx) {
  if (e.memberId) {
    const m = await Member.findByPk(e.memberId, { attributes: ['firstName'], transaction });
    return m?.firstName ?? 'Esa persona';
  }
  const a = await Adult.findByPk(e.adultId!, { attributes: ['firstName'], transaction });
  return a?.firstName ?? 'Esa persona';
}

/** Un solo cargo por inscripto (campamentos sin cuotas). Solo para chicos, como siempre. */
async function syncSingle(enr: CampEnrollment, camp: Camp, transaction: SqlTx) {
  // Si antes tenía cuotas (se sacaron), las que no pagó se anulan
  await dropInstallments(enr, transaction);
  if (!enr.memberId) return;
  const amount = enrollmentNet({ ...enr.get(), siblingDiscount: 0 });
  const charge = enr.chargeId ? await Charge.findByPk(enr.chargeId, { transaction }) : null;
  if (charge && charge.status !== 'anulado') {
    if (amount < charge.paidAmount - 0.001) throw badRequest('El costo no puede quedar por debajo de lo que ya pagó');
    if (amount <= 0) {
      if (charge.paidAmount > 0) throw badRequest('Ya tiene pagos: no se puede dejar en $ 0');
      await charge.update({ status: 'anulado' }, { transaction });
      return;
    }
    await charge.update({ amount, status: statusFor(amount, charge.paidAmount), description: `Campamento: ${camp.name}`, dueDate: camp.startDate }, { transaction });
    return;
  }
  if (amount <= 0) return;
  const created = await Charge.create(
    { memberId: enr.memberId, concept: 'campamento', campId: camp.id, period: null, description: `Campamento: ${camp.name}`, amount, paidAmount: 0, dueDate: camp.startDate, status: 'pendiente' },
    { transaction },
  );
  await enr.update({ chargeId: created.id }, { transaction });
}

/** Anula las cuotas sin pagar de una inscripción; si alguna tiene pagos, no deja. */
async function dropInstallments(enr: CampEnrollment, transaction: SqlTx) {
  const list = await Charge.findAll({ where: { campEnrollmentId: enr.id, status: { [Op.ne]: 'anulado' } }, transaction });
  if (!list.length) return;
  const paid = round2(list.reduce((s, c) => s + c.paidAmount, 0));
  if (paid > 0.004) throw badRequest(`${await personName(enr, transaction)} ya pagó ${peso(paid)} de las cuotas del campamento: no se pueden sacar las cuotas`);
  for (const c of list) await c.update({ status: 'anulado' }, { transaction });
}

/** Un cargo por cuota (campamentos con cuotas). */
async function syncInstallments(enr: CampEnrollment, camp: Camp, plan: Camp, transaction: SqlTx) {
  // Si tenía un solo cargo de antes, sin pagos se anula; con pagos no se puede pasar a cuotas solo
  if (enr.chargeId) {
    const single = await Charge.findByPk(enr.chargeId, { transaction });
    if (single && single.status !== 'anulado') {
      if (single.paidAmount > 0.004)
        throw badRequest(`${await personName(enr, transaction)} ya pagó ${peso(single.paidAmount)} del campamento en un solo cargo: Tesorería tiene que pasarlo a cuotas a mano`);
      await single.update({ status: 'anulado' }, { transaction });
    }
    await enr.update({ chargeId: null }, { transaction });
  }
  const steps = plan.installments;
  const existing = await Charge.findAll({ where: { campEnrollmentId: enr.id, status: { [Op.ne]: 'anulado' } }, transaction });
  // Lo que ya pagó de cada cuota no se toca: si el precio baja, bajan las cuotas que faltan
  const net = enrollmentNet(enr);
  const paidOf = steps.map((_, i) => existing.find((c) => c.installment === i + 1)?.paidAmount ?? 0);
  const paidTotal = round2(existing.reduce((s, c) => s + c.paidAmount, 0));
  if (net < paidTotal - 0.001) throw badRequest(`${await personName(enr, transaction)} ya pagó ${peso(paidTotal)} del campamento: el precio no puede quedar en ${peso(net)}`);
  const parts = fitToPaid(net, steps, paidOf);
  const who = enr.memberId ? { memberId: enr.memberId } : { adultId: enr.adultId };
  for (let i = 0; i < steps.length; i++) {
    const n = i + 1;
    const amount = parts[i];
    // Con el nombre del campamento del Grupo (sin la unidad): más corto para leer en Cobrar
    const description = `Campamento: ${plan.name} · cuota ${n} de ${steps.length}`.slice(0, 200);
    const ch = existing.find((c) => c.installment === n);
    if (ch) {
      if (amount < ch.paidAmount - 0.001)
        throw badRequest(`${await personName(enr, transaction)} ya pagó ${peso(ch.paidAmount)} de la cuota ${n}: no puede quedar en ${peso(amount)}`);
      if (amount <= 0) {
        await ch.update({ status: 'anulado' }, { transaction });
        continue;
      }
      await ch.update({ amount, status: statusFor(amount, ch.paidAmount), dueDate: steps[i].dueDate, description, campId: camp.id }, { transaction });
    } else if (amount > 0) {
      await Charge.create(
        { ...who, concept: 'campamento', campId: camp.id, campEnrollmentId: enr.id, installment: n, period: null, description, amount, paidAmount: 0, dueDate: steps[i].dueDate, status: 'pendiente' },
        { transaction },
      );
    }
  }
  // Si el plan tiene menos cuotas que antes
  for (const c of existing.filter((c) => (c.installment ?? 0) > steps.length)) {
    if (c.paidAmount > 0.004) throw badRequest(`${await personName(enr, transaction)} ya pagó la cuota ${c.installment}: no se puede sacar esa cuota`);
    await c.update({ status: 'anulado' }, { transaction });
  }
}

/** Deja los cargos de una inscripción como corresponde (con o sin cuotas). */
export async function syncEnrollmentCharges(enr: CampEnrollment, camp: Camp, transaction: SqlTx, plan?: Camp | null) {
  const p = plan === undefined ? await planOf(camp, transaction) : plan;
  if (p) await syncInstallments(enr, camp, p, transaction);
  else await syncSingle(enr, camp, transaction);
}

/**
 * Recalcula a quién le toca el descuento por hermano en todo el campamento (el del Grupo y los de sus unidades):
 * entre hermanos inscriptos, el mayor paga entero y los demás tienen el descuento. Devuelve las inscripciones que cambiaron.
 */
export async function recomputeSiblings(plan: Camp, transaction: SqlTx): Promise<Set<string>> {
  const scope = await scopeOf(plan, transaction);
  const enrs = await CampEnrollment.findAll({
    where: { campId: scope.map((c) => c.id), memberId: { [Op.ne]: null } },
    include: [{ model: Member, as: 'member', attributes: ['id', 'birthDate'] }],
    transaction,
  });
  enrs.sort((a, b) => (a.member?.birthDate ?? '9999').localeCompare(b.member?.birthDate ?? '9999') || +(a.get('createdAt') as Date) - +(b.get('createdAt') as Date));
  const find = plan.siblingDiscount > 0 && enrs.length ? await siblingOrder(enrs.map((e) => e.memberId!), transaction) : null;
  const seen = new Set<string>();
  const changed = new Set<string>();
  for (const e of enrs) {
    let off = 0;
    if (find) {
      const fam = find(e.memberId!);
      if (seen.has(fam)) off = plan.siblingDiscount;
      seen.add(fam);
    }
    if (Math.abs((e.siblingDiscount ?? 0) - off) > 0.001) {
      await e.update({ siblingDiscount: off }, { transaction });
      changed.add(e.id);
    }
  }
  return changed;
}

/** Vuelve a calcular los cargos de las inscripciones del campamento (todas, o solo las que se indican). */
export async function resyncScope(plan: Camp, transaction: SqlTx, only?: Set<string>) {
  const scope = await scopeOf(plan, transaction);
  const byId = new Map(scope.map((c) => [c.id, c]));
  const enrs = await CampEnrollment.findAll({ where: { campId: scope.map((c) => c.id), ...(only ? { id: [...only] } : {}) }, transaction });
  // Si se sacaron todas las cuotas, vuelve a un solo pago
  const p = plan.installments?.length ? plan : null;
  for (const e of enrs) await syncEnrollmentCharges(e, byId.get(e.campId)!, transaction, p);
}

/** Saca a alguien del campamento: anula lo que no pagó; si pagó algo, no deja. */
export async function unenroll(enr: CampEnrollment, transaction: SqlTx) {
  const charges = await Charge.findAll({
    where: { status: { [Op.ne]: 'anulado' }, [Op.or]: [{ campEnrollmentId: enr.id }, ...(enr.chargeId ? [{ id: enr.chargeId }] : [])] },
    transaction,
  });
  const paid = round2(charges.reduce((s, c) => s + c.paidAmount, 0));
  if (paid > 0.004)
    throw badRequest(`${await personName(enr, transaction)} ya pagó ${peso(paid)} del campamento. Si no va, Tesorería decide qué hacer con lo que pagó (anular el pago o dejarlo a favor).`);
  for (const c of charges) await c.update({ status: 'anulado' }, { transaction });
  await enr.destroy({ transaction });
}

/** Resumen de lo que debe y pagó una inscripción, sumando sus cuotas. */
export function chargesSummary(charges: Pick<Charge, 'amount' | 'paidAmount' | 'status' | 'installment' | 'dueDate' | 'id'>[]) {
  const live = charges.filter((c) => c.status !== 'anulado').sort((a, b) => (a.installment ?? 0) - (b.installment ?? 0));
  if (!live.length) return null;
  const amount = round2(live.reduce((s, c) => s + c.amount, 0));
  const paid = round2(live.reduce((s, c) => s + c.paidAmount, 0));
  return {
    amount,
    paid,
    status: statusFor(amount, paid),
    installments: live.map((c) => ({ id: c.id, n: c.installment, amount: c.amount, paid: c.paidAmount, status: c.status, dueDate: c.dueDate })),
  };
}
