/**
 * Cobros de Secretaría: la pantalla simple para cobrar y anotar la caja (pensada para gente grande).
 *  - Buscar a la persona (chico o adulto) por nombre o DNI y ver lo que debe toda su familia.
 *  - Cobrar: se marcan los cargos, se usa primero el saldo a favor y después lo que entrega; lo que sobra queda a favor.
 *    Un recibo (R-<año>-0001) puede cubrir a varios hermanos. Se pueden cobrar cosas que no estaban cargadas.
 *  - Caja: anotar ingresos y gastos con los conceptos del Excel (4002 mantenimiento…), ver el mes y el saldo.
 *  - Familias: quién paga junto con quién (sirve para el descuento por hermano).
 * Todo esto es de quien cobra para todo el Grupo (Secretaría y Tesorería).
 */
import { Router, type Request } from 'express';
import { Op, QueryTypes, type Transaction as SqlTx } from 'sequelize';
import {
  canGroupWide,
  campGoingSchema,
  cashEntrySchema,
  CHARGE_CONCEPT_CATEGORY,
  CHARGE_CONCEPT_LABELS,
  cobroSchema,
  cobrosAccountsSchema,
  familyLinkSchema,
  familyNameSchema,
  MONTH_NAMES,
  personChargeSchema,
  round2,
  todayIso,
  type ChargeConcept,
  type PaymentMethod,
  type PersonKind,
  type PersonRef,
} from '../shared';
import { sequelize } from '../db';
import { Adult, AdultAssignment, Member, MemberGuardian, Guardian, Unit } from '../models';
import { Account, AppSetting, Camp, CampEnrollment, CampUnit, CashConcept, Category, Charge, Family, FamilyPerson, FeePlan, Invoice, Movement, Payment, PaymentAllocation } from '../models/treasury';
import { recomputeSiblings, resyncScope, unenroll } from '../lib/campFees';
import { authorizeSoon, draftInvoice, invoiceBrief, loadArcaConfig } from '../lib/arca';
import { writeAudit } from '../lib/audit';
import { currentContext } from '../lib/context';
import { assertOpen, nextReceiptNumber, refreshCharge } from '../lib/fees';
import { ah, badRequest, forbidden, notFound, parse } from '../lib/errors';

export const cobrosRouter = Router();

const NO_ID = '00000000-0000-0000-0000-000000000000';
const SETTINGS_KEY = 'cobros_accounts';
const FOLD_FROM = 'áéíóúüñàèìòùâêîôûäëïö';
const FOLD_TO = 'aeiouunaeiouaeiouaeio';
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Cobrar es de Secretaría y Tesorería (para todo el Grupo). */
function assertCobra(req: Request) {
  if (!canGroupWide(req.auth, 'fees', 'create')) throw forbidden('Cobrar es de Secretaría y Tesorería');
}
function assertCaja(req: Request, action: 'view' | 'create') {
  if (!canGroupWide(req.auth, 'accounting', action)) throw forbidden('La caja del Grupo la llevan Secretaría y Tesorería');
}

// ===================================================================
// Personas y familias
// ===================================================================
interface PersonInfo {
  kind: PersonKind;
  id: string;
  firstName: string;
  lastName: string;
  dni: string | null;
  birthDate: string | null;
  status: string;
  active: boolean;
  unit: { id: string; code: string; name: string; branch: string } | null;
}

async function loadPerson(ref: PersonRef, transaction?: SqlTx): Promise<PersonInfo> {
  if (ref.kind === 'member') {
    const m = await Member.findByPk(ref.id, {
      attributes: ['id', 'firstName', 'lastName', 'dni', 'birthDate', 'status', 'unitId'],
      include: [{ model: Unit, as: 'unit', attributes: ['id', 'code', 'name', 'branch'] }],
      transaction,
    });
    if (!m) throw notFound('No encontré a esa persona');
    return {
      kind: 'member',
      id: m.id,
      firstName: m.firstName,
      lastName: m.lastName,
      dni: m.dni,
      birthDate: m.birthDate,
      status: m.status,
      active: m.status === 'activo',
      unit: m.unit ? { id: m.unit.id, code: m.unit.code, name: m.unit.name, branch: m.unit.branch } : null,
    };
  }
  const a = await Adult.findByPk(ref.id, { attributes: ['id', 'firstName', 'lastName', 'dni', 'birthDate', 'status'], transaction });
  if (!a) throw notFound('No encontré a esa persona');
  return { kind: 'adult', id: a.id, firstName: a.firstName, lastName: a.lastName, dni: a.dni, birthDate: a.birthDate, status: a.status, active: a.status === 'alta', unit: null };
}

const refKey = (r: { kind: PersonKind; id: string }) => `${r.kind}:${r.id}`;
const personWhere = (r: PersonRef) => (r.kind === 'member' ? { memberId: r.id } : { adultId: r.id });

/** La familia de una persona (si tiene) y todas las personas de esa familia. */
async function familyOf(ref: PersonRef, transaction?: SqlTx) {
  const link = await FamilyPerson.findOne({ where: personWhere(ref), transaction });
  if (!link) return { family: null as Family | null, refs: [ref] };
  const family = await Family.findByPk(link.familyId, { transaction });
  if (!family) return { family: null, refs: [ref] };
  const rows = await FamilyPerson.findAll({ where: { familyId: family.id }, transaction });
  const refs: PersonRef[] = rows.map((r) => (r.memberId ? { kind: 'member', id: r.memberId } : { kind: 'adult', id: r.adultId! }));
  if (!refs.some((r) => refKey(r) === refKey(ref))) refs.unshift(ref);
  return { family, refs };
}

const idsOf = (refs: PersonRef[], kind: PersonKind) => refs.filter((r) => r.kind === kind).map((r) => r.id);

