/**
 * Etapa 6: campamentos, acantonamientos y salidas de unidad.
 * Inscripción (con su cargo en la cuenta corriente del protagonista), legajo con semáforo, presupuesto por rubro
 * vs. real (movimientos con campId), logística (menú, compras, transporte, materiales) y catálogo de lugares de acampe.
 * Permisos por la unidad organizadora (sin unidad = del Grupo: solo permisos de todo el Grupo).
 */
import { Router, type Request, type Response } from 'express';
import { accountIdsFor, withClosedMonth } from '../lib/accountAccess';
import { col, fn, Op, QueryTypes, type Transaction as SqlTx } from 'sequelize';
import { z } from 'zod';
import {
  BRANCH_INFO,
  BRANCHES,
  CAMP_RUBROS,
  CAMP_TYPE_LABELS,
  campBudgetBulkSchema,
  campDayMinute,
  campGridSchema,
  campModelDaySchema,
  campFeedbackSchema,
  campSupportCarsSchema,
  hasVehicleData,
  canGroupWide,
  DEFAULT_CAMP_MODEL_DAY,
  sameMoment,
  campBudgetLineSchema,
  campMenuSchema,
  campNights,
  campCloneSchema,
  campPermitSchema,
  campPermitSignSchema,
  campRenderSchema,
  campSchema,
  campShoppingSchema,
  campSiteSchema,
  can,
  documentStatus,
  enrollmentSchema,
  formatDate,
  formatMoney,
  GROUP_INFO,
  hasProgramWoodBadge,
  campFeePlanSchema,
  enrollSchema,
  round2,
  splitMeetingNotes,
  unitsWith,
  type Branch,
  type CampType,
} from '../shared';
import { sequelize } from '../db';
import { Adult, AdultAssignment, AdultCourse, Course, DocumentType, Member, MemberDocument, SmallGroup, Unit, User } from '../models';
import { SignedAuthorization } from '../models/authorizations';
import {
  Account,
  AppSetting,
  Camp,
  CampDay,
  CampFeedback,
  CampBudgetLine,
  CampEnrollment,
  CampMenuItem,
  CampShoppingItem,
  CampSite,
  CampUnit,
  Category,
  Charge,
  GroupEvent,
  Movement,
} from '../models/treasury';
import { chargesSummary, enrollmentNet, planOf, recomputeSiblings, resyncScope, scopeOf, syncEnrollmentCharges, unenroll } from '../lib/campFees';
import { writeAudit } from '../lib/audit';
import { notifyInApp, notifyReferents, unitTeamRecipients } from '../lib/notify';
import { currentContext } from '../lib/context';
import { ah, badRequest, forbidden, notFound, parse } from '../lib/errors';
import { campProgram, gridOf } from '../lib/campProgram';
import { unitForecast } from '../lib/unitBox';
import { buildPermit, permitPdfData, permitToStore, savedSignatureOf, supportVehicles, SUPPORT_VEHICLE_KEY, type PermitSignature } from '../lib/campPermit';
import { ActivitySheet, MeetingItem, MeetingProgram } from '../models/program';
import { campPermitPdf } from '../lib/campPermitPdf';
import { campPlanPdf, type PlanDay, type PlanPdfData } from '../lib/campPlanPdf';
import { assertCan, authorize } from '../middlewares/auth';

export const campsRouter = Router();

const adultAttrs = ['id', 'firstName', 'lastName', 'totem'];
const unitAttrs = ['id', 'code', 'name', 'branch'];

async function loadCamp(id: string) {
  const camp = await Camp.findByPk(id, { include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }] });
  if (!camp) throw notFound('Campamento inexistente');
  return camp;
}
const campUnitIds = (c: Camp) => (c.campUnits ?? []).map((u) => u.unitId);

/** ¿Lo puede ver? Por la unidad organizadora o por alguna unidad participante. */
function canViewCamp(req: Request, camp: Camp) {
  return can(req.auth, 'camps', 'view', camp.ownerUnitId) || campUnitIds(camp).some((u) => can(req.auth, 'camps', 'view', u));
}
function assertCampPerm(req: Request, camp: Camp, action: 'edit' | 'delete' | 'approve') {
  if (!can(req.auth, 'camps', action, camp.ownerUnitId)) throw forbidden();
}
const campOwner = async (req: Request) => (await Camp.findByPk(req.params.id, { attributes: ['ownerUnitId'] }))?.ownerUnitId;

// ===================================================================
// Feed para calendario y progresión (datos no sensibles)
// ===================================================================
campsRouter.get(
  '/feed',
  ah(async (req, res) => {
    const from = String(req.query.from || `${new Date().getFullYear()}-01-01`);
    const to = String(req.query.to || `${new Date().getFullYear()}-12-31`);
    const camps = await Camp.findAll({
      where: { startDate: { [Op.lte]: to }, endDate: { [Op.gte]: from } },
      include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }, { model: CampSite, as: 'site', attributes: ['id', 'name'] }],
      order: [['startDate', 'ASC']],
    });
    const events = await GroupEvent.findAll({ where: { date: { [Op.between]: [from, to] } }, attributes: ['id', 'name', 'type', 'date', 'place', 'status'], order: [['date', 'ASC']] });
    res.json({
      camps: camps.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        startDate: c.startDate,
        endDate: c.endDate,
        nights: campNights(c.startDate, c.endDate),
        status: c.status,
        place: c.site?.name ?? c.place,
        ownerUnitId: c.ownerUnitId,
        unitIds: [...new Set([...(c.ownerUnitId ? [c.ownerUnitId] : []), ...campUnitIds(c)])],
      })),
      events,
    });
  }),
);

// ===================================================================
// Día modelo de los campamentos (lo define Jefatura; cada unidad lo trae a su campamento)
// ===================================================================
const MODEL_DAY_KEY = 'camp_model_day';
async function modelDay() {
  const row = await AppSetting.findByPk(MODEL_DAY_KEY, { include: [{ model: User, as: 'updatedBy', attributes: ['id', 'name'] }] });
  const items = (row?.value as { items?: unknown[] } | undefined)?.items;
  return {
    items: items?.length ? items : DEFAULT_CAMP_MODEL_DAY,
    custom: !!items?.length,
    updatedAt: row ? (row as unknown as { updatedAt: Date }).updatedAt : null,
    updatedBy: (row as unknown as { updatedBy?: { name: string } | null } | null)?.updatedBy?.name ?? null,
  };
}
campsRouter.get(
  '/model-day',
  authorize('camps', 'view'),
  ah(async (req, res) => {
    res.json({ ...(await modelDay()), canEdit: canGroupWide(req.auth, 'camps', 'approve') });
  }),
);
campsRouter.put(
  '/model-day',
  ah(async (req, res) => {
    if (!canGroupWide(req.auth, 'camps', 'approve')) throw forbidden('El día modelo lo define Jefatura de Grupo');
    const data = parse(campModelDaySchema, req.body);
    const items = [...data.items].sort((a, b) => campDayMinute(a.time) - campDayMinute(b.time));
    await AppSetting.upsert({ key: MODEL_DAY_KEY, value: { items }, updatedByUserId: req.user!.id } as never);
    await writeAudit({ action: 'update', entity: 'AppSetting', entityId: null, summary: `Día modelo de los campamentos: ${items.length} momentos` });
    res.json({ ...(await modelDay()), canEdit: true });
  }),
);

// ===================================================================
// Autos de apoyo del Grupo (los carga Jefatura; los marcados salen propuestos en cada permiso de acampe nuevo)
// ===================================================================
campsRouter.get(
  '/support-vehicle',
  authorize('camps', 'view'),
  ah(async (req, res) => {
    res.json({ ...(await supportVehicles()), canEdit: canGroupWide(req.auth, 'camps', 'approve') });
  }),
);
campsRouter.put(
  '/support-vehicle',
  ah(async (req, res) => {
    if (!canGroupWide(req.auth, 'camps', 'approve')) throw forbidden('Los autos de apoyo los carga Jefatura de Grupo');
    const { cars } = parse(campSupportCarsSchema, req.body);
    const list = cars.filter(hasVehicleData);
    await AppSetting.upsert({ key: SUPPORT_VEHICLE_KEY, value: { cars: list }, updatedByUserId: req.user!.id } as never);
    const what = list.map((c) => [c.vehicleBrand, c.vehicleModel, c.vehiclePlate].filter(Boolean).join(' ') || c.vehicle || 'sin datos').join('; ') || 'ninguno';
    await writeAudit({ action: 'update', entity: 'AppSetting', entityId: null, summary: `Autos de apoyo del Grupo: ${what}` });
    res.json({ ...(await supportVehicles()), canEdit: true });
  }),
);

/**
 * El campamento del Grupo del que cuelga el de una unidad: tiene que existir, ser del Grupo (sin unidad) y no ser él
 * mismo. Solo cuelga el campamento de una unidad.
 */
async function checkParent(parentCampId: string | null | undefined, ownerUnitId: string | null | undefined, selfId?: string) {
  if (!parentCampId) return null;
  if (!ownerUnitId) throw badRequest('Revisá los datos', { parentCampId: 'Solo el campamento de una unidad puede ser parte del campamento del Grupo' });
  if (parentCampId === selfId) throw badRequest('Revisá los datos', { parentCampId: 'No puede ser parte de sí mismo' });
  const parent = await Camp.findByPk(parentCampId, { attributes: ['id', 'name', 'ownerUnitId', 'parentCampId'] });
  if (!parent) throw badRequest('Revisá los datos', { parentCampId: 'Ese campamento no existe' });
  if (parent.ownerUnitId || parent.parentCampId) throw badRequest('Revisá los datos', { parentCampId: 'Tiene que ser un campamento del Grupo' });
  return parent;
}
/** La unidad pasa a participar del campamento del Grupo (así su cronograma se ve ahí). */
async function joinParent(parentCampId: string | null | undefined, unitId: string | null | undefined, transaction: SqlTx) {
  if (!parentCampId || !unitId) return;
  if (!(await CampUnit.findOne({ where: { campId: parentCampId, unitId }, transaction }))) await CampUnit.create({ campId: parentCampId, unitId }, { transaction });
}

