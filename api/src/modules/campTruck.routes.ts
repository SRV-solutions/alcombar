/**
 * El camión del campamento: la lista de lo que lleva (mesas, tablones, caballetes…) y los controles al cargar en el
 * Grupo, al descargar en el campamento, al cargar para volver y al descargar en el Grupo.
 * - Lo ve quien ve el campamento y quien está a cargo del camión.
 * - Arman la lista y hacen los controles: los adultos que Jefatura pone a cargo del camión, Jefatura, Intendencia
 *   (inventario del Grupo) y quien edita ese campamento.
 * - A quién se pone a cargo lo decide Jefatura. No se avisa a nadie por mail.
 */
import { Router, type Request } from 'express';
import { QueryTypes } from 'sequelize';
import {
  can,
  canGroupWide,
  foldMomentTitle,
  TRUCK_STAGE_KEYS,
  TRUCK_STAGES,
  truckCloseSchema,
  truckCopySchema,
  truckCountSchema,
  truckExpected,
  truckLineSchema,
  truckLinesBulkSchema,
  truckLineState,
  truckTeamSchema,
} from '../shared';
import { sequelize } from '../db';
import { Adult, Unit, User } from '../models';
import { Item } from '../models/operations';
import { Camp, CampTruckCheck, CampTruckCount, CampTruckLine, CampUnit } from '../models/treasury';
import { writeAudit } from '../lib/audit';
import { ah, badRequest, forbidden, notFound, parse } from '../lib/errors';

export const campTruckRouter = Router();

async function loadCamp(id: string) {
  const camp = await Camp.findByPk(id, { include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }] });
  if (!camp) throw notFound('Campamento inexistente');
  return camp;
}
function access(req: Request, camp: Camp) {
  const units = [camp.ownerUnitId, ...(camp.campUnits ?? []).map((u) => u.unitId)];
  const view = units.some((u) => can(req.auth, 'camps', 'view', u));
  const jefatura = canGroupWide(req.auth, 'camps', 'approve');
  const intendencia = canGroupWide(req.auth, 'inventory', 'edit');
  const adultId = req.user?.adultId ?? null;
  const assigned = !!adultId && (camp.truckAdultIds ?? []).includes(adultId);
  const editsCamp = can(req.auth, 'camps', 'edit', camp.ownerUnitId);
  return { canView: view || assigned || jefatura || intendencia, canSeeCamp: view, canAssign: jefatura, canWork: jefatura || intendencia || assigned || editsCamp, assigned };
}
async function campFor(req: Request, need: 'view' | 'work' | 'assign') {
  const camp = await loadCamp(req.params.id);
  const a = access(req, camp);
  if (need === 'view' && !a.canView) throw forbidden();
  if (need === 'work' && !a.canWork) throw forbidden('El camión lo controlan los adultos que Jefatura puso a cargo');
  if (need === 'assign' && !a.canAssign) throw forbidden('A cargo del camión pone Jefatura de Grupo');
  return { camp, a };
}
const stageOf = (req: Request) => {
  const s = String(req.params.stage);
  if (!(TRUCK_STAGE_KEYS as readonly string[]).includes(s)) throw notFound('Ese control no existe');
  return s;
};

// ---------------- Campamentos con camión (para Inventario → Camión) ----------------
campTruckRouter.get(
  '/truck/list',
  ah(async (req, res) => {
    // Los que tienen lista o donde la persona está a cargo; desde dos meses atrás
    const since = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10);
    const rows = await sequelize.query<{ id: string; n: number }>(
      `SELECT c.id, (SELECT COUNT(*)::int FROM camp_truck_lines l WHERE l.camp_id = c.id) AS n
       FROM camps c WHERE c.deleted_at IS NULL AND c.end_date >= :since
         AND (EXISTS (SELECT 1 FROM camp_truck_lines l WHERE l.camp_id = c.id) OR c.truck_adult_ids @> to_jsonb(CAST(:adult AS text)))`,
      { type: QueryTypes.SELECT, replacements: { since, adult: req.user?.adultId ?? '-' } },
    );
    const camps = rows.length ? await Camp.findAll({ where: { id: rows.map((r) => r.id) }, include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }], order: [['startDate', 'ASC']] }) : [];
    const checks = camps.length ? await CampTruckCheck.findAll({ where: { campId: camps.map((c) => c.id) }, attributes: ['campId', 'stage', 'closedAt'] }) : [];
    res.json(
      camps
        .map((c) => ({ c, a: access(req, c) }))
        .filter((x) => x.a.canView)
        .map(({ c, a }) => ({
          id: c.id,
          name: c.name,
          startDate: c.startDate,
          endDate: c.endDate,
          lines: rows.find((r) => r.id === c.id)?.n ?? 0,
          assigned: a.assigned,
          canWork: a.canWork,
          closed: checks.filter((k) => k.campId === c.id && k.closedAt).map((k) => k.stage),
        })),
    );
  }),
);