/** Saldo a favor: la parte de los pagos (no anulados) que todavía no se usó, del más viejo al más nuevo. */
async function creditPool(refs: PersonRef[], transaction?: SqlTx) {
  const members = idsOf(refs, 'member');
  const adults = idsOf(refs, 'adult');
  const rows = await sequelize.query<{ id: string; date: string; rest: string; receipt_number: string | null }>(
    `SELECT p.id, p.date::text AS date, p.receipt_number, p.amount - COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa WHERE pa.payment_id = p.id), 0) AS rest
     FROM payments p
     WHERE p.deleted_at IS NULL AND p.voided = false AND (p.member_id IN (:members) OR p.adult_id IN (:adults))
     ORDER BY p.date ASC, p.created_at ASC`,
    { type: QueryTypes.SELECT, replacements: { members: members.length ? members : [NO_ID], adults: adults.length ? adults : [NO_ID] }, transaction },
  );
  return rows.map((r) => ({ id: r.id, date: r.date, receiptNumber: r.receipt_number, rest: round2(Number(r.rest)) })).filter((r) => r.rest > 0.004);
}

/** Lo que debe cada persona (cargos pendientes o en parte pagos). */
async function pendingCharges(refs: PersonRef[], transaction?: SqlTx) {
  const members = idsOf(refs, 'member');
  const adults = idsOf(refs, 'adult');
  return Charge.findAll({
    where: {
      status: { [Op.in]: ['pendiente', 'parcial'] },
      [Op.or]: [{ memberId: members.length ? members : [NO_ID] }, { adultId: adults.length ? adults : [NO_ID] }],
    },
    include: [{ model: CashConcept, as: 'cashConcept', attributes: ['id', 'code', 'name'] }],
    order: [['dueDate', 'ASC'], ['period', 'ASC'], ['createdAt', 'ASC']],
    transaction,
  });
}

const chargeOwner = (c: Charge): PersonRef => (c.memberId ? { kind: 'member', id: c.memberId } : { kind: 'adult', id: c.adultId! });
const chargeLabel = (c: Charge) => c.description ?? c.cashConcept?.name ?? CHARGE_CONCEPT_LABELS[c.concept as ChargeConcept];

/** Nombre sugerido para el recibo: el primer responsable del chico (si tiene) o la misma persona. */
async function payerSuggestion(p: PersonInfo) {
  if (p.kind === 'member') {
    const link = await MemberGuardian.findOne({ where: { memberId: p.id }, include: [{ model: Guardian, as: 'guardian', attributes: ['name'] }], order: [['sortOrder', 'ASC']] });
    if (link?.guardian?.name) return link.guardian.name;
  }
  return `${p.firstName} ${p.lastName}`;
}

// ===================================================================
// Cuentas donde entra la plata según cómo se pagó
// ===================================================================
const METHOD_ACCOUNT_TYPE: Record<PaymentMethod, string> = { efectivo: 'efectivo', transferencia: 'banco', mercadopago: 'billetera', otro: 'efectivo' };

async function cobrosAccounts() {
  const row = await AppSetting.findByPk(SETTINGS_KEY);
  const saved = (row?.value ?? {}) as Partial<Record<PaymentMethod, string | null>>;
  const accounts = await Account.findAll({ where: { unitId: null, active: true }, order: [['name', 'ASC']] });
  const pick = (method: PaymentMethod) =>
    accounts.find((a) => a.id === saved[method]) ??
    (method === 'efectivo' || method === 'otro' ? accounts.find((a) => /secretar/i.test(a.name)) : undefined) ??
    accounts.find((a) => a.type === METHOD_ACCOUNT_TYPE[method]) ??
    accounts[0] ??
    null;
  const map = { efectivo: pick('efectivo'), transferencia: pick('transferencia'), mercadopago: pick('mercadopago'), otro: pick('otro') };
  return { map, accounts };
}
async function accountFor(method: PaymentMethod) {
  const { map } = await cobrosAccounts();
  const a = map[method];
  if (!a) throw badRequest('Todavía no hay una cuenta del Grupo donde anotar la plata: pedile a Tesorería que la cree en Contabilidad.');
  return a;
}

// ===================================================================
// Buscar
// ===================================================================
cobrosRouter.get(
  '/buscar',
  ah(async (req, res) => {
    assertCobra(req);
    const raw = String(req.query.q ?? '').trim();
    if (raw.length < 2) return res.json([]);
    const digits = raw.replace(/\D/g, '');
    const words = fold(raw)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !/^\d+$/.test(w))
      .slice(0, 5);
    if (!words.length && digits.length < 4) return res.json([]);
    const nameCond = (t: string) =>
      words.length ? words.map((_, i) => `translate(lower(concat_ws(' ', ${t}.first_name, ${t}.last_name)), '${FOLD_FROM}', '${FOLD_TO}') LIKE :w${i}`).join(' AND ') : 'false';
    const dniCond = (t: string) => (digits.length >= 4 ? `regexp_replace(COALESCE(${t}.dni, ''), '\\D', '', 'g') LIKE :dni` : 'false');
    const replacements: Record<string, string> = { dni: `%${digits}%` };
    words.forEach((w, i) => (replacements[`w${i}`] = `%${w}%`));
    const owed = (col: string) =>
      `(SELECT COALESCE(SUM(c.amount - c.paid_amount), 0) FROM charges c WHERE c.deleted_at IS NULL AND c.status IN ('pendiente','parcial') AND c.${col})`;
    const rows = await sequelize.query<{
      kind: PersonKind;
      id: string;
      first_name: string;
      last_name: string;
      dni: string | null;
      status: string;
      unit_name: string | null;
      unit_code: string | null;
      unit_branch: string | null;
      family_id: string | null;
      family_name: string | null;
      owed: string;
    }>(
      `SELECT * FROM (
         SELECT 'member' AS kind, m.id, m.first_name, m.last_name, m.dni, m.status, u.name AS unit_name, u.code AS unit_code, u.branch AS unit_branch,
                f.id AS family_id, f.name AS family_name, ${owed('member_id = m.id')} AS owed
         FROM members m LEFT JOIN units u ON u.id = m.unit_id
         LEFT JOIN family_people fp ON fp.member_id = m.id LEFT JOIN families f ON f.id = fp.family_id AND f.deleted_at IS NULL
         WHERE m.deleted_at IS NULL AND ((${nameCond('m')}) OR (${dniCond('m')}))
         UNION ALL
         SELECT 'adult' AS kind, a.id, a.first_name, a.last_name, a.dni, a.status, NULL, NULL, NULL,
                f.id, f.name, ${owed('adult_id = a.id')}
         FROM adults a
         LEFT JOIN family_people fp ON fp.adult_id = a.id LEFT JOIN families f ON f.id = fp.family_id AND f.deleted_at IS NULL
         WHERE a.deleted_at IS NULL AND ((${nameCond('a')}) OR (${dniCond('a')}))
       ) x
       ORDER BY (CASE WHEN x.status IN ('activo','alta') THEN 0 ELSE 1 END), x.last_name, x.first_name
       LIMIT 40`,
      { type: QueryTypes.SELECT, replacements },
    );
    res.json(
      rows.map((r) => ({
        kind: r.kind,
        id: r.id,
        firstName: r.first_name,
        lastName: r.last_name,
        dniEnd: r.dni ? r.dni.replace(/\D/g, '').slice(-3) : null,
        active: r.status === 'activo' || r.status === 'alta',
        unit: r.unit_name ? { name: r.unit_name, code: r.unit_code, branch: r.unit_branch } : null,
        family: r.family_id ? { id: r.family_id, name: r.family_name } : null,
        owed: round2(Number(r.owed)),
      })),
    );
  }),
);