// ---- El campamento de cada unidad sigue al del Grupo ----
/** Lo que el campamento de una unidad toma del campamento del Grupo del que cuelga. */
const FOLLOW_FIELDS = ['type', 'startDate', 'endDate', 'campSiteId', 'place', 'transportCompany', 'transportContact', 'transportSchedule', 'transportNotes'] as const;
type FollowField = (typeof FOLLOW_FIELDS)[number];
const FOLLOW_LABEL: Record<FollowField | 'name', string> = {
  name: 'nombre',
  type: 'tipo',
  startDate: 'fechas',
  endDate: 'fechas',
  campSiteId: 'lugar',
  place: 'lugar',
  transportCompany: 'transporte',
  transportContact: 'transporte',
  transportSchedule: 'transporte',
  transportNotes: 'transporte',
};
export type CampFollowSnapshot = Pick<Camp, 'name' | FollowField>;
const followSnapshot = (c: Camp): CampFollowSnapshot => ({ name: c.name, ...(Object.fromEntries(FOLLOW_FIELDS.map((f) => [f, c[f]])) as Pick<Camp, FollowField>) });
const sameValue = (a: unknown, b: unknown) => (a ?? '') === (b ?? '');

/**
 * Cuando Jefatura cambia el campamento del Grupo, el de cada unidad que cuelga de él se actualiza solo: nombre,
 * tipo, fechas, lugar y transporte. Solo lo que la unidad no cambió por su cuenta (si ya tenía otro valor, se
 * respeta) y solo en los que todavía no se hicieron (borrador o aprobado). Devuelve qué cambió en cada uno.
 */
async function followParent(parent: Camp, before: CampFollowSnapshot, transaction: SqlTx) {
  const children = await Camp.findAll({ where: { parentCampId: parent.id, status: ['borrador', 'aprobado'] }, transaction });
  const out: { child: Camp; changed: string[] }[] = [];
  for (const ch of children) {
    const patch: Partial<CampFollowSnapshot> = {};
    for (const f of FOLLOW_FIELDS) if (!sameValue(before[f], parent[f]) && sameValue(ch[f], before[f])) (patch as Record<string, unknown>)[f] = parent[f];
    // El nombre: «<el del Grupo> · <la unidad>»
    if (before.name !== parent.name && ch.name.startsWith(`${before.name} · `)) patch.name = `${parent.name}${ch.name.slice(before.name.length)}`.slice(0, 160);
    // Que las fechas sigan siendo un rango válido
    if ((patch.startDate ?? ch.startDate) > (patch.endDate ?? ch.endDate)) {
      patch.startDate = parent.startDate;
      patch.endDate = parent.endDate;
    }
    const keys = Object.keys(patch) as (FollowField | 'name')[];
    if (!keys.length) continue;
    await ch.update(patch, { transaction });
    // El nombre y las fechas también salen en los cargos de los inscriptos
    const enrs = await CampEnrollment.findAll({ where: { campId: ch.id }, transaction });
    for (const e of enrs) await syncEnrollmentCharges(e, ch, transaction);
    const changed = [...new Set(keys.map((k) => FOLLOW_LABEL[k]))];
    await writeAudit({ action: 'update', entity: 'Camp', entityId: ch.id, summary: `${ch.name}: sigue a «${parent.name}» (${changed.join(', ')})` }, transaction);
    out.push({ child: ch, changed });
  }
  return out;
}

/** Avisa en la campanita (sin mail) al equipo de la unidad de cada campamento que cuelga del del Grupo. */
async function tellChildTeams(req: Request, parent: Camp, list: { child: Camp; body: string; link: string }[]) {
  for (const { child, body, link } of list) {
    if (!child.ownerUnitId) continue;
    const { userIds } = await unitTeamRecipients([child.ownerUnitId], req.user!.id);
    await notifyInApp(userIds, { kind: 'campamento', title: `Jefatura cambió «${parent.name}»`, body, link });
  }
}

// ===================================================================
// Lugares de acampe
// ===================================================================
campsRouter.get(
  '/sites',
  authorize('camps', 'view'),
  ah(async (_req, res) => {
    const sites = await CampSite.findAll({ order: [['name', 'ASC']] });
    const stats = await sequelize.query<{ camp_site_id: string; n: number; rating: string | null; last: string | null }>(
      `SELECT camp_site_id, COUNT(*)::int AS n, AVG(site_rating) AS rating, MAX(start_date)::text AS last
       FROM camps WHERE deleted_at IS NULL AND camp_site_id IS NOT NULL GROUP BY camp_site_id`,
      { type: QueryTypes.SELECT },
    );
    res.json(
      sites.map((s) => {
        const st = stats.find((x) => x.camp_site_id === s.id);
        return { ...s.toJSON(), camps: st?.n ?? 0, rating: st?.rating ? Math.round(Number(st.rating) * 10) / 10 : null, lastUsed: st?.last ?? null };
      }),
    );
  }),
);
campsRouter.get(
  '/sites/:sid',
  authorize('camps', 'view'),
  ah(async (req, res) => {
    const site = await CampSite.findByPk(req.params.sid);
    if (!site) throw notFound();
    const camps = await Camp.findAll({
      where: { campSiteId: site.id },
      attributes: ['id', 'name', 'type', 'startDate', 'endDate', 'status', 'siteRating', 'siteReview', 'ownerUnitId'],
      include: [{ model: Unit, as: 'ownerUnit', attributes: unitAttrs }],
      order: [['startDate', 'DESC']],
    });
    res.json({ ...site.toJSON(), history: camps });
  }),
);
campsRouter.post(
  '/sites',
  authorize('camps', 'create'),
  ah(async (req, res) => {
    res.status(201).json(await CampSite.create(parse(campSiteSchema, req.body)));
  }),
);
campsRouter.put(
  '/sites/:sid',
  authorize('camps', 'edit'),
  ah(async (req, res) => {
    const s = await CampSite.findByPk(req.params.sid);
    if (!s) throw notFound();
    await s.update(parse(campSiteSchema, req.body));
    res.json(s);
  }),
);
campsRouter.delete(
  '/sites/:sid',
  authorize('camps', 'delete'),
  ah(async (req, res) => {
    const s = await CampSite.findByPk(req.params.sid);
    if (!s) throw notFound();
    if (await Camp.count({ where: { campSiteId: s.id } })) throw badRequest('Hay campamentos en ese lugar: no se puede eliminar');
    await s.destroy();
    res.json({ ok: true });
  }),
);

// ===================================================================
// Inscripciones (rutas por id de inscripción, antes de "/:id")
// ===================================================================
async function enrollmentWithCamp(req: Request) {
  const enr = await CampEnrollment.findByPk(req.params.eid);
  if (!enr) throw notFound('Inscripción inexistente');
  const camp = await loadCamp(enr.campId);
  assertCampPerm(req, camp, 'edit');
  return { enr, camp };
}
campsRouter.put(
  '/enrollments/:eid',
  ah(async (req, res) => {
    const { enr, camp } = await enrollmentWithCamp(req);
    const data = parse(enrollmentSchema, req.body);
    await sequelize.transaction(async (transaction) => {
      await enr.update(data, { transaction });
      await syncEnrollmentCharges(enr, camp, transaction);
    });
    res.json({ ok: true });
  }),
);
campsRouter.delete(
  '/enrollments/:eid',
  ah(async (req, res) => {
    const { enr, camp } = await enrollmentWithCamp(req);
    await sequelize.transaction(async (transaction) => {
      await unenroll(enr, transaction);
      // Si era el hermano mayor, ahora le toca pagar entero a otro
      const plan = await planOf(camp, transaction);
      if (plan) await resyncScope(plan, transaction, await recomputeSiblings(plan, transaction));
    });
    res.json({ ok: true });
  }),
);

// ---- Presupuesto, menú y compras (por id de ítem) ----
async function itemCamp(req: Request, Model: typeof CampBudgetLine | typeof CampMenuItem | typeof CampShoppingItem) {
  const item = await (Model as typeof CampBudgetLine).findByPk(req.params.iid);
  if (!item) throw notFound();
  const camp = await loadCamp(item.campId);
  assertCampPerm(req, camp, 'edit');
  return item;
}
for (const [path, Model, schema] of [
  ['budget', CampBudgetLine, campBudgetLineSchema],
  ['menu', CampMenuItem, campMenuSchema],
  ['shopping', CampShoppingItem, campShoppingSchema],
] as const) {
  campsRouter.put(
    `/${path}/:iid`,
    ah(async (req, res) => {
      const item = await itemCamp(req, Model);
      await item.update(parse(schema, req.body));
      res.json(item);
    }),
  );
  campsRouter.delete(
    `/${path}/:iid`,
    ah(async (req, res) => {
      const item = await itemCamp(req, Model);
      await item.destroy();
      res.json({ ok: true });
    }),
  );
}

// ===================================================================
// Campamentos
// ===================================================================
campsRouter.get(
  '/',
  authorize('camps', 'view'),
  ah(async (req, res) => {
    const year = Number(req.query.year) || 0;
    const where: Record<string, unknown> = {};
    if (year) where.startDate = { [Op.between]: [`${year}-01-01`, `${year}-12-31`] };
    if (req.query.status) where.status = String(req.query.status);
    const camps = await Camp.findAll({
      where,
      include: [
        { model: CampUnit, as: 'campUnits', include: [{ model: Unit, as: 'unit', attributes: unitAttrs }] },
        { model: Unit, as: 'ownerUnit', attributes: unitAttrs },
        { model: CampSite, as: 'site', attributes: ['id', 'name'] },
        { model: Adult, as: 'responsible', attributes: adultAttrs },
      ],
      order: [['startDate', 'DESC']],
    });
    const visible = camps.filter((c) => canViewCamp(req, c));
    const counts = visible.length
      ? await sequelize.query<{ camp_id: string; members: number; adults: number }>(
          `SELECT camp_id, COUNT(member_id)::int AS members, COUNT(adult_id)::int AS adults FROM camp_enrollments
           WHERE deleted_at IS NULL AND camp_id IN (:ids) GROUP BY camp_id`,
          { type: QueryTypes.SELECT, replacements: { ids: visible.map((c) => c.id) } },
        )
      : [];
    res.json(
      visible.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        startDate: c.startDate,
        endDate: c.endDate,
        nights: campNights(c.startDate, c.endDate),
        status: c.status,
        cost: c.cost,
        ownerUnit: c.ownerUnit,
        parentCampId: c.parentCampId,
        units: (c.campUnits ?? []).map((u) => u.unit).filter(Boolean),
        place: c.site?.name ?? c.place,
        responsible: c.responsible,
        enrolled: { members: counts.find((x) => x.camp_id === c.id)?.members ?? 0, adults: counts.find((x) => x.camp_id === c.id)?.adults ?? 0 },
      })),
    );
  }),
);

