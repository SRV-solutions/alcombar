/**
 * Caja de la unidad y fondo de programa.
 *  - Fondo de programa: de cada cuota pagada, Tesorería fija cuánto va al programa de la unidad del protagonista
 *    (plan de cuotas → «Para el programa de la unidad»). Una cuota pagada en parte suma en proporción.
 *  - Entregado: las transferencias del Grupo a la caja de la unidad marcadas como fondo de ese año (sin las anuladas).
 *  - Campamentos que paga el fondo: lo previsto que todavía no se gastó sale de la caja.
 */
import { QueryTypes } from 'sequelize';
import { round2 } from '../shared';
import { sequelize } from '../db';
import { Account, Camp, CampBudgetLine, FeePlan } from '../models/treasury';

export interface FundRow {
  /** Cuotas pagadas (una pagada en parte cuenta en proporción). */
  cuotas: number;
  /** Lo que le corresponde por esas cuotas. */
  accrued: number;
  /** Lo que el Grupo ya le entregó. */
  delivered: number;
  /** Lo que falta entregar. */
  pending: number;
}

/** Fondo de programa de un año, por unidad. */
export async function programFund(year: number, unitIds: string[] | null) {
  const plan = await FeePlan.findOne({ where: { year } });
  const share = plan?.programShare ?? 0;
  const monthly = plan?.monthlyAmount ?? 0;
  const scope = unitIds ? 'AND m.unit_id IN (:units)' : '';
  const replacements = { year, like: `${year}-%`, units: unitIds?.length ? unitIds : ['00000000-0000-0000-0000-000000000000'] };
  const paid = monthly
    ? await sequelize.query<{ unit_id: string | null; cuotas: string }>(
        `SELECT m.unit_id, SUM(LEAST(c.paid_amount / :monthly, 1)) AS cuotas
         FROM charges c JOIN members m ON m.id = c.member_id
         WHERE c.deleted_at IS NULL AND c.concept = 'cuota' AND c.status <> 'anulado' AND c.paid_amount > 0 AND c.period LIKE :like ${scope}
         GROUP BY m.unit_id`,
        { type: QueryTypes.SELECT, replacements: { ...replacements, monthly } },
      )
    : [];
  // Entregado: la punta que entra a la caja de la unidad (y, si se anuló, su contra-asiento resta)
  const delivered = await sequelize.query<{ unit_id: string; net: string }>(
    `SELECT a.unit_id, SUM(CASE WHEN t.reverses_id IS NULL THEN t.amount ELSE -t.amount END) AS net
     FROM transactions t
     JOIN accounts a ON a.id = t.account_id
     LEFT JOIN transactions o ON o.id = t.reverses_id
     WHERE t.deleted_at IS NULL AND a.unit_id IS NOT NULL
       AND COALESCE(t.program_fund_year, o.program_fund_year) = :year
       AND (CASE WHEN t.reverses_id IS NULL THEN t.kind ELSE o.kind END) = 'ingreso'
       ${unitIds ? 'AND a.unit_id IN (:units)' : ''}
     GROUP BY a.unit_id`,
    { type: QueryTypes.SELECT, replacements },
  );
  const ids = new Set<string>([...paid.map((p) => p.unit_id).filter((x): x is string => !!x), ...delivered.map((d) => d.unit_id), ...(unitIds ?? [])]);
  const rows = new Map<string, FundRow>();
  for (const id of ids) {
    const cuotas = Number(paid.find((p) => p.unit_id === id)?.cuotas ?? 0);
    const accrued = round2(cuotas * share);
    const del = round2(Number(delivered.find((d) => d.unit_id === id)?.net ?? 0));
    rows.set(id, { cuotas: Math.round(cuotas * 100) / 100, accrued, delivered: del, pending: round2(accrued - del) });
  }
  return { share, monthly, hasPlan: !!plan, rows };
}

/** Cuentas de la unidad con su saldo. */
export async function unitAccounts(unitId: string) {
  const accounts = await Account.findAll({ where: { unitId }, order: [['name', 'ASC']] });
  const net = accounts.length
    ? await sequelize.query<{ account_id: string; net: string }>(
        `SELECT account_id, SUM(CASE WHEN kind='ingreso' THEN amount ELSE -amount END) AS net FROM transactions
         WHERE deleted_at IS NULL AND account_id IN (:ids) GROUP BY account_id`,
        { type: QueryTypes.SELECT, replacements: { ids: accounts.map((a) => a.id) } },
      )
    : [];
  const list = accounts.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    /** Quién tiene la plata (el responsable de esa caja). */
    holder: a.holder,
    active: a.active,
    balance: round2(a.initialBalance + Number(net.find((n) => n.account_id === a.id)?.net ?? 0)),
  }));
  return { accounts: list, total: round2(list.reduce((s, a) => s + a.balance, 0)) };
}

/** Lo previsto y lo gastado de cada campamento (gastos con rubro, menos sus anulaciones). */
async function campSpending(campIds: string[]) {
  if (!campIds.length) return { planned: new Map<string, number>(), spent: new Map<string, number>() };
  const lines = await CampBudgetLine.findAll({ where: { campId: campIds }, attributes: ['campId', 'planned'] });
  const planned = new Map<string, number>();
  for (const l of lines) planned.set(l.campId, round2((planned.get(l.campId) ?? 0) + l.planned));
  const rows = await sequelize.query<{ camp_id: string; spent: string }>(
    `SELECT camp_id, SUM(CASE WHEN kind='egreso' THEN amount ELSE -amount END) AS spent FROM transactions
     WHERE deleted_at IS NULL AND camp_id IN (:ids) AND camp_rubro IS NOT NULL GROUP BY camp_id`,
    { type: QueryTypes.SELECT, replacements: { ids: campIds } },
  );
  const spent = new Map(rows.map((r) => [r.camp_id, round2(Number(r.spent))]));
  return { planned, spent };
}

/** Campamentos de la unidad que paga el fondo y todavía no se rindieron. */
export async function fundCamps(unitId: string) {
  const camps = await Camp.findAll({
    where: { ownerUnitId: unitId, paidByFund: true, status: ['borrador', 'aprobado', 'realizado'] },
    attributes: ['id', 'name', 'startDate', 'endDate', 'status'],
    order: [['startDate', 'ASC']],
  });
  const { planned, spent } = await campSpending(camps.map((c) => c.id));
  return camps.map((c) => {
    const p = planned.get(c.id) ?? 0;
    const g = spent.get(c.id) ?? 0;
    return { id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate, status: c.status, planned: p, spent: g, remaining: round2(Math.max(0, p - g)) };
  });
}

/**
 * ¿Le alcanza la caja a la unidad? Lo que tiene, más lo que el Grupo le tiene que entregar del fondo del año, menos lo
 * que falta gastar de los campamentos que paga el fondo.
 */
export async function unitForecast(unitId: string, year: number) {
  const [box, fund, camps] = await Promise.all([unitAccounts(unitId), programFund(year, [unitId]), fundCamps(unitId)]);
  const row = fund.rows.get(unitId) ?? { cuotas: 0, accrued: 0, delivered: 0, pending: 0 };
  const committed = round2(camps.reduce((s, c) => s + c.remaining, 0));
  const pending = Math.max(0, row.pending);
  return {
    year,
    balance: box.total,
    accounts: box.accounts,
    fund: { share: fund.share, monthly: fund.monthly, hasPlan: fund.hasPlan, ...row },
    camps,
    committed,
    /** Lo que quedaría después de pagar lo previsto de los campamentos. */
    available: round2(box.total + pending - committed),
  };
}