// ===================================================================
// La familia de una persona: lo que debe cada uno, el saldo a favor y los últimos pagos
// ===================================================================
async function familyView(ref: PersonRef) {
  const main = await loadPerson(ref);
  const { family, refs } = await familyOf(ref);
  const people = [main, ...(await Promise.all(refs.filter((r) => refKey(r) !== refKey(ref)).map((r) => loadPerson(r))))];
  // El buscado primero; después los chicos del mayor al menor y los adultos
  const [first, ...rest] = people;
  rest.sort((a, b) => (a.kind === b.kind ? (a.birthDate ?? '9999').localeCompare(b.birthDate ?? '9999') : a.kind === 'member' ? -1 : 1));
  const ordered = [first, ...rest];
  const [charges, credit] = await Promise.all([pendingCharges(refs), creditPool(refs)]);
  const members = idsOf(refs, 'member');
  const adults = idsOf(refs, 'adult');
  const payments = await Payment.findAll({
    where: { [Op.or]: [{ memberId: members.length ? members : [NO_ID] }, { adultId: adults.length ? adults : [NO_ID] }] },
    attributes: ['id', 'date', 'amount', 'method', 'receiptNumber', 'payerName', 'voided', 'memberId', 'adultId', 'createdAt'],
    include: [{ model: PaymentAllocation, as: 'allocations', attributes: ['id', 'amount'], include: [{ model: Charge, as: 'charge', attributes: ['id', 'description', 'concept', 'memberId', 'adultId'] }] }],
    order: [['date', 'DESC'], ['createdAt', 'DESC']],
    limit: 12,
  });
  const nameOf = new Map(ordered.map((p) => [refKey(p), p.firstName]));
  // Campamento anual en cuotas: si cada uno va o no va
  const plans = await activePlans();
  const scopeIds = plans.flatMap((pl) => pl.campIds);
  const enrs = scopeIds.length
    ? await CampEnrollment.findAll({
        where: { campId: scopeIds, [Op.or]: [{ memberId: members.length ? members : [NO_ID] }, { adultId: adults.length ? adults : [NO_ID] }] },
        include: [{ model: Charge, as: 'installmentCharges', attributes: ['amount', 'paidAmount', 'status'], required: false }],
      })
    : [];
  const campsOf = (p: PersonInfo) =>
    plans
      .filter((pl) => p.kind === 'adult' || !pl.unitIds.size || (!!p.unit && pl.unitIds.has(p.unit.id)))
      .map((pl) => {
        const e = enrs.find((x) => (p.kind === 'member' ? x.memberId : x.adultId) === p.id && pl.campIds.includes(x.campId));
        const live = (e?.installmentCharges ?? []).filter((c) => c.status !== 'anulado');
        return {
          planId: pl.plan.id,
          name: pl.plan.name,
          startDate: pl.plan.startDate,
          going: !!e,
          total: round2(live.reduce((s, c) => s + c.amount, 0)),
          paid: round2(live.reduce((s, c) => s + c.paidAmount, 0)),
        };
      });
  return {
    family: family ? { id: family.id, name: family.name } : null,
    people: ordered.map((p) => ({
      ...p,
      camps: campsOf(p),
      charges: charges
        .filter((c) => refKey(chargeOwner(c)) === refKey(p))
        .map((c) => ({
          id: c.id,
          concept: c.concept,
          period: c.period,
          label: chargeLabel(c),
          amount: c.amount,
          paid: c.paidAmount,
          owed: round2(c.amount - c.paidAmount),
          dueDate: c.dueDate,
          overdue: !!c.dueDate && c.dueDate < todayIso(),
          // Cuota del campamento: se saca con «No va», no con el tachito
          campInstallment: c.campEnrollmentId ? c.installment : null,
        })),
    })),
    credit: round2(credit.reduce((s, c) => s + c.rest, 0)),
    // De dónde viene el saldo a favor: qué día y con qué recibo se dejó
    credits: credit.map((c) => ({ paymentId: c.id, date: c.date, receiptNumber: c.receiptNumber, rest: c.rest })),
    payments: payments.map((p) => ({
      id: p.id,
      date: p.date,
      amount: p.amount,
      method: p.method,
      receiptNumber: p.receiptNumber,
      voided: p.voided,
      lines: (p.allocations ?? []).map((a) => ({
        amount: a.amount,
        label: a.charge ? `${a.charge.description ?? CHARGE_CONCEPT_LABELS[a.charge.concept as ChargeConcept]}` : '',
        who: a.charge ? nameOf.get(refKey(chargeOwner(a.charge))) ?? null : null,
      })),
      left: round2(p.amount - (p.allocations ?? []).reduce((s, a) => s + a.amount, 0)),
    })),
    payerName: await payerSuggestion(main),
    // Factura C de ARCA: si está encendida, y el último DNI que se usó para esta familia (para no tipearlo cada mes)
    invoicing: await invoicingFor(payments.map((p) => p.id)),
  };
}