/**
 * Aviso a los referentes de Programa de las ramas del campamento. Al crearlo, todas sus ramas (sin unidades, es de
 * Grupo: todas); al editarlo, solo las ramas que se sumaron.
 */
async function notifyCampReferents(req: Request, camp: Camp, unitIds: string[], previousBranches?: string[]) {
  try {
    const units = unitIds.length ? await Unit.findAll({ where: { id: unitIds }, attributes: ['id', 'name', 'branch'] }) : [];
    const branches = [...new Set(units.map((u) => u.branch))];
    const target = previousBranches ? branches.filter((b) => !previousBranches.includes(b)) : branches.length ? branches : 'all';
    if (Array.isArray(target) && !target.length) return;
    const actor = req.user!;
    const typeLabel = CAMP_TYPE_LABELS[camp.type as CampType] ?? 'Campamento';
    const dates = camp.startDate === camp.endDate ? formatDate(camp.startDate) : `del ${formatDate(camp.startDate)} al ${formatDate(camp.endDate)}`;
    const who = units.length ? units.map((u) => u.name).join(', ') : 'todo el Grupo';
    const branchLabels = Array.isArray(target) ? target.map((b) => BRANCH_INFO[b as Branch]?.label ?? b).join(', ') : null;
    await notifyReferents({ id: actor.id, name: actor.name }, target, {
      kind: 'campamento',
      title: previousBranches ? `Se sumó ${branchLabels} a «${camp.name}» (${typeLabel.toLowerCase()})` : `Se cargó «${camp.name}» (${typeLabel.toLowerCase()})`,
      body: `${dates}${camp.place ? ` · ${camp.place}` : ''} · ${who}`,
      link: `/campamentos/${camp.id}`,
      paragraphs: [
        previousBranches
          ? `${actor.name} sumó a ${branchLabels} en «${camp.name}» (${typeLabel.toLowerCase()}).`
          : `${actor.name} cargó «${camp.name}» (${typeLabel.toLowerCase()}).`,
        `Cuándo: ${dates}${camp.place ? ` · Dónde: ${camp.place}` : ''}`,
        `Participan: ${who}.`,
      ],
      button: 'Ver el campamento',
    });
  } catch (e) {
    console.error('[avisos] campamento:', (e as Error).message);
  }
}

async function setUnits(campId: string, unitIds: string[], transaction: SqlTx) {
  const current = await CampUnit.findAll({ where: { campId }, transaction });
  for (const cu of current) if (!unitIds.includes(cu.unitId)) await cu.destroy({ transaction });
  for (const u of unitIds) if (!current.some((c) => c.unitId === u)) await CampUnit.create({ campId, unitId: u }, { transaction });
}

campsRouter.post(
  '/',
  ah(async (req, res) => {
    const data = parse(campSchema, req.body);
    assertCan(req, 'camps', 'create', data.ownerUnitId);
    await checkParent(data.parentCampId, data.ownerUnitId);
    // Lo paga el fondo de la unidad: a los chicos no se les cobra
    if (data.paidByFund) {
      if (!data.ownerUnitId) throw badRequest('Revisá los datos', { paidByFund: 'Solo un campamento de una unidad lo paga su fondo' });
      data.cost = 0;
    }
    const unitIds = [...new Set([...(data.ownerUnitId ? [data.ownerUnitId] : []), ...data.unitIds])];
    const camp = await sequelize.transaction(async (transaction) => {
      const { unitIds: _u, ...fields } = data;
      const c = await Camp.create({ ...fields, status: 'borrador' }, { transaction });
      await setUnits(c.id, unitIds, transaction);
      await joinParent(data.parentCampId, data.ownerUnitId, transaction);
      return c;
    });
    void notifyCampReferents(req, camp, unitIds);
    res.status(201).json(camp);
  }),
);

// ---- Lo que aprendimos (feedback del campamento) ----
const feedbackJson = (req: Request, camp: Camp, f: CampFeedback) => ({
  id: f.id,
  kind: f.kind,
  text: f.text,
  createdAt: f.createdAt,
  author: f.author ? { id: f.author.id, name: f.author.name } : null,
  canDelete: f.userId === req.user!.id || can(req.auth, 'camps', 'edit', camp.ownerUnitId),
});

/**
 * Lo que aprendimos en el campamento y, para tenerlo a mano, lo de los campamentos anteriores de la misma unidad (o
 * del Grupo) y de los que se hicieron en el mismo lugar: hasta los últimos 4 que tengan algo escrito.
 */
campsRouter.get(
  '/:id/feedback',
  ah(async (req, res) => {
    const camp = await loadCamp(parse(z.string().uuid(), req.params.id));
    if (!canViewCamp(req, camp)) throw forbidden();
    const author = { model: User, as: 'author', attributes: ['id', 'name'] };
    const items = await CampFeedback.findAll({ where: { campId: camp.id }, include: [author], order: [['createdAt', 'ASC']] });
    const same = [
      camp.ownerUnitId ? { ownerUnitId: camp.ownerUnitId } : { ownerUnitId: null, parentCampId: null },
      ...(camp.campSiteId ? [{ campSiteId: camp.campSiteId }] : []),
    ];
    const before = await Camp.findAll({
      where: { id: { [Op.ne]: camp.id }, startDate: { [Op.lt]: camp.startDate }, [Op.or]: same },
      include: [
        { model: CampUnit, as: 'campUnits', attributes: ['unitId'] },
        { model: CampFeedback, as: 'feedback', required: true, attributes: ['id'] },
      ],
      attributes: ['id', 'name', 'startDate', 'endDate', 'ownerUnitId', 'place'],
      order: [['startDate', 'DESC']],
    });
    const visible = before.filter((c) => canViewCamp(req, c)).slice(0, 4);
    const prevItems = visible.length
      ? await CampFeedback.findAll({ where: { campId: visible.map((c) => c.id) }, include: [author], order: [['createdAt', 'ASC']] })
      : [];
    res.json({
      items: items.map((f) => feedbackJson(req, camp, f)),
      canAdd: true,
      previous: visible.map((c) => ({
        camp: { id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate, place: c.place, sameSite: !!camp.campSiteId && c.campSiteId === camp.campSiteId },
        items: prevItems.filter((f) => f.campId === c.id).map((f) => ({ id: f.id, kind: f.kind, text: f.text, createdAt: f.createdAt, author: f.author ? { id: f.author.id, name: f.author.name } : null })),
      })),
    });
  }),
);
/** Cualquiera que ve el campamento puede dejar lo que aprendió. */
campsRouter.post(
  '/:id/feedback',
  ah(async (req, res) => {
    const camp = await loadCamp(parse(z.string().uuid(), req.params.id));
    if (!canViewCamp(req, camp)) throw forbidden();
    const d = parse(campFeedbackSchema, req.body);
    const f = await CampFeedback.create({ campId: camp.id, userId: req.user!.id, kind: d.kind, text: d.text });
    await writeAudit({ action: 'create', entity: 'Camp', entityId: camp.id, summary: `${camp.name}: aprendizaje (${d.kind === 'bien' ? 'salió bien' : 'para mejorar'})` });
    await f.reload({ include: [{ model: User, as: 'author', attributes: ['id', 'name'] }] });
    res.status(201).json(feedbackJson(req, camp, f));
  }),
);
/** Lo borra quien lo escribió o quien puede editar el campamento. */
campsRouter.delete(
  '/:id/feedback/:fid',
  ah(async (req, res) => {
    const camp = await loadCamp(parse(z.string().uuid(), req.params.id));
    const f = await CampFeedback.findOne({ where: { id: parse(z.string().uuid(), req.params.fid), campId: camp.id } });
    if (!f) throw notFound();
    if (f.userId !== req.user!.id && !can(req.auth, 'camps', 'edit', camp.ownerUnitId)) throw forbidden('Lo puede borrar quien lo escribió');
    await f.destroy();
    await writeAudit({ action: 'delete', entity: 'Camp', entityId: camp.id, summary: `${camp.name}: se borró un aprendizaje` });
    res.json({ ok: true });
  }),
);

/**
 * Para ver los cambios en vivo: una marca de cuándo cambió el campamento y, si cuelga del del Grupo, cuándo cambió ese
 * (datos o grilla común). La pantalla del campamento la consulta cada pocos segundos y se actualiza si cambia.
 */
campsRouter.get(
  '/:id/live',
  ah(async (req, res) => {
    const camp = await loadCamp(parse(z.string().uuid(), req.params.id));
    if (!canViewCamp(req, camp)) throw forbidden();
    let parent: string | null = null;
    let parentName: string | null = null;
    if (camp.parentCampId) {
      const [p, grid] = await Promise.all([
        Camp.findByPk(camp.parentCampId, { attributes: ['id', 'name', 'updatedAt'] }),
        CampDay.findOne({ where: { campId: camp.parentCampId }, attributes: [[fn('COUNT', col('id')), 'n'], [fn('MAX', col('updated_at')), 'at']], raw: true }) as unknown as Promise<{ n: string; at: Date | null } | null>,
      ]);
      if (p) {
        parent = `${(p.get('updatedAt') as Date).toISOString()}|${grid?.n ?? 0}|${grid?.at ? new Date(grid.at).toISOString() : ''}`;
        parentName = p.name;
      }
    }
    res.json({ self: (camp.get('updatedAt') as Date).toISOString(), parent, parentName });
  }),
);