/** Campamentos de donde copiar la lista (los que ya tienen una), del más nuevo al más viejo. */
campTruckRouter.get(
  '/truck/sources',
  ah(async (req, res) => {
    const rows = await sequelize.query<{ camp_id: string; n: number }>('SELECT camp_id, COUNT(*)::int AS n FROM camp_truck_lines GROUP BY camp_id', { type: QueryTypes.SELECT });
    const camps = rows.length
      ? await Camp.findAll({ where: { id: rows.map((r) => r.camp_id) }, include: [{ model: CampUnit, as: 'campUnits', attributes: ['unitId'] }], order: [['startDate', 'DESC']] })
      : [];
    res.json(camps.filter((c) => access(req, c).canView).map((c) => ({ id: c.id, name: c.name, startDate: c.startDate, lines: rows.find((r) => r.camp_id === c.id)?.n ?? 0 })));
  }),
);

// ---------------- El camión de un campamento ----------------
campTruckRouter.get(
  '/:id/truck',
  ah(async (req, res) => {
    const { camp, a } = await campFor(req, 'view');
    const [lines, checks] = await Promise.all([
      CampTruckLine.findAll({ where: { campId: camp.id }, order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']] }),
      CampTruckCheck.findAll({
        where: { campId: camp.id },
        include: [
          { model: CampTruckCount, as: 'counts', include: [{ model: User, as: 'checkedBy', attributes: ['id', 'name'] }] },
          { model: User, as: 'closedBy', attributes: ['id', 'name'] },
        ],
      }),
    ]);
    const unitIds = [...new Set(lines.map((l) => l.ownerUnitId).filter((x): x is string => !!x))];
    const [units, team] = await Promise.all([
      unitIds.length ? Unit.findAll({ where: { id: unitIds }, attributes: ['id', 'code', 'name'], paranoid: false }) : [],
      (camp.truckAdultIds ?? []).length ? Adult.findAll({ where: { id: camp.truckAdultIds }, attributes: ['id', 'firstName', 'lastName', 'totem'] }) : [],
    ]);
    res.json({
      camp: { id: camp.id, name: camp.name, startDate: camp.startDate, endDate: camp.endDate, ownerUnitId: camp.ownerUnitId },
      lines: lines.map((l) => {
        const u = units.find((x) => x.id === l.ownerUnitId);
        return { id: l.id, itemId: l.itemId, name: l.name, quantity: l.quantity, ownerUnitId: l.ownerUnitId, owner: u ? { code: u.code, name: u.name } : null, notes: l.notes };
      }),
      checks: TRUCK_STAGES.map((s) => {
        const k = checks.find((x) => x.stage === s.key);
        return {
          stage: s.key,
          startedAt: k?.startedAt ?? null,
          closedAt: k?.closedAt ?? null,
          closedBy: k?.closedBy?.name ?? null,
          notes: k?.notes ?? null,
          counts: (k?.counts ?? []).map((n) => ({ lineId: n.lineId, count: n.count, broken: n.broken, notes: n.notes, checkedBy: n.checkedBy?.name ?? null, checkedAt: n.checkedAt })),
        };
      }),
      team: team.map((t) => ({ id: t.id, firstName: t.firstName, lastName: t.lastName, totem: t.totem })),
      canAssign: a.canAssign,
      canWork: a.canWork,
      assigned: a.assigned,
      canSeeCamp: a.canSeeCamp,
    });
  }),
);

campTruckRouter.put(
  '/:id/truck/team',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'assign');
    const ids = [...new Set(parse(truckTeamSchema, req.body).adultIds)];
    const adults = ids.length ? await Adult.findAll({ where: { id: ids }, attributes: ['id', 'firstName', 'lastName'] }) : [];
    if (adults.length !== ids.length) throw badRequest('Hay un adulto que no existe');
    await camp.update({ truckAdultIds: ids });
    await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `A cargo del camión de «${camp.name}»: ${adults.map((x) => `${x.firstName} ${x.lastName}`).join(', ') || 'nadie'}` });
    res.json({ ok: true });
  }),
);