async function invoicingFor(paymentIds: string[]) {
  const cfg = await loadArcaConfig();
  if (!cfg.enabled) return null;
  const last = paymentIds.length
    ? await Invoice.findOne({ where: { paymentId: paymentIds, cbteType: 11, docType: 96 }, order: [['createdAt', 'DESC']], attributes: ['docNumber'] })
    : null;
  return { environment: cfg.environment, lastDni: last?.docNumber ?? null };
}

// ===================================================================
// Campamento anual en cuotas: va o no va (la misma lista que en el campamento)
// ===================================================================
/** Los campamentos del Grupo con cuotas que todavía no terminaron, con los de sus unidades. */
async function activePlans(transaction?: SqlTx) {
  const plans = (
    await Camp.findAll({
      where: { parentCampId: null, status: ['borrador', 'aprobado'], endDate: { [Op.gte]: todayIso() } },
      include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }],
      order: [['startDate', 'ASC']],
      transaction,
    })
  ).filter((c) => c.installments?.length);
  const out: { plan: Camp; children: Camp[]; campIds: string[]; unitIds: Set<string> }[] = [];
  for (const plan of plans) {
    const children = await Camp.findAll({ where: { parentCampId: plan.id }, attributes: ['id', 'name', 'ownerUnitId'], transaction });
    const unitIds = new Set([...(plan.campUnits ?? []).map((cu) => cu.unitId), ...children.map((c) => c.ownerUnitId).filter((x): x is string => !!x)]);
    out.push({ plan, children, campIds: [plan.id, ...children.map((c) => c.id)], unitIds });
  }
  return out;
}

cobrosRouter.post(
  '/campamento',
  ah(async (req, res) => {
    assertCobra(req);
    const data = parse(campGoingSchema, req.body);
    const pl = (await activePlans()).find((x) => x.plan.id === data.planId);
    if (!pl) throw badRequest('Ese campamento ya no se está cobrando');
    const person = await loadPerson(data.person);
    const who = data.person.kind === 'member' ? { memberId: person.id } : { adultId: person.id };
    await sequelize.transaction(async (transaction) => {
      const enr = await CampEnrollment.findOne({ where: { ...who, campId: pl.campIds }, transaction });
      if (data.going) {
        if (enr) return;
        // Va al campamento de su unidad, si hay uno; si no, al del Grupo
        let unitId = person.unit?.id ?? null;
        if (person.kind === 'adult') {
          const a = await AdultAssignment.findOne({ where: { adultId: person.id, year: Number(todayIso().slice(0, 4)), unitId: { [Op.ne]: null } }, attributes: ['unitId'], transaction });
          unitId = a?.unitId ?? null;
        }
        const target = pl.children.find((c) => c.ownerUnitId === unitId) ?? pl.plan;
        const created = await CampEnrollment.create({ campId: target.id, ...who, cost: person.kind === 'member' ? pl.plan.cost : pl.plan.adultCost, discountPct: 0 }, { transaction });
        await resyncScope(pl.plan, transaction, new Set([created.id, ...(await recomputeSiblings(pl.plan, transaction))]));
        await writeAudit({ action: 'create', entity: 'CampEnrollment', entityId: created.id, summary: `${person.lastName}, ${person.firstName} va a ${target.name} (en Cobrar)` }, transaction);
      } else {
        if (!enr) return;
        await unenroll(enr, transaction);
        await resyncScope(pl.plan, transaction, await recomputeSiblings(pl.plan, transaction));
        await writeAudit({ action: 'delete', entity: 'CampEnrollment', entityId: enr.id, summary: `${person.lastName}, ${person.firstName} no va a ${pl.plan.name} (en Cobrar)` }, transaction);
      }
    });
    res.json({ ok: true });
  }),
);

cobrosRouter.get(
  '/persona/:kind/:id',
  ah(async (req, res) => {
    assertCobra(req);
    const kind = req.params.kind === 'adult' ? 'adult' : 'member';
    const view = await familyView({ kind, id: req.params.id });
    res.json({ ...view, canVoid: canGroupWide(req.auth, 'fees', 'delete') });
  }),
);

// ===================================================================
// Cobrar
// ===================================================================
/** Categoría contable de un cargo: la de su concepto del Excel o la de su tipo (cuota, afiliación…). */
async function categoryIdFor(c: Charge, cache: Map<string, string | null>, transaction: SqlTx) {
  const code = c.cashConceptId ? `concept:${c.cashConceptId}` : `code:${CHARGE_CONCEPT_CATEGORY[c.concept as ChargeConcept]}`;
  if (cache.has(code)) return cache.get(code)!;
  let id: string | null = null;
  if (c.cashConceptId) id = (await CashConcept.findByPk(c.cashConceptId, { attributes: ['categoryId'], transaction }))?.categoryId ?? null;
  if (!id) id = (await Category.findOne({ where: { code: CHARGE_CONCEPT_CATEGORY[c.concept as ChargeConcept] }, attributes: ['id'], transaction }))?.id ?? null;
  cache.set(code, id);
  return id;
}