campsRouter.get(
  '/:id',
  ah(async (req, res) => {
    const camp = await Camp.findByPk(req.params.id, {
      include: [
        { model: CampUnit, as: 'campUnits', include: [{ model: Unit, as: 'unit', attributes: unitAttrs }] },
        { model: Unit, as: 'ownerUnit', attributes: unitAttrs },
        { model: CampSite, as: 'site' },
        { model: Adult, as: 'responsible', attributes: adultAttrs },
        { model: User, as: 'approvedBy', attributes: ['id', 'name'] },
        { model: Camp, as: 'parentCamp', attributes: ['id', 'name', 'startDate', 'endDate'] },
      ],
    });
    if (!camp) throw notFound();
    if (!canViewCamp(req, camp)) throw forbidden();
    const [enrollments, budgetLines, menu, shopping] = await Promise.all([
      CampEnrollment.findAll({
        where: { campId: camp.id },
        include: [
          {
            model: Member,
            as: 'member',
            attributes: ['id', 'firstName', 'lastName', 'dni', 'unitId', 'birthDate'],
            include: [
              { model: Unit, as: 'unit', attributes: unitAttrs },
              { model: SmallGroup, as: 'smallGroup', attributes: ['id', 'name'] },
            ],
          },
          { model: Adult, as: 'adult', attributes: [...adultAttrs, 'dni'] },
          { model: Charge, as: 'charge', attributes: ['id', 'amount', 'paidAmount', 'status'] },
          { model: Charge, as: 'installmentCharges', attributes: ['id', 'amount', 'paidAmount', 'status', 'installment', 'dueDate'], required: false },
        ],
      }),
      CampBudgetLine.findAll({ where: { campId: camp.id }, order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']] }),
      CampMenuItem.findAll({ where: { campId: camp.id }, order: [['day', 'ASC'], ['createdAt', 'ASC']] }),
      CampShoppingItem.findAll({ where: { campId: camp.id }, order: [['bought', 'ASC'], ['item', 'ASC']] }),
    ]);

    // Ficha médica: vigente a la fecha de inicio del campamento (solo si está presentada y cuándo vence)
    const fichaType = await DocumentType.findOne({ where: { code: 'ficha_medica' } });
    const memberIds = enrollments.map((e) => e.memberId).filter(Boolean) as string[];
    const fichas = fichaType && memberIds.length ? await MemberDocument.findAll({ where: { memberId: memberIds, documentTypeId: fichaType.id } }) : [];
    // Autorización firmada en la app (la más reciente que no esté anulada), sin los trazos
    const signed = memberIds.length
      ? await SignedAuthorization.findAll({
          where: { campId: camp.id, kind: 'campamento', memberId: memberIds, status: { [Op.ne]: 'anulada' } },
          attributes: ['id', 'memberId', 'status', 'signedAt', 'content', 'aval'],
          order: [['signedAt', 'DESC']],
        })
      : [];
    const legajo = enrollments
      .map((e) => {
        const ficha = e.memberId ? documentStatus(fichas.find((f) => f.memberId === e.memberId), fichaType?.hasExpiry ?? true, camp.startDate) : null;
        const fichaOk = ficha === 'ok' || ficha === 'expiring';
        const complete = e.memberId ? e.authorizationPresented && e.dniPresented && fichaOk : e.dniPresented;
        return {
          id: e.id,
          kind: e.memberId ? 'protagonista' : 'adulto',
          member: e.member,
          adult: e.adult,
          cost: e.cost,
          discountPct: e.discountPct,
          siblingDiscount: e.siblingDiscount,
          net: enrollmentNet(e),
          // Con cuotas: la suma de sus cuotas (y cada una); sin cuotas: su único cargo
          charge: e.installmentCharges?.length
            ? (({ installments, ...sum }) => ({ id: null, ...sum, installments }))(chargesSummary(e.installmentCharges) ?? { amount: 0, paid: 0, status: 'anulado' as const, installments: [] })
            : e.charge
              ? { id: e.charge.id, amount: e.charge.amount, paid: e.charge.paidAmount, status: e.charge.status, installments: [] }
              : null,
          authorizationPresented: e.authorizationPresented,
          authorizationDate: e.authorizationDate,
          signedAuthorization: (() => {
            const a = e.memberId ? signed.find((x) => x.memberId === e.memberId) : null;
            return a ? { id: a.id, status: a.status, signedAt: a.signedAt, signerName: a.content.signer.name, hasAval: !!a.aval } : null;
          })(),
          dniPresented: e.dniPresented,
          fichaMedica: ficha,
          complete,
          notes: e.notes,
        };
      })
      .sort((a, b) => {
        const na = a.member ? `${a.member.lastName} ${a.member.firstName}` : `~${a.adult?.lastName} ${a.adult?.firstName}`;
        const nb = b.member ? `${b.member.lastName} ${b.member.firstName}` : `~${b.adult?.lastName} ${b.adult?.firstName}`;
        return na.localeCompare(nb);
      });

    // Real: movimientos con campId (incluye los pagos de inscripción)
    const realRows = await sequelize.query<{ kind: string; rubro: string | null; total: string }>(
      `SELECT kind, camp_rubro AS rubro, SUM(amount) AS total FROM transactions WHERE deleted_at IS NULL AND camp_id = :id GROUP BY 1, 2`,
      { type: QueryTypes.SELECT, replacements: { id: camp.id } },
    );
    // Ingresos: sin rubro (pagos de inscripción y otros ingresos; sus anulaciones son egresos sin rubro).
    // Gastos: siempre con rubro (sus anulaciones son ingresos con el mismo rubro).
    const sumOf = (kind: string, rubro: string | null) =>
      realRows.filter((r) => r.kind === kind && r.rubro === rubro).reduce((s, r) => s + Number(r.total), 0);
    const realIncome = round2(sumOf('ingreso', null) - sumOf('egreso', null));
    const expenseBy = (rubro: string) => round2(sumOf('egreso', rubro) - sumOf('ingreso', rubro));
    const byRubro = CAMP_RUBROS.map((r) => ({
      rubro: r,
      planned: round2(budgetLines.filter((l) => l.rubro === r).reduce((s, l) => s + l.planned, 0)),
      actual: expenseBy(r),
    }));
    const realExpense = round2(byRubro.reduce((s, r) => s + r.actual, 0));
    const expected = round2(legajo.filter((l) => l.kind === 'protagonista').reduce((s, l) => s + l.net, 0));
    const collected = round2(legajo.reduce((s, l) => s + (l.charge?.paid ?? 0), 0));
    // Los movimientos del campamento los ven todos los que ven la plata de su unidad (o la del Grupo), aunque se hayan
    // pagado con una cuenta del Grupo. Editar o borrar sigue siendo de quien maneja la cuenta.
    const campMoneyUnits = [...new Set([...(camp.ownerUnitId ? [camp.ownerUnitId] : []), ...campUnitIds(camp)])];
    const seesAllCampMoney = canGroupWide(req.auth, 'accounting', 'view') || campMoneyUnits.some((x) => can(req.auth, 'accounting', 'view', x));
    const visible = seesAllCampMoney ? null : await accountIdsFor(req.auth, 'view');
    const movements = can(req.auth, 'accounting', 'view')
      ? await withClosedMonth(
          await Movement.findAll({
            where: { campId: camp.id, ...(visible ? { accountId: visible } : {}) },
            include: [
              { model: Account, as: 'account', attributes: ['id', 'name', 'unitId'] },
              { model: Category, as: 'category', attributes: ['id', 'name'] },
              { model: Adult, as: 'paidBy', attributes: ['id', 'firstName', 'lastName'] },
            ],
            order: [['date', 'ASC'], ['createdAt', 'ASC']],
          }),
        )
      : [];
    // Gastos (sin anulados): lo gastado en cada línea del presupuesto y lo que pusieron los educadores de su bolsillo
    const expenses = await Movement.findAll({
      where: { campId: camp.id, kind: 'egreso', voided: false, reversesId: null },
      attributes: ['id', 'amount', 'campBudgetLineId', 'quantity', 'budgetNote', 'description', 'paidByAdultId', 'reimbursement', 'reimbursedAt', 'campRubro', 'accountId'],
      include: [
        { model: Adult, as: 'paidBy', attributes: ['id', 'firstName', 'lastName'] },
        { model: Account, as: 'account', attributes: ['id', 'unitId'], paranoid: false },
      ],
    });
    const budgetView = budgetLines.map((l) => {
      const mine = expenses.filter((m) => m.campBudgetLineId === l.id);
      const bought = mine.some((m) => m.quantity !== null) ? round2(mine.reduce((sum, m) => sum + (m.quantity ?? 0), 0)) : null;
      return {
        ...l.toJSON(),
        spent: mine.length ? round2(mine.reduce((sum, m) => sum + m.amount, 0)) : null,
        bought,
        expenses: mine.length,
        reasons: mine.filter((m) => m.budgetNote).map((m) => m.budgetNote as string),
      };
    });
    const unlinked = expenses.filter((m) => !m.campBudgetLineId);
    const reimbursements = [...new Set(expenses.filter((m) => m.paidByAdultId).map((m) => m.paidByAdultId as string))].map((adultId) => {
      const mine = expenses.filter((m) => m.paidByAdultId === adultId);
      const sum = (r: string) => round2(mine.filter((m) => m.reimbursement === r).reduce((t, m) => t + m.amount, 0));
      const pend = mine.filter((m) => m.reimbursement === 'pendiente');
      return {
        adult: mine[0].paidBy ? { id: mine[0].paidBy.id, firstName: mine[0].paidBy.firstName, lastName: mine[0].paidBy.lastName } : { id: adultId, firstName: '—', lastName: '' },
        pending: sum('pendiente'),
        returned: sum('devuelto'),
        donated: sum('donado'),
        count: mine.length,
        canSettle: (pend.length ? pend : mine.filter((m) => m.reimbursement === 'devuelto')).every((m) => can(req.auth, 'accounting', 'edit', m.account?.unitId ?? null)),
      };
    });
    // Quién puede haber pagado un gasto de su bolsillo: los adultos inscriptos y los educadores de las unidades
    const assigned = campMoneyUnits.length
      ? await AdultAssignment.findAll({
          where: { unitId: campMoneyUnits, year: Number(camp.startDate.slice(0, 4)) },
          include: [{ model: Adult, as: 'adult', attributes: ['id', 'firstName', 'lastName', 'status'] }],
        })
      : [];
    const payerMap = new Map<string, { id: string; firstName: string; lastName: string }>();
    for (const e of enrollments) if (e.adult) payerMap.set(e.adult.id, { id: e.adult.id, firstName: e.adult.firstName, lastName: e.adult.lastName });
    for (const a of assigned) if (a.adult && a.adult.status === 'alta') payerMap.set(a.adult.id, { id: a.adult.id, firstName: a.adult.firstName, lastName: a.adult.lastName });
    const payers = [...payerMap.values()].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    const u = camp.ownerUnitId;
    const program = await campProgram(req.auth, camp);
    // Campamento del Grupo: los campamentos de las unidades que cuelgan de él, y para qué unidades puede armar uno
    const children = u
      ? []
      : await Camp.findAll({
          where: { parentCampId: camp.id },
          attributes: ['id', 'name', 'status', 'startDate', 'endDate', 'ownerUnitId'],
          include: [{ model: Unit, as: 'ownerUnit', attributes: unitAttrs }],
          order: [['name', 'ASC']],
        });
    const childCounts = children.length
      ? await sequelize.query<{ camp_id: string; members: number; adults: number }>(
          `SELECT camp_id, COUNT(member_id)::int AS members, COUNT(adult_id)::int AS adults FROM camp_enrollments
           WHERE deleted_at IS NULL AND camp_id IN (:ids) GROUP BY camp_id`,
          { type: QueryTypes.SELECT, replacements: { ids: children.map((c) => c.id) } },
        )
      : [];
    const creatable = unitsWith(req.auth, 'camps', 'create');
    const unitCampOptions = u
      ? []
      : (await Unit.findAll({ where: { active: true, ...(creatable === 'all' ? {} : { id: creatable }) }, attributes: ['id', 'name', 'code', 'branch'], order: [['name', 'ASC']] }))
          .filter((x) => !children.some((c) => c.ownerUnitId === x.id))
          .map((x) => ({ id: x.id, name: x.name, code: x.code, branch: x.branch }));
    // Jefe/a de Campo: necesita la Insignia de Madera en Programa
    const chiefCourses = camp.responsibleAdultId
      ? await AdultCourse.findAll({ where: { adultId: camp.responsibleAdultId }, include: [{ model: Course, as: 'course', attributes: ['name'] }] })
      : [];
    // Precio y cuotas: los del campamento del Grupo (si este cuelga de él) o los propios
    const plan = await planOf(camp);
    res.json({
      ...camp.toJSON(),
      feePlan: plan
        ? { campId: plan.id, name: plan.name, here: plan.id === camp.id, cost: plan.cost, adultCost: plan.adultCost, siblingDiscount: plan.siblingDiscount, installments: plan.installments }
        : null,
      canEditFeePlan: !camp.parentCampId && camp.status !== 'rendido' && canGroupWide(req.auth, 'fees', 'edit'),
      responsibleWoodBadge: camp.responsibleAdultId ? hasProgramWoodBadge(chiefCourses.map((c) => ({ name: c.course?.name ?? '' }))) : null,
      program,
      nights: campNights(camp.startDate, camp.endDate),
      units: (camp.campUnits ?? []).map((cu) => (cu as unknown as { unit: Unit }).unit).filter(Boolean),
      legajo,
      budgetLines: budgetView,
      unlinkedExpense: { total: round2(unlinked.reduce((sum, m) => sum + m.amount, 0)), count: unlinked.length },
      reimbursements,
      payers,
      byRubro,
      menu,
      shopping,
      movements,
      totals: {
        planned: round2(byRubro.reduce((s, r) => s + r.planned, 0)),
        realExpense,
        realIncome,
        expectedIncome: expected,
        collected,
        resultado: round2(realIncome - realExpense),
        participants: legajo.length,
        incomplete: legajo.filter((l) => !l.complete).length,
      },
      canEdit: can(req.auth, 'camps', 'edit', u),
      canDelete: can(req.auth, 'camps', 'delete', u),
      canApprove: can(req.auth, 'camps', 'approve', u),
      canRecord: can(req.auth, 'accounting', 'create'),
      /** La grilla común se edita en el campamento que la tiene (el del Grupo), no en el de cada unidad. */
      canEditGrid: !camp.parentCampId && can(req.auth, 'camps', 'edit', u),
      /** Si lo paga el fondo: cómo viene la caja de la unidad (solo para quien la puede ver). */
      fund: camp.paidByFund && u && can(req.auth, 'accounting', 'view', u) ? await unitForecast(u, Number(camp.startDate.slice(0, 4))) : null,
      childCamps: children.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        ownerUnit: c.ownerUnit,
        enrolled: { members: childCounts.find((x) => x.camp_id === c.id)?.members ?? 0, adults: childCounts.find((x) => x.camp_id === c.id)?.adults ?? 0 },
      })),
      unitCampOptions,
    });
  }),
);