async function checkRefs(lines: { itemId: string | null; ownerUnitId: string | null }[]) {
  const items = [...new Set(lines.map((l) => l.itemId).filter((x): x is string => !!x))];
  if (items.length && (await Item.count({ where: { id: items } })) !== items.length) throw badRequest('Hay una cosa del inventario que no existe');
  const units = [...new Set(lines.map((l) => l.ownerUnitId).filter((x): x is string => !!x))];
  if (units.length && (await Unit.count({ where: { id: units } })) !== units.length) throw badRequest('Hay una unidad que no existe');
}
const nextOrder = async (campId: string) => ((await CampTruckLine.max('sortOrder', { where: { campId } })) as number | null ?? -1) + 1;

campTruckRouter.post(
  '/:id/truck/lines',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const { lines } = parse(truckLinesBulkSchema, req.body);
    await checkRefs(lines);
    let order = await nextOrder(camp.id);
    await sequelize.transaction(async (transaction) => {
      for (const l of lines) await CampTruckLine.create({ campId: camp.id, ...l, sortOrder: order++ }, { transaction });
    });
    await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `Camión de «${camp.name}»: se agregaron ${lines.length} cosas a la lista` });
    res.status(201).json({ ok: true, added: lines.length });
  }),
);

async function lineOf(campId: string, lineId: string) {
  const line = await CampTruckLine.findOne({ where: { id: lineId, campId } });
  if (!line) throw notFound('Esa cosa no está en la lista');
  return line;
}
campTruckRouter.put(
  '/:id/truck/lines/:lineId',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const line = await lineOf(camp.id, req.params.lineId);
    const d = parse(truckLineSchema, req.body);
    await checkRefs([d]);
    await line.update(d);
    res.json({ ok: true });
  }),
);
campTruckRouter.delete(
  '/:id/truck/lines/:lineId',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const line = await lineOf(camp.id, req.params.lineId);
    await line.destroy();
    await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `Camión de «${camp.name}»: se quitó «${line.name}» de la lista` });
    res.json({ ok: true });
  }),
);

/** Copia la lista de otro campamento (sin lo contado). Lo que ya está con el mismo nombre no se repite. */
campTruckRouter.post(
  '/:id/truck/copy',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const { fromCampId } = parse(truckCopySchema, req.body);
    if (fromCampId === camp.id) throw badRequest('Elegí otro campamento');
    const from = await loadCamp(fromCampId);
    if (!access(req, from).canView) throw forbidden();
    const [src, mine] = await Promise.all([
      CampTruckLine.findAll({ where: { campId: from.id }, order: [['sortOrder', 'ASC'], ['createdAt', 'ASC']] }),
      CampTruckLine.findAll({ where: { campId: camp.id }, attributes: ['name'] }),
    ]);
    const have = new Set(mine.map((l) => foldMomentTitle(l.name)));
    const fresh = src.filter((l) => !have.has(foldMomentTitle(l.name)));
    let order = await nextOrder(camp.id);
    await sequelize.transaction(async (transaction) => {
      for (const l of fresh)
        await CampTruckLine.create({ campId: camp.id, itemId: l.itemId, name: l.name, quantity: l.quantity, ownerUnitId: l.ownerUnitId, notes: l.notes, sortOrder: order++ }, { transaction });
    });
    await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `Camión de «${camp.name}»: lista copiada de «${from.name}» (${fresh.length} cosas)` });
    res.json({ ok: true, added: fresh.length, skipped: src.length - fresh.length });
  }),
);

// ---------------- Controles ----------------
async function openCheck(campId: string, stage: string, userId: string | undefined) {
  const [check] = await CampTruckCheck.findOrCreate({ where: { campId, stage }, defaults: { campId, stage, startedAt: new Date(), startedByUserId: userId ?? null } });
  if (check.closedAt) throw badRequest('Este control ya se cerró. Reabrilo para cambiar algo.');
  if (!check.startedAt) await check.update({ startedAt: new Date(), startedByUserId: userId ?? null });
  return check;
}