cobrosRouter.post(
  '/pagar',
  ah(async (req, res) => {
    assertCobra(req);
    const data = parse(cobroSchema, req.body);
    const account = await accountFor(data.method);
    const result = await sequelize.transaction(async (transaction) => {
      await assertOpen(data.date, transaction);
      const payer = await loadPerson(data.payer, transaction);
      const { refs } = await familyOf(data.payer, transaction);
      const circle = new Set(refs.map(refKey));

      // Lo que se cobra y no estaba cargado
      const created: Charge[] = [];
      for (const x of data.extras) {
        if (!circle.has(refKey(x.person))) throw badRequest('Esa persona no es de esta familia');
        const who = await loadPerson(x.person, transaction);
        const concept = await CashConcept.findByPk(x.conceptId, { transaction });
        if (!concept || concept.kind !== 'ingreso') throw badRequest('Revisá los datos', { conceptId: 'Elegí qué se cobra' });
        const kind = (concept.chargeConcept ?? 'otro') as ChargeConcept;
        let period: string | null = null;
        if (kind === 'cuota') {
          if (!x.period) throw badRequest('Revisá los datos', { period: 'Elegí de qué mes es la cuota' });
          period = x.period;
        } else if (kind === 'afiliacion') period = data.date.slice(0, 4);
        if (period) {
          const dup = await Charge.findOne({ where: { ...personWhere(x.person), concept: kind, period, status: { [Op.ne]: 'anulado' } }, transaction });
          if (dup) {
            const what = kind === 'cuota' ? `la cuota de ${MONTH_NAMES[Number(period.slice(5, 7)) - 1].toLowerCase()} ${period.slice(0, 4)}` : `la afiliación ${period}`;
            throw badRequest(`${who.firstName} ya tiene cargada ${what}: marcala en la lista${dup.status === 'pagado' ? ' (ya está paga)' : ''}.`);
          }
        }
        const description =
          x.description ||
          (kind === 'cuota' && period ? `Cuota ${MONTH_NAMES[Number(period.slice(5, 7)) - 1].toLowerCase()} ${period.slice(0, 4)}` : concept.name);
        created.push(
          await Charge.create(
            {
              ...(x.person.kind === 'member' ? { memberId: x.person.id } : { adultId: x.person.id }),
              concept: kind,
              period,
              description: description.slice(0, 200),
              amount: x.amount,
              paidAmount: 0,
              dueDate: data.date,
              status: 'pendiente',
              cashConceptId: concept.id,
            },
            { transaction },
          ),
        );
      }

      // Los cargos elegidos, en el orden en que llegaron (y después los nuevos)
      const ids = [...new Set(data.chargeIds)];
      const found = ids.length ? await Charge.findAll({ where: { id: ids }, transaction, lock: transaction.LOCK.UPDATE }) : [];
      if (found.length !== ids.length) throw badRequest('Algún cargo ya no existe: volvé a abrir la familia');
      const charges = [...ids.map((id) => found.find((c) => c.id === id)!), ...created];
      for (const c of charges) {
        if (!circle.has(refKey(chargeOwner(c)))) throw badRequest('Hay cargos que no son de esta familia');
        if (c.status !== 'pendiente' && c.status !== 'parcial') throw badRequest(`«${chargeLabel(c)}» ya está pago: volvé a abrir la familia`);
      }
      const owed = new Map(charges.map((c) => [c.id, round2(c.amount - c.paidAmount)]));
      const totalOwed = round2([...owed.values()].reduce((s, v) => s + v, 0));
      if (!charges.length && data.amount <= 0) throw badRequest('Marcá qué paga o escribí cuánto entrega');

      // 1) El saldo a favor (de pagos anteriores de la familia)
      let creditUsed = 0;
      if (data.useCredit && totalOwed > 0) {
        const pool = await creditPool(refs, transaction);
        for (const p of pool) {
          let rest = p.rest;
          for (const c of charges) {
            const o = owed.get(c.id)!;
            if (rest <= 0.004 || o <= 0.004) continue;
            const part = round2(Math.min(rest, o));
            await PaymentAllocation.create({ paymentId: p.id, chargeId: c.id, amount: part }, { transaction });
            owed.set(c.id, round2(o - part));
            rest = round2(rest - part);
            creditUsed = round2(creditUsed + part);
          }
        }
      }

      // 2) Lo que entrega
      let payment: Payment | null = null;
      let invoice: Invoice | null = null;
      let left = 0;
      if (data.amount > 0) {
        const receiptNumber = await nextReceiptNumber(Number(data.date.slice(0, 4)), transaction);
        payment = await Payment.create(
          {
            ...(payer.kind === 'member' ? { memberId: payer.id } : { adultId: payer.id }),
            date: data.date,
            amount: data.amount,
            method: data.method,
            accountId: account.id,
            receiptNumber,
            payerName: data.payerName ?? null,
            notes: data.notes ?? null,
          },
          { transaction },
        );
        let rest = data.amount;
        const cuotas: { amount: number; period: string | null }[] = [];
        const groups = new Map<string, { categoryId: string | null; cashConceptId: string | null; campId: string | null; amount: number; labels: string[] }>();
        const cache = new Map<string, string | null>();
        const names = new Map<string, string>();
        for (const c of charges) {
          const o = owed.get(c.id)!;
          if (rest <= 0.004 || o <= 0.004) continue;
          const part = round2(Math.min(rest, o));
          await PaymentAllocation.create({ paymentId: payment.id, chargeId: c.id, amount: part }, { transaction });
          owed.set(c.id, round2(o - part));
          rest = round2(rest - part);
          if (c.concept === 'cuota') cuotas.push({ amount: part, period: c.period });
          const categoryId = await categoryIdFor(c, cache, transaction);
          // Lo del campamento queda en ese campamento (así cierra su resultado)
          const key = `${categoryId}|${c.cashConceptId ?? ''}|${c.campId ?? ''}`;
          const g = groups.get(key) ?? { categoryId, cashConceptId: c.cashConceptId, campId: c.campId, amount: 0, labels: [] };
          g.amount = round2(g.amount + part);
          const owner = chargeOwner(c);
          if (!names.has(refKey(owner))) names.set(refKey(owner), (await loadPerson(owner, transaction)).firstName);
          g.labels.push(`${chargeLabel(c)}${refs.length > 1 ? ` (${names.get(refKey(owner))})` : ''}`);
          groups.set(key, g);
        }
        left = rest;
        // Factura C de ARCA: solo las cuotas mensuales pagadas por transferencia o Mercado Pago
        invoice = await draftInvoice(
          { paymentId: payment.id, method: data.method, cuotas, dni: data.invoiceDni || null, recipientName: data.payerName || `${payer.firstName} ${payer.lastName}`, userId: currentContext().userId },
          transaction,
        );
        const who = `${payer.lastName}, ${payer.firstName}`;
        for (const g of groups.values()) {
          await Movement.create(
            {
              date: data.date,
              kind: 'ingreso',
              accountId: account.id,
              categoryId: g.categoryId,
              cashConceptId: g.cashConceptId,
              campId: g.campId,
              amount: g.amount,
              description: `${receiptNumber} · ${who} · ${g.labels.join(', ')}`.slice(0, 300),
              paymentId: payment.id,
              createdByUserId: currentContext().userId,
            },
            { transaction },
          );
        }
        if (left > 0.004) {
          const cat = await Category.findOne({ where: { code: 'pagos_a_cuenta' }, attributes: ['id'], transaction });
          await Movement.create(
            {
              date: data.date,
              kind: 'ingreso',
              accountId: account.id,
              categoryId: cat?.id ?? null,
              amount: left,
              description: `${receiptNumber} · ${who} · queda a favor`.slice(0, 300),
              paymentId: payment.id,
              createdByUserId: currentContext().userId,
            },
            { transaction },
          );
        }
      }
      for (const c of charges) await refreshCharge(c.id, transaction);
      const paidNow = charges.filter((c) => owed.get(c.id)! <= 0.004).length;
      await writeAudit(
        {
          action: 'create',
          entity: 'Payment',
          entityId: payment?.id ?? null,
          summary: payment
            ? `Cobro ${payment.receiptNumber}: $ ${data.amount} de ${payer.lastName}, ${payer.firstName}${creditUsed ? ` (+ $ ${creditUsed} del saldo a favor)` : ''}`
            : `Se usó el saldo a favor de ${payer.lastName}, ${payer.firstName}: $ ${creditUsed}`,
        },
        transaction,
      );
      const stillOwed = round2(charges.reduce((s, c) => s + owed.get(c.id)!, 0));
      return { paymentId: payment?.id ?? null, receiptNumber: payment?.receiptNumber ?? null, creditUsed, left: round2(left), paidCharges: paidNow, stillOwed, invoiceId: invoice?.id ?? null };
    });
    // Ya guardado el cobro, se pide la factura (si ARCA tarda o falla, el cobro queda igual y se reintenta)
    const inv = result.invoiceId ? ((await authorizeSoon(result.invoiceId)) ?? (await Invoice.findByPk(result.invoiceId))) : null;
    res.status(201).json({ ...result, invoice: inv ? invoiceBrief(inv) : null });
  }),
);