// ---- Grilla común del campamento (la que baja Jefatura) ----
campsRouter.put(
  '/:id/grid',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    if (camp.parentCampId) throw badRequest('La grilla común se arma en el campamento del Grupo');
    const { days } = parse(campGridSchema, req.body);
    for (const d of days) if (d.date < camp.startDate || d.date > camp.endDate) throw badRequest(`El ${formatDate(d.date)} no es un día del campamento`);
    if (new Set(days.map((d) => d.date)).size !== days.length) throw badRequest('Hay un día repetido');
    await sequelize.transaction(async (transaction) => {
      await CampDay.destroy({ where: { campId: camp.id }, transaction });
      for (const d of days) {
        // Un día sin nada no se guarda
        if (!d.items.length && !d.serviceUnitIds.length && !d.serviceText && !d.theme && !d.notes) continue;
        const items = [...d.items].sort((a, b) => campDayMinute(a.time) - campDayMinute(b.time));
        await CampDay.create({ campId: camp.id, date: d.date, serviceUnitIds: d.serviceUnitIds, serviceText: d.serviceText, theme: d.theme, items, notes: d.notes }, { transaction });
      }
      await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `Grilla común de ${camp.name}: ${days.length} días` }, transaction);
    });
    // A cada unidad le aparece sola (se lee del campamento del Grupo): se le avisa
    const children = await Camp.findAll({ where: { parentCampId: camp.id, status: ['borrador', 'aprobado'] } });
    void tellChildTeams(
      req,
      camp,
      children.map((child) => ({
        child,
        link: `/campamentos/${child.id}?tab=programa`,
        body: 'Cambió la grilla común (el servicio de cada día y los momentos de todos): ya la ves en el cronograma de tu campamento.',
      })),
    );
    res.json(await gridOf(camp));
  }),
);

/** Desde el campamento del Grupo: arma el campamento de una unidad que cuelga de él (con sus fechas y su lugar). */
campsRouter.post(
  '/:id/unit-camp',
  ah(async (req, res) => {
    const parent = await loadCamp(req.params.id);
    if (parent.ownerUnitId || parent.parentCampId) throw badRequest('Solo se arma desde un campamento del Grupo');
    const unitId = String(req.body?.unitId ?? '');
    const unit = unitId ? await Unit.findByPk(unitId) : null;
    if (!unit) throw badRequest('Elegí la unidad');
    assertCan(req, 'camps', 'create', unit.id);
    const existing = await Camp.findOne({ where: { parentCampId: parent.id, ownerUnitId: unit.id }, attributes: ['id'] });
    if (existing) throw badRequest(`${unit.name} ya tiene su campamento dentro de este`);
    const child = await sequelize.transaction(async (transaction) => {
      const c = await Camp.create(
        {
          name: `${parent.name} · ${unit.name}`,
          type: parent.type,
          ownerUnitId: unit.id,
          parentCampId: parent.id,
          startDate: parent.startDate,
          endDate: parent.endDate,
          campSiteId: parent.campSiteId,
          place: parent.place,
          cost: 0,
          transportCompany: parent.transportCompany,
          transportContact: parent.transportContact,
          transportSchedule: parent.transportSchedule,
          transportNotes: parent.transportNotes,
          status: 'borrador',
        },
        { transaction },
      );
      await setUnits(c.id, [unit.id], transaction);
      await joinParent(parent.id, unit.id, transaction);
      await writeAudit({ action: 'create', entity: 'Camp', entityId: c.id, summary: `${c.name}: campamento de ${unit.name} dentro de «${parent.name}»` }, transaction);
      return c;
    });
    void notifyCampReferents(req, child, [unit.id]);
    res.status(201).json({ id: child.id });
  }),
);

// ---- Precio y cuotas del campamento (Administración) ----
campsRouter.put(
  '/:id/fee-plan',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    if (!canViewCamp(req, camp)) throw forbidden();
    if (!canGroupWide(req.auth, 'fees', 'edit')) throw forbidden('El precio y las cuotas del campamento los pone Administración (Tesorería o Secretaría)');
    if (camp.parentCampId) throw badRequest('El precio y las cuotas se ponen en el campamento del Grupo');
    if (camp.status === 'rendido') throw badRequest('El campamento ya está rendido');
    const data = parse(campFeePlanSchema, req.body);
    const installments = [...data.installments].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map((i) => ({ dueDate: i.dueDate, amount: round2(i.amount) }));
    const old = { cost: camp.cost, adultCost: camp.adultCost };
    await sequelize.transaction(async (transaction) => {
      await camp.update({ cost: data.cost, adultCost: data.adultCost, siblingDiscount: data.siblingDiscount, installments }, { transaction });
      const scope = await scopeOf(camp, transaction);
      // Los campamentos de las unidades muestran el mismo precio
      for (const ch of scope.slice(1)) if (!ch.paidByFund && Math.abs(ch.cost - data.cost) > 0.001) await ch.update({ cost: data.cost }, { transaction });
      // Los inscriptos que tenían el precio anterior pasan al nuevo (los que tenían otro precio a mano, lo conservan)
      const enrs = await CampEnrollment.findAll({ where: { campId: scope.map((c) => c.id) }, transaction });
      for (const e of enrs) {
        const prev = e.memberId ? old.cost : old.adultCost;
        const next = e.memberId ? data.cost : data.adultCost;
        if (Math.abs(e.cost - prev) < 0.001 && Math.abs(prev - next) > 0.001) await e.update({ cost: next }, { transaction });
      }
      await recomputeSiblings(camp, transaction);
      await resyncScope(camp, transaction);
      await writeAudit(
        {
          action: 'update',
          entity: 'Camp',
          entityId: camp.id,
          summary: `${camp.name}: precio $ ${data.cost} (adultos $ ${data.adultCost}, hermanos $ ${data.siblingDiscount} menos) en ${installments.length || 1} ${installments.length > 1 ? 'cuotas' : 'pago'}`,
        },
        transaction,
      );
    });
    res.json({ ok: true });
  }),
);