/** Lo contado de una cosa en un control (se guarda al tocar, para que varios cuenten a la vez sin pisarse). */
campTruckRouter.put(
  '/:id/truck/checks/:stage/lines/:lineId',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const stage = stageOf(req);
    const line = await lineOf(camp.id, req.params.lineId);
    const d = parse(truckCountSchema, req.body);
    const check = await openCheck(camp.id, stage, req.user?.id);
    await sequelize.query(
      `INSERT INTO camp_truck_counts (id, check_id, line_id, count, broken, notes, checked_by_user_id, checked_at, created_at, updated_at)
       VALUES (gen_random_uuid(), :checkId, :lineId, :count, :broken, :notes, :userId, now(), now(), now())
       ON CONFLICT (check_id, line_id) DO UPDATE SET count = EXCLUDED.count, broken = EXCLUDED.broken, notes = EXCLUDED.notes,
         checked_by_user_id = EXCLUDED.checked_by_user_id, checked_at = now(), updated_at = now()`,
      { replacements: { checkId: check.id, lineId: line.id, count: d.count, broken: d.broken, notes: d.notes, userId: req.user?.id ?? null } },
    );
    res.json({ ok: true, lineId: line.id, count: d.count, broken: d.broken, notes: d.notes, checkedBy: req.user?.name ?? null });
  }),
);
/** Deshacer: esa cosa vuelve a quedar sin controlar. */
campTruckRouter.delete(
  '/:id/truck/checks/:stage/lines/:lineId',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const stage = stageOf(req);
    const check = await CampTruckCheck.findOne({ where: { campId: camp.id, stage } });
    if (check?.closedAt) throw badRequest('Este control ya se cerró. Reabrilo para cambiar algo.');
    if (check) await CampTruckCount.destroy({ where: { checkId: check.id, lineId: req.params.lineId } });
    res.json({ ok: true });
  }),
);

campTruckRouter.post(
  '/:id/truck/checks/:stage/close',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const stage = stageOf(req);
    const { notes } = parse(truckCloseSchema, req.body);
    const check = await CampTruckCheck.findOne({ where: { campId: camp.id, stage }, include: [{ model: CampTruckCount, as: 'counts' }] });
    if (!check || !(check.counts ?? []).length) throw badRequest('Todavía no se controló nada');
    if (check.closedAt) throw badRequest('Ya estaba cerrado');
    // Para el registro: qué faltó o se rompió
    const lines = await CampTruckLine.findAll({ where: { campId: camp.id } });
    const salida = stage === 'salida' ? null : await CampTruckCheck.findOne({ where: { campId: camp.id, stage: 'salida' }, include: [{ model: CampTruckCount, as: 'counts' }] });
    const problems: string[] = [];
    let pending = 0;
    for (const l of lines) {
      const c = (check.counts ?? []).find((x) => x.lineId === l.id);
      const exp = truckExpected(stage, l.quantity, salida?.counts?.find((x) => x.lineId === l.id)?.count);
      const st = truckLineState(exp, c);
      if (st === 'pendiente') pending++;
      else if (st === 'falta') {
        const n = exp - c!.count;
        problems.push(`${l.name}: falta${n === 1 ? '' : 'n'} ${n}`);
      }
      if (c && c.broken) problems.push(`${l.name}: ${c.broken} se rompi${c.broken === 1 ? 'ó' : 'eron'}`);
    }
    await check.update({ closedAt: new Date(), closedByUserId: req.user?.id ?? null, notes });
    const label = TRUCK_STAGES.find((s) => s.key === stage)!.label;
    await writeAudit({
      action: 'update',
      entity: 'Camp',
      entityId: camp.id,
      summary: `Camión de «${camp.name}» · ${label}: cerrado${problems.length ? ` (${problems.join(', ')})` : ', todo bien'}${pending ? `; ${pending} sin controlar` : ''}`.slice(0, 500),
    });
    res.json({ ok: true, problems, pending });
  }),
);
campTruckRouter.post(
  '/:id/truck/checks/:stage/reopen',
  ah(async (req, res) => {
    const { camp } = await campFor(req, 'work');
    const stage = stageOf(req);
    const check = await CampTruckCheck.findOne({ where: { campId: camp.id, stage } });
    if (!check?.closedAt) throw badRequest('No estaba cerrado');
    await check.update({ closedAt: null, closedByUserId: null });
    await writeAudit({ action: 'update', entity: 'Camp', entityId: camp.id, summary: `Camión de «${camp.name}» · ${TRUCK_STAGES.find((s) => s.key === stage)!.label}: reabierto` });
    res.json({ ok: true });
  }),
);