/** Cargar algo que una persona debe, sin cobrarlo todavía. */
cobrosRouter.post(
  '/cargos',
  ah(async (req, res) => {
    assertCobra(req);
    const data = parse(personChargeSchema, req.body);
    const who = await loadPerson(data.person);
    const concept = await CashConcept.findByPk(data.conceptId);
    if (!concept || concept.kind !== 'ingreso') throw badRequest('Revisá los datos', { conceptId: 'Elegí qué debe' });
    const kind = (concept.chargeConcept ?? 'otro') as ChargeConcept;
    const period = kind === 'cuota' ? data.period : kind === 'afiliacion' ? todayIso().slice(0, 4) : null;
    if (kind === 'cuota' && !period) throw badRequest('Revisá los datos', { period: 'Elegí de qué mes es la cuota' });
    if (period) {
      const dup = await Charge.findOne({ where: { ...personWhere(data.person), concept: kind, period, status: { [Op.ne]: 'anulado' } } });
      if (dup) throw badRequest(`${who.firstName} ya tiene eso cargado`);
    }
    const c = await Charge.create({
      ...(data.person.kind === 'member' ? { memberId: data.person.id } : { adultId: data.person.id }),
      concept: kind,
      period,
      description: (data.description || (kind === 'cuota' && period ? `Cuota ${MONTH_NAMES[Number(period.slice(5, 7)) - 1].toLowerCase()} ${period.slice(0, 4)}` : concept.name)).slice(0, 200),
      amount: data.amount,
      paidAmount: 0,
      dueDate: todayIso(),
      status: 'pendiente',
      cashConceptId: concept.id,
    });
    res.status(201).json({ id: c.id });
  }),
);

/** Sacar un cargo que se cargó por error (si no tiene pagos). */
cobrosRouter.post(
  '/cargos/:id/anular',
  ah(async (req, res) => {
    assertCobra(req);
    const c = await Charge.findByPk(req.params.id);
    if (!c) throw notFound();
    if (c.paidAmount > 0) throw badRequest('Ya tiene pagos: primero hay que anular el recibo');
    if (c.campEnrollmentId) throw badRequest('Es una cuota del campamento: si no va, tocá «No va» en el campamento');
    await c.update({ status: 'anulado' });
    await writeAudit({ action: 'update', entity: 'Charge', entityId: c.id, summary: `Cargo anulado: ${chargeLabel(c)} ($ ${c.amount})` });
    res.json({ ok: true });
  }),
);