campsRouter.put(
  '/:id',
  authorize('camps', 'edit', campOwner),
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    const data = parse(campSchema, req.body);
    if (data.ownerUnitId !== camp.ownerUnitId) assertCan(req, 'camps', 'edit', data.ownerUnitId);
    if (camp.status === 'rendido') throw badRequest('El campamento ya está rendido');
    await checkParent(data.parentCampId, data.ownerUnitId, camp.id);
    if (data.paidByFund) {
      if (!data.ownerUnitId) throw badRequest('Revisá los datos', { paidByFund: 'Solo un campamento de una unidad lo paga su fondo' });
      data.cost = 0;
    }
    // Con cuotas, el precio lo pone Administración en «Cuotas del campamento» (acá no se cambia)
    const plan = await planOf(camp);
    if (plan) data.cost = camp.cost;
    const oldCost = camp.cost;
    const oldUnitIds = [...new Set([...(camp.ownerUnitId ? [camp.ownerUnitId] : []), ...campUnitIds(camp)])];
    const newUnitIds = [...new Set([...(data.ownerUnitId ? [data.ownerUnitId] : []), ...data.unitIds])];
    const before = followSnapshot(camp);
    let followed: Awaited<ReturnType<typeof followParent>> = [];
    await sequelize.transaction(async (transaction) => {
      const { unitIds, ...fields } = data;
      await camp.update(fields, { transaction });
      await setUnits(camp.id, [...new Set([...(data.ownerUnitId ? [data.ownerUnitId] : []), ...unitIds])], transaction);
      await joinParent(data.parentCampId, data.ownerUnitId, transaction);
      // Si cambió el costo, se actualiza a los inscriptos que tenían el costo anterior (y sus cargos)
      if (Math.abs(oldCost - data.cost) > 0.001) {
        const enrs = await CampEnrollment.findAll({ where: { campId: camp.id, memberId: { [Op.ne]: null } }, transaction });
        for (const e of enrs) {
          if (Math.abs(e.cost - oldCost) > 0.001) continue;
          await e.update({ cost: data.cost }, { transaction });
          await syncEnrollmentCharges(e, camp, transaction);
        }
      } else {
        // Nombre o fecha: se refleja en los cargos
        const enrs = await CampEnrollment.findAll({ where: { campId: camp.id }, transaction });
        for (const e of enrs) await syncEnrollmentCharges(e, camp, transaction);
      }
      // Campamento del Grupo: los de las unidades que cuelgan de él se actualizan solos
      if (!camp.ownerUnitId && !camp.parentCampId) followed = await followParent(camp, before, transaction);
    });
    if (followed.length)
      void tellChildTeams(
        req,
        camp,
        followed.map(({ child, changed }) => ({
          child,
          link: `/campamentos/${child.id}`,
          body: `Tu campamento se actualizó solo: ${changed.join(', ')}.${changed.includes('fechas') ? ' Revisá el cronograma de la unidad: los días cambiaron.' : ''}`,
        })),
      );
    // Si se sumó una unidad de otra rama, se avisa a los referentes de esa rama (sin unidades era de Grupo: ya sabían)
    if (newUnitIds.some((u) => !oldUnitIds.includes(u))) {
      const oldBranches = oldUnitIds.length ? (await Unit.findAll({ where: { id: oldUnitIds }, attributes: ['branch'] })).map((u) => u.branch) : [...BRANCHES];
      void notifyCampReferents(req, camp, newUnitIds, oldBranches);
    }
    res.json(camp);
  }),
);

campsRouter.delete(
  '/:id',
  authorize('camps', 'delete', campOwner),
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    if (camp.status !== 'borrador') throw badRequest('Solo se puede eliminar un campamento en borrador');
    if (await Movement.count({ where: { campId: camp.id } })) throw badRequest('Tiene movimientos en contabilidad: no se puede eliminar');
    const paid = await Charge.count({ where: { campId: camp.id, paidAmount: { [Op.gt]: 0 } } });
    if (paid) throw badRequest('Hay inscriptos con pagos: no se puede eliminar');
    await sequelize.transaction(async (transaction) => {
      await Charge.update({ status: 'anulado' }, { where: { campId: camp.id }, transaction });
      await CampEnrollment.destroy({ where: { campId: camp.id }, transaction });
      await camp.destroy({ transaction });
    });
    res.json({ ok: true });
  }),
);

// ---- Estados ----
campsRouter.post(
  '/:id/approve',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'approve');
    if (camp.status === 'borrador') await camp.update({ status: 'aprobado', approvedAt: new Date(), approvedByUserId: currentContext().userId });
    else if (camp.status === 'aprobado') await camp.update({ status: 'borrador', approvedAt: null, approvedByUserId: null });
    else throw badRequest('El campamento ya se realizó');
    res.json({ status: camp.status });
  }),
);
campsRouter.post(
  '/:id/done',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    if (camp.status === 'aprobado') await camp.update({ status: 'realizado' });
    else if (camp.status === 'realizado') await camp.update({ status: 'aprobado' });
    else throw badRequest(camp.status === 'borrador' ? 'Primero tiene que estar aprobado' : 'Ya está rendido');
    res.json({ status: camp.status });
  }),
);
campsRouter.post(
  '/:id/render',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    const data = parse(campRenderSchema, req.body);
    if (camp.status === 'rendido') {
      // Reabrir (solo quien aprueba)
      assertCampPerm(req, camp, 'approve');
      await camp.update({ status: 'realizado', renderedAt: null });
    } else {
      if (camp.status !== 'realizado') throw badRequest('Primero marcá el campamento como realizado');
      await camp.update({ ...data, status: 'rendido', renderedAt: new Date() });
    }
    res.json({ status: camp.status });
  }),
);

// ===================================================================
// Permiso de Acampe (planilla de Scouts de Argentina) y plan del campamento, en PDF
// ===================================================================
const pdfName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w\s.-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
function sendPdf(res: Response, pdf: Buffer, name: string) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${pdfName(name)}.pdf"`);
  res.send(pdf);
}
async function permitFor(req: Request) {
  const camp = await loadCamp(req.params.id);
  if (!canViewCamp(req, camp)) throw forbidden();
  const p = await buildPermit(camp.id);
  if (!p) throw notFound();
  return p;
}
async function permitJson(req: Request, p: Awaited<ReturnType<typeof permitFor>>) {
  const canEdit = can(req.auth, 'camps', 'edit', p.camp.ownerUnitId);
  const isChief = !!p.auto.chief && req.user!.adultId === p.auto.chief.id;
  const s = p.signature;
  return {
    saved: p.saved,
    values: p.values,
    copiedFrom: p.copiedFrom,
    auto: p.auto,
    canEdit,
    signature: s ? { name: s.name, signedAt: s.signedAt, onDeviceOf: s.onDeviceOf, reused: s.reused, valid: s.valid, data: s.signature } : null,
    sign: {
      /** Quien tiene la sesión es el Jefe/a de Campo. */
      isChief,
      canSign: !!p.auto.chief && (isChief || canEdit),
      /** Su última firma ya registrada en la app, para aplicarla sin volver a dibujarla (solo se le muestra a su dueño). */
      saved: isChief ? await savedSignatureOf(p.auto.chief!.id) : null,
    },
  };
}
campsRouter.get(
  '/:id/permit',
  ah(async (req, res) => {
    res.json(await permitJson(req, await permitFor(req)));
  }),
);
campsRouter.put(
  '/:id/permit',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    const data = parse(campPermitSchema, req.body);
    await camp.update({ permit: permitToStore(camp, data) });
    res.json(await permitJson(req, await permitFor(req)));
  }),
);
campsRouter.get(
  '/:id/permit/pdf',
  ah(async (req, res) => {
    const p = await permitFor(req);
    const name = `Permiso de acampe - ${p.camp.name}`;
    sendPdf(res, await campPermitPdf(permitPdfData(p), name), name);
  }),
);

// ---- Firma en pantalla del Jefe/a de Campo ----
/**
 * Firma el permiso el Jefe/a de Campo: con su propio usuario (dibujando o aplicando su última firma ya registrada
 * en la app) o, si está presente, con el dedo en el dispositivo de quien puede editar el campamento.
 */
campsRouter.post(
  '/:id/permit/sign',
  ah(async (req, res) => {
    const p = await permitFor(req);
    const data = parse(campPermitSignSchema, req.body);
    const chief = p.auto.chief;
    if (!chief) throw badRequest('Primero elegí al Jefe/a de Campo (en «Editar»)');
    if (!p.saved) throw badRequest('Guardá primero los datos del permiso');
    const mine = req.user!.adultId === chief.id;
    if (!mine && !can(req.auth, 'camps', 'edit', p.camp.ownerUnitId)) throw forbidden('El permiso lo firma el Jefe/a de Campo');
    let signature = data.signature ?? null;
    if (data.useSaved) {
      // La firma guardada solo la aplica su dueño, desde su propio usuario
      if (!mine) throw forbidden('Solo el Jefe/a de Campo, con su propio usuario, puede usar su firma guardada');
      signature = (await savedSignatureOf(chief.id))?.signature ?? null;
      if (!signature) throw badRequest('Todavía no tenés una firma registrada en la app: firmá con el dedo');
    }
    if (!signature) throw badRequest('Falta la firma');
    const stored: PermitSignature = {
      adultId: chief.id,
      userId: mine ? req.user!.id : null,
      name: chief.name,
      dni: chief.dni ? chief.dni.replace(/\D/g, '') : null,
      signature,
      signedAt: new Date().toISOString(),
      onDeviceOf: mine ? null : req.user!.name,
      reused: data.useSaved,
      hash: p.hash,
    };
    // Sin los ganchos de auditoría (guardarían el trazo entero): queda un renglón con quién y cómo
    await Camp.update({ permitSignature: stored as never }, { where: { id: p.camp.id }, hooks: false });
    await writeAudit({
      action: 'update',
      entity: 'Camp',
      entityId: p.camp.id,
      summary: `Permiso de acampe de ${p.camp.name} firmado por ${chief.name}${stored.onDeviceOf ? ` (en el dispositivo de ${stored.onDeviceOf})` : stored.reused ? ' (con su firma guardada)' : ''}`,
    });
    res.json(await permitJson(req, await permitFor(req)));
  }),
);
campsRouter.delete(
  '/:id/permit/sign',
  ah(async (req, res) => {
    const p = await permitFor(req);
    if (!p.signature) throw badRequest('El permiso no está firmado');
    if (req.user!.adultId !== p.signature.adultId && !can(req.auth, 'camps', 'edit', p.camp.ownerUnitId)) throw forbidden();
    await Camp.update({ permitSignature: null }, { where: { id: p.camp.id }, hooks: false });
    await writeAudit({ action: 'update', entity: 'Camp', entityId: p.camp.id, summary: `Se quitó la firma del permiso de acampe de ${p.camp.name}` });
    res.json(await permitJson(req, await permitFor(req)));
  }),
);