// ===================================================================
// Familias
// ===================================================================
/** Sumar a una persona a la familia de otra (si ninguna tiene, se crea «Familia <apellido>»). */
cobrosRouter.post(
  '/familias/sumar',
  ah(async (req, res) => {
    assertCobra(req);
    const data = parse(familyLinkSchema, req.body);
    if (refKey(data.to) === refKey(data.person)) throw badRequest('Es la misma persona');
    const [to, person] = await Promise.all([loadPerson(data.to), loadPerson(data.person)]);
    await sequelize.transaction(async (transaction) => {
      const [linkTo, linkPerson] = await Promise.all([
        FamilyPerson.findOne({ where: personWhere(data.to), transaction }),
        FamilyPerson.findOne({ where: personWhere(data.person), transaction }),
      ]);
      let familyId = linkTo?.familyId ?? null;
      if (!familyId) {
        const f = await Family.create({ name: `Familia ${to.lastName.split(/\s+/)[0]}` }, { transaction });
        familyId = f.id;
        await FamilyPerson.create({ familyId, ...personWhere(data.to) }, { transaction });
      }
      // Si estaba en otra familia, pasa (con los suyos no: solo esa persona)
      if (linkPerson) {
        if (linkPerson.familyId === familyId) return;
        await linkPerson.destroy({ transaction });
        await cleanupFamily(linkPerson.familyId, transaction);
      }
      await FamilyPerson.create({ familyId, ...personWhere(data.person) }, { transaction });
      // Armada (o tocada) a mano: no se pisa si se vuelve a cargar el Excel
      await Family.update({ source: null }, { where: { id: familyId }, transaction });
      await writeAudit({ action: 'update', entity: 'Family', entityId: familyId, summary: `${person.lastName}, ${person.firstName} se suma a la familia de ${to.lastName}, ${to.firstName}` }, transaction);
    });
    res.json({ ok: true });
  }),
);

async function cleanupFamily(familyId: string, transaction: SqlTx) {
  const left = await FamilyPerson.count({ where: { familyId }, transaction });
  if (left <= 1) {
    await FamilyPerson.destroy({ where: { familyId }, transaction });
    await Family.destroy({ where: { id: familyId }, transaction });
  } else await Family.update({ source: null }, { where: { id: familyId }, transaction });
}

/** Sacar a una persona de su familia. */
cobrosRouter.post(
  '/familias/sacar',
  ah(async (req, res) => {
    assertCobra(req);
    const ref = parse(familyLinkSchema.shape.person, req.body);
    const p = await loadPerson(ref);
    await sequelize.transaction(async (transaction) => {
      const link = await FamilyPerson.findOne({ where: personWhere(ref), transaction });
      if (!link) return;
      await link.destroy({ transaction });
      await cleanupFamily(link.familyId, transaction);
      await writeAudit({ action: 'update', entity: 'Family', entityId: link.familyId, summary: `${p.lastName}, ${p.firstName} sale de su familia` }, transaction);
    });
    res.json({ ok: true });
  }),
);

cobrosRouter.put(
  '/familias/:id',
  ah(async (req, res) => {
    assertCobra(req);
    const { name } = parse(familyNameSchema, req.body);
    const f = await Family.findByPk(req.params.id);
    if (!f) throw notFound();
    await f.update({ name, source: null });
    res.json({ ok: true });
  }),
);

// ===================================================================
// Inicio de Cobrar: lo de hoy y si falta generar la cuota del mes
// ===================================================================
cobrosRouter.get(
  '/inicio',
  ah(async (req, res) => {
    assertCobra(req);
    const today = todayIso();
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const [plan, todayRows] = await Promise.all([
      FeePlan.findOne({ where: { year } }),
      sequelize.query<{ n: number; total: string | null }>(
        `SELECT COUNT(*)::int AS n, SUM(amount) AS total FROM payments WHERE deleted_at IS NULL AND voided = false AND date = :today`,
        { type: QueryTypes.SELECT, replacements: { today } },
      ),
    ]);
    let monthStatus: { year: number; month: number; label: string; generated: boolean; canGenerate: boolean } | null = null;
    if (plan && plan.months.includes(month)) {
      const period = `${year}-${String(month).padStart(2, '0')}`;
      const generated = (await Charge.count({ where: { concept: 'cuota', period, memberId: { [Op.ne]: null }, status: { [Op.ne]: 'anulado' } } })) > 0;
      monthStatus = { year, month, label: `${MONTH_NAMES[month - 1]} ${year}`, generated, canGenerate: canGroupWide(req.auth, 'fees', 'edit') };
    }
    res.json({
      today: { receipts: todayRows[0]?.n ?? 0, total: round2(Number(todayRows[0]?.total ?? 0)) },
      plan: plan ? { year, monthlyAmount: plan.monthlyAmount, siblingDiscountAmount: plan.siblingDiscountAmount, months: plan.months } : null,
      monthStatus,
    });
  }),
);

// ===================================================================
// Conceptos de la caja
// ===================================================================
cobrosRouter.get(
  '/conceptos',
  ah(async (req, res) => {
    if (!canGroupWide(req.auth, 'fees', 'create') && !canGroupWide(req.auth, 'accounting', 'view')) throw forbidden();
    const rows = await CashConcept.findAll({
      where: { active: true },
      include: [{ model: Category, as: 'category', attributes: ['id', 'name', 'code'] }],
      order: [['code', 'ASC']],
    });
    res.json(rows.map((c) => ({ id: c.id, code: c.code, name: c.name, kind: c.kind, chargeConcept: c.chargeConcept, category: c.category ? { id: c.category.id, name: c.category.name } : null })));
  }),
);