// ---- Duplicar un campamento ----
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/**
 * Crea un campamento nuevo (en borrador) con los datos de otro: unidades, lugar, Jefe/a de Campo, costo, propuesta,
 * transporte y materiales; y, si se pide, el Permiso de Acampe, el presupuesto, el menú y las compras, y el
 * cronograma corrido a las fechas nuevas. No copia inscriptos, pagos, movimientos ni firmas.
 */
campsRouter.post(
  '/:id/clone',
  ah(async (req, res) => {
    const src = await loadCamp(req.params.id);
    if (!canViewCamp(req, src)) throw forbidden();
    const d = parse(campCloneSchema, req.body);
    assertCan(req, 'camps', 'create', src.ownerUnitId);
    const unitIds = [...new Set([...(src.ownerUnitId ? [src.ownerUnitId] : []), ...campUnitIds(src)])];
    const shift = Math.round((new Date(`${d.startDate}T12:00:00Z`).getTime() - new Date(`${src.startDate}T12:00:00Z`).getTime()) / 86_400_000);
    const copied = { permit: false, budget: 0, menu: 0, shopping: 0, days: 0, daysSkipped: 0, gridDays: 0 };
    await checkParent(d.parentCampId, src.ownerUnitId);

    // El permiso: todo lo cargado, menos las fechas (son las nuevas) y cuándo se le avisó al Director/a de Zona
    let permit: Record<string, unknown> | null = null;
    if (d.permit && src.permit) {
      const { basis: _b, departureDate: _d, arrivalDate: _a, zoneDirectorContact: _z, ...rest } = src.permit as Record<string, unknown>;
      permit = { ...rest, basis: { chiefAdultId: src.responsibleAdultId ?? null, startDate: d.startDate, endDate: d.endDate, campSiteId: src.campSiteId ?? null } };
      copied.permit = true;
    }

    const created = await sequelize.transaction(async (transaction) => {
      const c = await Camp.create(
        {
          name: d.name,
          type: src.type,
          ownerUnitId: src.ownerUnitId,
          startDate: d.startDate,
          endDate: d.endDate,
          campSiteId: src.campSiteId,
          place: src.place,
          responsibleAdultId: src.responsibleAdultId,
          cost: src.cost,
          description: src.description,
          transportCompany: src.transportCompany,
          transportContact: src.transportContact,
          transportSchedule: src.transportSchedule,
          transportNotes: src.transportNotes,
          materials: src.materials,
          status: 'borrador',
          paidByFund: src.paidByFund,
          permit,
        },
        { transaction },
      );
      await setUnits(c.id, unitIds, transaction);
      if (d.parentCampId) {
        await c.update({ parentCampId: d.parentCampId }, { transaction });
        await joinParent(d.parentCampId, src.ownerUnitId, transaction);
      }
      // La grilla común (servicios, valor del día y momentos de todos), corrida a las fechas nuevas
      if (d.grid && !src.parentCampId) {
        for (const g of await CampDay.findAll({ where: { campId: src.id }, transaction })) {
          const date = addDays(g.date, shift);
          if (date > d.endDate) continue;
          await CampDay.create({ campId: c.id, date, serviceUnitIds: g.serviceUnitIds, serviceText: g.serviceText, theme: g.theme, items: g.items, notes: g.notes }, { transaction });
          copied.gridDays++;
        }
      }
      if (d.budget) {
        for (const l of await CampBudgetLine.findAll({ where: { campId: src.id }, order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']], transaction })) {
          await CampBudgetLine.create(
            { campId: c.id, rubro: l.rubro, concept: l.concept, planned: l.planned, section: l.section, unitPrice: l.unitPrice, quantity: l.quantity, perPerson: l.perPerson, notes: l.notes, sortOrder: l.sortOrder },
            { transaction },
          );
          copied.budget++;
        }
      }
      if (d.logistics) {
        for (const m of await CampMenuItem.findAll({ where: { campId: src.id }, order: [['createdAt', 'ASC']], transaction })) {
          // El día se corre con el campamento; si cae fuera de las fechas nuevas queda sin día
          const day = m.day ? addDays(m.day, shift) : null;
          await CampMenuItem.create({ campId: c.id, day: day && day <= d.endDate ? day : null, meal: m.meal, dish: m.dish, notes: m.notes }, { transaction });
          copied.menu++;
        }
        for (const s of await CampShoppingItem.findAll({ where: { campId: src.id }, order: [['createdAt', 'ASC']], transaction })) {
          await CampShoppingItem.create({ campId: c.id, item: s.item, quantity: s.quantity, bought: false, notes: s.notes }, { transaction });
          copied.shopping++;
        }
      }
      if (d.schedule) {
        // Cada día del cronograma pasa al mismo día del campamento nuevo, si ahí todavía no hay programa.
        // Las fichas no se enlazan (son las del campamento anterior): queda el nombre de la actividad.
        const editable = unitIds.filter((u) => can(req.auth, 'activities', 'edit', u));
        const programs = editable.length
          ? await MeetingProgram.findAll({
              where: { unitId: editable, date: { [Op.between]: [src.startDate, src.endDate] } },
              include: [{ model: MeetingItem, as: 'items', include: [{ model: ActivitySheet, as: 'sheet', attributes: ['id', 'name'] }] }],
              order: [[{ model: MeetingItem, as: 'items' }, 'sortOrder', 'ASC']],
              transaction,
            })
          : [];
        for (const p of programs) {
          const date = addDays(p.date, shift);
          if (date > d.endDate || !(p.items ?? []).length) continue;
          if (await MeetingProgram.findOne({ where: { unitId: p.unitId, date }, transaction })) {
            copied.daysSkipped++;
            continue;
          }
          const np = await MeetingProgram.create({ unitId: p.unitId, date, notes: p.notes }, { transaction });
          for (const i of p.items ?? []) {
            await MeetingItem.create(
              {
                meetingProgramId: np.id,
                sortOrder: i.sortOrder,
                time: i.time,
                activitySheetId: null,
                title: i.title || i.sheet?.name || 'Actividad',
                responsibleAdultId: i.responsibleAdultId,
                responsibleText: i.responsibleText ?? null,
                durationMin: i.durationMin,
                notes: i.notes,
                materials: i.materials ?? null,
                color: i.color ?? null,
              },
              { transaction },
            );
          }
          copied.days++;
        }
      }
      await writeAudit({ action: 'create', entity: 'Camp', entityId: c.id, summary: `${d.name}: duplicado de «${src.name}»` }, transaction);
      return c;
    });
    void notifyCampReferents(req, created, unitIds);
    res.status(201).json({ id: created.id, copied });
  }),
);

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const ymd = (iso: string) => iso.slice(0, 10).split('-').map(Number) as [number, number, number];
/** «8 y 9 de agosto de 2026», «del 3 al 11 de enero de 2026», «del 30 de enero al 2 de febrero de 2026». */
function longDates(start: string, end: string) {
  const [y1, m1, d1] = ymd(start);
  const [y2, m2, d2] = ymd(end);
  if (start === end) return `${d1} de ${MONTHS[m1 - 1]} de ${y1}`;
  if (y1 !== y2) return `del ${d1} de ${MONTHS[m1 - 1]} de ${y1} al ${d2} de ${MONTHS[m2 - 1]} de ${y2}`;
  if (m1 !== m2) return `del ${d1} de ${MONTHS[m1 - 1]} al ${d2} de ${MONTHS[m2 - 1]} de ${y1}`;
  return campNights(start, end) === 1 ? `${d1} y ${d2} de ${MONTHS[m1 - 1]} de ${y1}` : `del ${d1} al ${d2} de ${MONTHS[m1 - 1]} de ${y1}`;
}
/** Texto libre de varios renglones → lista (sin las viñetas que se hayan escrito a mano). */
const asList = (s: string | null) =>
  (s ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-–—•●·*▪◦]+|\d+[.)])\s*/, '').trim())
    // Un renglón que es solo el título («Objetivos:») no es un ítem
    .filter((l) => l && !/^(objetivos|materiales)\s*:?$/i.test(l));

campsRouter.get(
  '/:id/plan/pdf',
  ah(async (req, res) => {
    const camp = await Camp.findByPk(req.params.id, {
      include: [
        { model: CampUnit, as: 'campUnits', include: [{ model: Unit, as: 'unit', attributes: unitAttrs }] },
        { model: Unit, as: 'ownerUnit', attributes: unitAttrs },
        { model: CampSite, as: 'site' },
        { model: Adult, as: 'responsible', attributes: adultAttrs },
      ],
    });
    if (!camp) throw notFound();
    if (!canViewCamp(req, camp)) throw forbidden();
    const program = await campProgram(req.auth, camp);
    const units = [...program.units.map((u) => u.unit)].sort((a, b) => Number(b.id === camp.ownerUnitId) - Number(a.id === camp.ownerUnitId));
    const multi = units.length > 1;

    // Programa: un cuadro por día (y por unidad, si participa más de una)
    const days: PlanDay[] = [];
    const grid = program.grid.days;
    const dates = [...new Set([...program.days.map((d) => d.date), ...grid.map((g) => g.date)])].sort();
    for (const date of dates) {
      const gday = grid.find((g) => g.date === date) ?? null;
      for (const u of units.length ? units : [null]) {
        const day = u ? program.days.find((d) => d.date === date && d.unitId === u.id) : undefined;
        if (!day?.items.length && !gday?.items.length) continue;
        const [y, m, d] = ymd(date);
        const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
        days.push({
          heading: `Programa ${weekday.toLowerCase()} ${d}/${m}${multi && u ? ` · ${u.name}` : ''}`,
          bar: `${d}/${m}/${y} ${weekday}${gday?.serviceLabel ? ` · Servicio: ${gday.serviceLabel}` : ''}`,
          notes: [gday?.theme, gday?.notes, day?.notes].filter(Boolean).join('\n') || null,
          items: [
            // Lo del Grupo que la unidad no tiene ya cargado a la misma hora
            ...(gday?.items ?? [])
              .filter((g) => !(day?.items ?? []).some((i) => sameMoment({ time: i.time, title: i.title ?? i.sheet?.name ?? null }, g)))
              .map((g) => ({ time: g.time.replace(/^0(\d:)/, '$1'), what: g.title, who: 'Todos', materials: '', notes: '', sort: campDayMinute(g.time) })),
            ...(day?.items ?? []).map((i) => {
            const who = i.responsible ? `${i.responsible.firstName} ${i.responsible.lastName}` : (i.responsibleText ?? '');
            // Momentos viejos: el responsable y los materiales venían escritos en las notas
            const old = splitMeetingNotes(i.notes, { who: !!who, materials: !!i.materials });
            return {
              time: (i.time ?? '').replace(/^0(\d:)/, '$1'),
              what: i.sheet ? i.sheet.name : (i.title ?? ''),
              who: who || old.who,
              materials: i.materials || old.materials,
              notes: [i.sheet && i.title && i.title !== i.sheet.name ? i.title : '', old.notes].filter(Boolean).join(' · '),
              sort: i.time ? campDayMinute(i.time) : 9999,
            };
          }),
          ]
            .sort((p, q) => p.sort - q.sort)
            .map(({ sort: _s, ...rest }) => rest),
        });
      }
    }

    // Nómina: adultos y protagonistas inscriptos
    let roster: PlanPdfData['roster'] = null;
    if (req.query.nomina !== '0') {
      const enrollments = await CampEnrollment.findAll({
        where: { campId: camp.id },
        include: [
          {
            model: Member,
            as: 'member',
            attributes: ['id', 'firstName', 'lastName', 'dni'],
            include: [
              { model: Unit, as: 'unit', attributes: unitAttrs },
              { model: SmallGroup, as: 'smallGroup', attributes: ['id', 'name'] },
            ],
          },
          { model: Adult, as: 'adult', attributes: [...adultAttrs, 'dni'] },
        ],
      });
      const members = enrollments.map((e) => e.member).filter((m): m is Member => !!m);
      const adults = enrollments.map((e) => e.adult).filter((a): a is Adult => !!a);
      const branches = new Set(members.map((m) => m.unit?.branch).filter(Boolean));
      const manyUnits = new Set(members.map((m) => m.unit?.id).filter(Boolean)).size > 1;
      const groupOf = (m: Member) => [manyUnits ? m.unit?.code : null, m.smallGroup?.name].filter(Boolean).join(' · ');
      roster = {
        groupLabel: BRANCH_INFO[(branches.size === 1 ? [...branches][0] : branches.size ? '' : camp.ownerUnit?.branch) as Branch]?.smallGroup.one ?? 'Pequeño grupo',
        adults: adults
          .sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`))
          .map((a) => ({ dni: a.dni ?? '', lastName: a.lastName, firstName: a.firstName, group: a.id === camp.responsibleAdultId ? 'Jefe/a de Campo' : 'Adulto' })),
        members: members
          .map((m) => ({ dni: m.dni ?? '', lastName: m.lastName, firstName: m.firstName, group: groupOf(m) }))
          .sort((a, b) => (a.group || '~').localeCompare(b.group || '~') || `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)),
      };
    }

    const place = camp.site ? [`${camp.site.name}${camp.site.location ? ` (${camp.site.location})` : ''}`, camp.place].filter(Boolean).join(' · ') : (camp.place ?? '');
    const facts: [string, string][] = [];
    if (multi) facts.push(['Participan', units.map((u) => u.name).join(', ')]);
    if (place) facts.push(['Lugar', place]);
    if (camp.cost > 0) facts.push(['Costo', formatMoney(camp.cost).replace(/,00$/, '')]);
    if (camp.responsible) facts.push(['Jefe/a de Campo', `${camp.responsible.firstName} ${camp.responsible.lastName}`]);
    const transport = [camp.transportCompany, camp.transportSchedule].filter(Boolean).join(' · ');
    if (transport) facts.push(['Transporte', transport]);
    const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const pdf = await campPlanPdf({
      title: camp.name,
      dates: longDates(camp.startDate, camp.endDate),
      headerLines: [camp.ownerUnit?.name ?? 'Grupo Scout', `G.S. ${GROUP_INFO.name}`],
      objectives: asList(camp.description),
      facts,
      days,
      materials: asList(camp.materials),
      roster,
      color: camp.ownerUnit ? (BRANCH_INFO[camp.ownerUnit.branch as Branch]?.color ?? '#7A1F2B') : '#7A1F2B',
      generated: `Generado con ALCONBAR Gestión el ${formatDate(today)}`,
    });
    sendPdf(res, pdf, `${camp.name} - Plan`);
  }),
);

// ---- Inscripción ----
campsRouter.post(
  '/:id/enrollments',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    const data = parse(enrollSchema, req.body);
    const unitIds = [...new Set([...(camp.ownerUnitId ? [camp.ownerUnitId] : []), ...campUnitIds(camp)])];
    let memberIds = data.memberIds;
    if (data.allFromUnits) {
      if (!unitIds.length) throw badRequest('El campamento no tiene unidades participantes');
      memberIds = (await Member.findAll({ where: { unitId: unitIds, status: 'activo' }, attributes: ['id'] })).map((m) => m.id);
    }
    const members = memberIds.length ? await Member.findAll({ where: { id: memberIds }, attributes: ['id', 'unitId', 'status'] }) : [];
    const adults = data.adultIds.length ? await Adult.findAll({ where: { id: data.adultIds }, attributes: ['id'] }) : [];
    const existing = await CampEnrollment.findAll({ where: { campId: camp.id }, attributes: ['memberId', 'adultId'] });
    const plan = await planOf(camp);
    let added = 0;
    await sequelize.transaction(async (transaction) => {
      const created = new Set<string>();
      for (const m of members) {
        if (existing.some((e) => e.memberId === m.id)) continue;
        const enr = await CampEnrollment.create({ campId: camp.id, memberId: m.id, cost: plan ? plan.cost : camp.cost, discountPct: 0 }, { transaction });
        if (plan) created.add(enr.id);
        else await syncEnrollmentCharges(enr, camp, transaction, null);
        added++;
      }
      for (const a of adults) {
        if (existing.some((e) => e.adultId === a.id)) continue;
        // Con cuotas, los adultos pagan el precio de adultos; sin cuotas, como siempre, no se les cobra
        const enr = await CampEnrollment.create({ campId: camp.id, adultId: a.id, cost: plan ? plan.adultCost : 0, discountPct: 0 }, { transaction });
        if (plan) created.add(enr.id);
        added++;
      }
      // Hermanos: el mayor paga entero; los nuevos y los que cambiaron de lugar se recalculan
      if (plan) await resyncScope(plan, transaction, new Set([...created, ...(await recomputeSiblings(plan, transaction))]));
      if (added) await writeAudit({ action: 'create', entity: 'CampEnrollment', entityId: camp.id, summary: `${added} inscriptos en ${camp.name}` }, transaction);
    });
    res.status(201).json({ added, skipped: members.length + adults.length - added });
  }),
);

// ---- Presupuesto, menú y compras ----
for (const [path, Model, schema] of [
  ['budget', CampBudgetLine, campBudgetLineSchema],
  ['menu', CampMenuItem, campMenuSchema],
  ['shopping', CampShoppingItem, campShoppingSchema],
] as const) {
  campsRouter.post(
    `/:id/${path}`,
    ah(async (req, res) => {
      const camp = await loadCamp(req.params.id);
      assertCampPerm(req, camp, 'edit');
      // Una línea nueva del presupuesto va al final
      const last = path === 'budget' ? { sortOrder: (((await CampBudgetLine.max('sortOrder', { where: { campId: camp.id } })) as number | null) ?? 0) + 1 } : {};
      const item = await (Model as typeof CampBudgetLine).create({ ...(parse(schema, req.body) as object), ...last, campId: camp.id });
      res.status(201).json(item);
    }),
  );
}

/** Varias líneas del presupuesto de una vez (pegadas desde una planilla): se agregan al final, en ese orden. */
campsRouter.post(
  '/:id/budget-bulk',
  ah(async (req, res) => {
    const camp = await loadCamp(req.params.id);
    assertCampPerm(req, camp, 'edit');
    if (camp.status === 'rendido') throw badRequest('El campamento ya está rendido');
    const { lines } = parse(campBudgetBulkSchema, req.body);
    await sequelize.transaction(async (transaction) => {
      let n = ((await CampBudgetLine.max('sortOrder', { where: { campId: camp.id }, transaction })) as number | null) ?? 0;
      for (const l of lines) await CampBudgetLine.create({ ...l, sortOrder: ++n, campId: camp.id }, { transaction, hooks: false });
      await writeAudit({ action: 'create', entity: 'CampBudgetLine', entityId: camp.id, summary: `${lines.length} líneas de presupuesto en ${camp.name}` }, transaction);
    });
    res.status(201).json({ added: lines.length });
  }),
);

/** Unidades del usuario en las que puede crear campamentos (para el formulario). */
campsRouter.get(
  '/meta/units',
  authorize('camps', 'view'),
  ah(async (req, res) => {
    const allowed = unitsWith(req.auth, 'camps', 'create');
    res.json({ groupWide: allowed === 'all', unitIds: allowed === 'all' ? [] : allowed });
  }),
);