// ===================================================================
// Caja: el mes, el saldo y anotar ingresos y gastos
// ===================================================================
cobrosRouter.get(
  '/caja',
  ah(async (req, res) => {
    assertCaja(req, 'view');
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : todayIso().slice(0, 7);
    // ?year=AAAA: todo el año, mes por mes
    const year = /^\d{4}$/.test(String(req.query.year ?? '')) ? String(req.query.year) : null;
    const from = year ? `${year}-01-01` : `${month}-01`;
    const next = year ? `${Number(year) + 1}-01-01` : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const { map, accounts } = await cobrosAccounts();
    const ids = [...new Set(Object.values(map).filter((a): a is Account => !!a).map((a) => a.id))];
    const balances = await sequelize.query<{ account_id: string; net: string; before: string }>(
      `SELECT account_id, SUM(CASE WHEN kind='ingreso' THEN amount ELSE -amount END) AS net,
              SUM(CASE WHEN date < :from THEN (CASE WHEN kind='ingreso' THEN amount ELSE -amount END) ELSE 0 END) AS before
       FROM transactions WHERE deleted_at IS NULL AND account_id IN (:ids) GROUP BY account_id`,
      { type: QueryTypes.SELECT, replacements: { ids: ids.length ? ids : [NO_ID], from } },
    );
    const accs = accounts
      .filter((a) => ids.includes(a.id))
      .map((a) => {
        const b = balances.find((x) => x.account_id === a.id);
        return { id: a.id, name: a.name, type: a.type, balance: round2(a.initialBalance + Number(b?.net ?? 0)), start: round2(a.initialBalance + Number(b?.before ?? 0)) };
      });
    const movements = ids.length
      ? await Movement.findAll({
          where: { accountId: ids, date: { [Op.gte]: from, [Op.lt]: next } },
          include: [
            { model: Category, as: 'category', attributes: ['id', 'name'] },
            { model: CashConcept, as: 'cashConcept', attributes: ['id', 'code', 'name'] },
            { model: Payment, as: 'payment', attributes: ['id', 'receiptNumber'] },
            { model: Account, as: 'account', attributes: ['id', 'name'] },
          ],
          order: [['date', 'DESC'], ['createdAt', 'DESC']],
          limit: year ? 8000 : 1500,
        })
      : [];
    const sum = (k: 'ingreso' | 'egreso') => round2(movements.filter((m) => m.kind === k).reduce((s, m) => s + m.amount, 0));
    // Mes por mes (para la vista del año): lo que entró y salió según la fecha en que se movió la plata
    const months = new Map<string, { month: string; ingreso: number; egreso: number }>();
    for (const m of movements) {
      const key = m.date.slice(0, 7);
      const row = months.get(key) ?? { month: key, ingreso: 0, egreso: 0 };
      row[m.kind] = round2(row[m.kind] + m.amount);
      months.set(key, row);
    }
    // Por concepto (como en el Excel): ingresos y gastos del mes
    const byConcept = new Map<string, { key: string; code: number | null; name: string; ingreso: number; egreso: number }>();
    for (const m of movements) {
      const key = m.cashConcept ? `c${m.cashConcept.code}` : `k${m.category?.id ?? 'sin'}`;
      const row = byConcept.get(key) ?? { key, code: m.cashConcept?.code ?? null, name: m.cashConcept?.name ?? m.category?.name ?? 'Sin concepto', ingreso: 0, egreso: 0 };
      row[m.kind] = round2(row[m.kind] + m.amount);
      byConcept.set(key, row);
    }
    res.json({
      month,
      year,
      byMonth: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
      accounts: accs,
      total: round2(accs.reduce((s, a) => s + a.balance, 0)),
      start: round2(accs.reduce((s, a) => s + a.start, 0)),
      totals: { ingreso: sum('ingreso'), egreso: sum('egreso') },
      byConcept: [...byConcept.values()].sort((a, b) => (a.code ?? 99999) - (b.code ?? 99999) || a.name.localeCompare(b.name)),
      movements: movements.map((m) => ({
        id: m.id,
        date: m.date,
        kind: m.kind,
        amount: m.amount,
        description: m.description,
        voided: m.voided,
        reversesId: m.reversesId,
        concept: m.cashConcept ? { code: m.cashConcept.code, name: m.cashConcept.name } : null,
        category: m.category?.name ?? null,
        account: m.account?.name ?? null,
        payment: m.payment ? { id: m.payment.id, receiptNumber: m.payment.receiptNumber } : null,
      })),
      canCreate: canGroupWide(req.auth, 'accounting', 'create'),
      canVoid: canGroupWide(req.auth, 'accounting', 'edit'),
      methods: Object.fromEntries(Object.entries(map).map(([k, a]) => [k, a ? { id: a.id, name: a.name } : null])),
    });
  }),
);

cobrosRouter.post(
  '/caja',
  ah(async (req, res) => {
    assertCaja(req, 'create');
    const data = parse(cashEntrySchema, req.body);
    const concept = await CashConcept.findByPk(data.conceptId);
    if (!concept) throw badRequest('Revisá los datos', { conceptId: 'Elegí qué es' });
    const account = await accountFor(data.method);
    await assertOpen(data.date);
    const m = await Movement.create({
      date: data.date,
      kind: concept.kind,
      accountId: account.id,
      categoryId: concept.categoryId,
      cashConceptId: concept.id,
      amount: data.amount,
      description: (data.description ? `${concept.name} · ${data.description}` : concept.name).slice(0, 300),
      createdByUserId: currentContext().userId,
    });
    await writeAudit({ action: 'create', entity: 'Movement', entityId: m.id, summary: `Caja: ${concept.kind === 'ingreso' ? 'ingreso' : 'gasto'} ${concept.code} ${concept.name} $ ${data.amount}` });
    res.status(201).json({ id: m.id });
  }),
);

/** En qué cuenta entra la plata según cómo se pagó (lo define Tesorería). */
cobrosRouter.get(
  '/cuentas',
  ah(async (req, res) => {
    assertCaja(req, 'view');
    const { map, accounts } = await cobrosAccounts();
    res.json({ map: Object.fromEntries(Object.entries(map).map(([k, a]) => [k, a?.id ?? null])), accounts: accounts.map((a) => ({ id: a.id, name: a.name, type: a.type })) });
  }),
);
cobrosRouter.put(
  '/cuentas',
  ah(async (req, res) => {
    if (!canGroupWide(req.auth, 'accounting', 'approve')) throw forbidden('Las cuentas las define Tesorería');
    const data = parse(cobrosAccountsSchema, req.body);
    const row = await AppSetting.findByPk(SETTINGS_KEY);
    if (row) await row.update({ value: data });
    else await AppSetting.create({ key: SETTINGS_KEY, value: data });
    res.json({ ok: true });
  }),
);
