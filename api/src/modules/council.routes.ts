/**
 * Consejo de Grupo en vivo, sobre el acta de cada Consejo.
 *  - La mesa (permiso council:edit) abre el Consejo: aparece un código y su QR. Los integrantes con cuenta lo escanean
 *    y quedan presentes; a quien no tiene cuenta la mesa le da un código personal de un solo uso.
 *  - Con quórum (la mitad más uno de quienes cuentan para el quórum) la mesa abre votaciones de unos minutos: secretas o a la vista.
 *    Cada presente tiene un voto y todos valen 1.
 *  - Integran el Consejo los adultos con cargo ese año y los representantes juveniles. Para el quórum cuentan solo la
 *    Jefatura de Grupo, los educadores de las unidades y los representantes (cargoCountsForQuorum); los demás votan igual.
 * Dos routers: el de la mesa (con sesión) y el de la sala de votación (también sin cuenta, con el código personal).
 */
import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import {
  can,
  cargoCountsForQuorum,
  cargoFunctionOf,
  cargoScopeOf,
  COUNCIL_CODE_HOURS,
  COUNCIL_QUORUM_WHO,
  COUNCIL_SESSION_ALPHABET,
  councilCastSchema,
  councilExtendSchema,
  councilJoinSchema,
  councilPersonSchema,
  councilPresentSchema,
  councilQuorum,
  councilVoteSchema,
  formatDate,
  normalizeCouncilCode,
} from '../shared';
import { sequelize } from '../db';
import { Adult, AdultAssignment, Member, SupportTeam, Unit, User } from '../models';
import { CouncilMinute } from '../models/operations';
import { CouncilAttendance, CouncilVote, CouncilVoteVoter, type CouncilTallies } from '../models/council';
import { writeAudit } from '../lib/audit';
import { ah, badRequest, forbidden, notFound, parse } from '../lib/errors';
import { optionalAuthenticate } from '../middlewares/auth';

export const councilRouter = Router();
export const councilRoomRouter = Router();

/** El celular que entró con un código personal manda su token en este encabezado. */
export const VOTER_HEADER = 'x-consejo-votante';
/** Unos segundos de changüí para el voto que sale justo al cerrar (lo que tarda en llegar). */
const GRACE_MS = 3000;

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomFrom = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
const personKey = (p: { adultId?: string | null; memberId?: string | null }) => (p.adultId ? `a:${p.adultId}` : `m:${p.memberId}`);
const personWhere = (p: { adultId?: string | null; memberId?: string | null }) => (p.adultId ? { adultId: p.adultId } : { memberId: p.memberId! });
const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

// ---------------- Integrantes del Consejo ----------------
export interface RollPerson {
  key: string;
  adultId: string | null;
  memberId: string | null;
  name: string;
  detail: string;
  group: string;
  groupOrder: number;
  hasAccount: boolean;
  /** Si suma al quórum (Jefatura de Grupo, educadores y representantes juveniles). */
  quorum: boolean;
}

/** Dónde aparece cada cargo en la lista. Primero los que cuentan para el quórum. */
function rollGroupOf(c: AdultAssignment): { group: string; order: number } {
  if (c.unit) return { group: c.unit.name, order: 1 };
  const scope = cargoScopeOf(c);
  if (scope === 'grupo' && ['jefe', 'subjefe'].includes(cargoFunctionOf('grupo', c.position))) return { group: 'Jefatura de Grupo', order: 0 };
  if (scope === 'unidad') return { group: 'Educadores sin unidad', order: 1 };
  if (scope === 'equipo') return { group: 'Equipos de apoyo', order: 3 };
  return { group: 'Otros adultos', order: 4 };
}

/** Los adultos con cargo en el año del Consejo y los representantes juveniles. */
async function councilRoll(date: string): Promise<RollPerson[]> {
  const year = Number(date.slice(0, 4));
  const [cargos, reps] = await Promise.all([
    AdultAssignment.findAll({
      where: { year },
      include: [
        { model: Adult, as: 'adult', attributes: ['id', 'firstName', 'lastName', 'status'], required: true, where: { status: { [Op.ne]: 'baja' } } },
        { model: Unit, as: 'unit', attributes: ['id', 'code', 'name'] },
        { model: SupportTeam, as: 'supportTeam', attributes: ['id', 'name'] },
      ],
    }),
    Member.findAll({
      where: { youthRep: true, status: 'activo' },
      attributes: ['id', 'firstName', 'lastName', 'unitId'],
      include: [{ model: Unit, as: 'unit', attributes: ['id', 'code', 'name'] }],
    }),
  ]);
  const byKey = new Map<string, RollPerson>();
  for (const c of cargos) {
    const a = c.adult!;
    const where = rollGroupOf(c);
    const counts = cargoCountsForQuorum(c);
    const label = `${c.position}${c.unit ? ` · ${c.unit.code}` : c.supportTeam ? ` · ${c.supportTeam.name}` : ''}`;
    const key = `a:${a.id}`;
    const cur = byKey.get(key);
    if (!cur) byKey.set(key, { key, adultId: a.id, memberId: null, name: fullName(a), detail: label, group: where.group, groupOrder: where.order, hasAccount: false, quorum: counts });
    else {
      // Con varios cargos: suma al quórum si alguno cuenta, y aparece en el grupo que va más arriba.
      cur.detail += ` · ${label}`;
      cur.quorum ||= counts;
      if (where.order < cur.groupOrder) Object.assign(cur, { group: where.group, groupOrder: where.order });
    }
  }
  for (const m of reps) {
    const key = `m:${m.id}`;
    byKey.set(key, { key, adultId: null, memberId: m.id, name: fullName(m), detail: `Representante juvenil${m.unit ? ` · ${m.unit.code}` : ''}`, group: 'Representantes juveniles', groupOrder: 2, hasAccount: false, quorum: true });
  }
  const list = [...byKey.values()];
  const adultIds = list.filter((p) => p.adultId).map((p) => p.adultId!);
  const memberIds = list.filter((p) => p.memberId).map((p) => p.memberId!);
  if (list.length) {
    const users = await User.findAll({
      where: { active: true, [Op.or]: [...(adultIds.length ? [{ adultId: adultIds }] : []), ...(memberIds.length ? [{ memberId: memberIds }] : [])] },
      attributes: ['adultId', 'memberId'],
    });
    const withAccount = new Set(users.flatMap((u) => [u.adultId ? `a:${u.adultId}` : '', u.memberId ? `m:${u.memberId}` : '']));
    for (const p of list) p.hasAccount = withAccount.has(p.key);
  }
  return list.sort((x, y) => x.groupOrder - y.groupOrder || x.group.localeCompare(y.group, 'es') || x.name.localeCompare(y.name, 'es'));
}

/** Nombres de quienes figuran presentes pero ya no integran el Consejo (para que no desaparezcan de la lista). */
async function outsiders(rows: CouncilAttendance[], roll: RollPerson[]): Promise<RollPerson[]> {
  const inRoll = new Set(roll.map((p) => p.key));
  const missing = rows.filter((r) => !inRoll.has(personKey(r)));
  if (!missing.length) return [];
  const [adults, members] = await Promise.all([
    Adult.findAll({ where: { id: missing.filter((r) => r.adultId).map((r) => r.adultId!) }, attributes: ['id', 'firstName', 'lastName'], paranoid: false }),
    Member.findAll({ where: { id: missing.filter((r) => r.memberId).map((r) => r.memberId!) }, attributes: ['id', 'firstName', 'lastName'], paranoid: false }),
  ]);
  return [
    ...adults.map((a) => ({ key: `a:${a.id}`, adultId: a.id, memberId: null, name: fullName(a), detail: 'Sin cargo este año', group: 'Ya no integran el Consejo', groupOrder: 9, hasAccount: false, quorum: false })),
    ...members.map((m) => ({ key: `m:${m.id}`, adultId: null, memberId: m.id, name: fullName(m), detail: 'Ya no es representante', group: 'Ya no integran el Consejo', groupOrder: 9, hasAccount: false, quorum: false })),
  ];
}

/** A cuántos Consejos vino cada uno en el año hasta esa fecha (contando ese día). Solo informativo: no cambia el voto. */
async function attendedCounts(date: string) {
  const rows = await sequelize.query<{ adult_id: string | null; member_id: string | null; n: number }>(
    `SELECT a.adult_id, a.member_id, COUNT(DISTINCT a.minute_id)::int AS n
     FROM council_attendance a JOIN council_minutes m ON m.id = a.minute_id AND m.deleted_at IS NULL
     WHERE m.date > (CAST(:date AS date) - INTERVAL '1 year') AND m.date <= CAST(:date AS date)
     GROUP BY a.adult_id, a.member_id`,
    { type: QueryTypes.SELECT, replacements: { date } },
  );
  return new Map(rows.map((r) => [personKey({ adultId: r.adult_id, memberId: r.member_id }), r.n]));
}

/**
 * Cierra votaciones abiertas. Los presentes que quedan registrados son los del cierre si llegaron más después de abrir
 * (también pudieron votar).
 */
async function closeVotes(where: 'vencidas' | { minuteId: string } | { voteId: string }, transaction?: Transaction) {
  const cond =
    where === 'vencidas'
      ? `closes_at < now() - INTERVAL '${Math.round(GRACE_MS / 1000)} seconds'`
      : 'minuteId' in where
        ? 'minute_id = :minuteId'
        : 'id = :voteId';
  await sequelize.query(
    `UPDATE council_votes SET status = 'cerrada', closed_at = ${where === 'vencidas' ? 'closes_at' : 'now()'}, updated_at = now(),
       present_count = GREATEST(present_count, (SELECT COUNT(*)::int FROM council_attendance a WHERE a.minute_id = council_votes.minute_id))
     WHERE status = 'abierta' AND ${cond}`,
    { replacements: where === 'vencidas' ? {} : where, transaction },
  );
}
/** Las votaciones que se quedaron sin tiempo pasan a cerradas (se resuelve al leer, no hace falta un reloj aparte). */
const settleVotes = () => closeVotes('vencidas');

/**
 * El quórum, contando solo a quienes suman (Jefatura de Grupo, educadores y representantes). «others»: los presentes
 * que no suman (equipos de apoyo y otros adultos); también votan.
 */
function quorumOf(roll: RollPerson[], present: Set<string>) {
  const counting = roll.filter((p) => p.quorum);
  const members = counting.length;
  const here = counting.filter((p) => present.has(p.key)).length;
  const needed = councilQuorum(members);
  const others = roll.filter((p) => !p.quorum && present.has(p.key)).length;
  return { members, present: here, needed, reached: members > 0 && here >= needed, others };
}

const minuteLabel = (m: CouncilMinute) => `Acta N° ${m.number}/${m.year}`;

async function loadMinute(id: string) {
  const m = await CouncilMinute.findByPk(id);
  if (!m) throw notFound();
  return m;
}

type VoteView = ReturnType<typeof voteView>;
/** Una votación. Los totales se ven recién al cerrar: mientras se vota no influyen ni dejan deducir un voto secreto. */
function voteView(v: CouncilVote, names?: Map<string, string>) {
  const closed = v.status === 'cerrada';
  const voters = (v.voters ?? []).slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return {
    id: v.id,
    title: v.title,
    description: v.description,
    options: v.options,
    anonymous: v.anonymous,
    status: v.status,
    openedAt: v.openedAt,
    closesAt: v.closesAt,
    closedAt: v.closedAt,
    padronCount: v.padronCount,
    presentCount: v.presentCount,
    quorum: v.quorum,
    votersCount: voters.length,
    tallies: closed ? v.tallies : null,
    voters: names
      ? voters
          .map((x) => ({ key: personKey(x), name: names.get(personKey(x)) ?? '—', via: x.via, choice: closed && !v.anonymous ? x.choice : null }))
          .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      : undefined,
  };
}

/** «A favor 10 · En contra 2». */
function resultLine(v: VoteView) {
  const t = (v.tallies ?? {}) as CouncilTallies;
  return v.options.map((o) => `${o.label} ${t[o.key]?.count ?? 0}`).join(' · ');
}

// ======================= La mesa =======================
const canManage = (req: Request) => can(req.auth, 'council', 'edit');
const assertView = (req: Request) => {
  if (!can(req.auth, 'council', 'view')) throw forbidden();
};
const assertManage = (req: Request) => {
  if (!canManage(req)) throw forbidden('Lo hace la mesa del Consejo (Jefatura de Grupo o Secretaría)');
};
/** Borrar Consejos y votaciones con votos es solo del superadmin (para limpiar pruebas). */
const isSuper = (req: Request) => !!req.auth?.isSuperadmin;

/** Los Consejos (cada uno es un acta), con cuántos vinieron y cuántas votaciones hubo. */
councilRouter.get(
  '/',
  ah(async (req, res) => {
    assertView(req);
    const minutes = await CouncilMinute.findAll({
      attributes: ['id', 'number', 'year', 'date', 'kind', 'title', 'status', 'sessionStatus'],
      order: [['date', 'DESC'], ['number', 'DESC']],
    });
    const ids = minutes.map((m) => m.id);
    const [present, votes] = await Promise.all([
      ids.length ? sequelize.query<{ minute_id: string; n: number }>('SELECT minute_id, COUNT(*)::int AS n FROM council_attendance WHERE minute_id IN (:ids) GROUP BY minute_id', { type: QueryTypes.SELECT, replacements: { ids } }) : [],
      ids.length ? sequelize.query<{ minute_id: string; n: number }>('SELECT minute_id, COUNT(*)::int AS n FROM council_votes WHERE minute_id IN (:ids) GROUP BY minute_id', { type: QueryTypes.SELECT, replacements: { ids } }) : [],
    ]);
    res.json({
      canManage: canManage(req),
      canCreateMinute: can(req.auth, 'documents', 'create'),
      canDelete: isSuper(req),
      councils: minutes.map((m) => ({
        id: m.id,
        number: m.number,
        year: m.year,
        date: m.date,
        kind: m.kind,
        title: m.title,
        status: m.status,
        sessionStatus: m.sessionStatus,
        present: present.find((x) => x.minute_id === m.id)?.n ?? 0,
        votes: votes.find((x) => x.minute_id === m.id)?.n ?? 0,
      })),
    });
  }),
);

/** Todo el Consejo para la mesa: integrantes, presentes, quórum y votaciones. */
councilRouter.get(
  '/:minuteId',
  ah(async (req, res) => {
    assertView(req);
    await settleVotes();
    const m = await loadMinute(req.params.minuteId);
    const [roll, rows, votes, counts] = await Promise.all([
      councilRoll(m.date),
      CouncilAttendance.findAll({ where: { minuteId: m.id } }),
      CouncilVote.findAll({ where: { minuteId: m.id }, include: [{ model: CouncilVoteVoter, as: 'voters' }], order: [['openedAt', 'ASC']] }),
      attendedCounts(m.date),
    ]);
    const extra = await outsiders(rows, roll);
    const byKey = new Map(rows.map((r) => [personKey(r), r]));
    const present = new Set(byKey.keys());
    const names = new Map([...roll, ...extra].map((p) => [p.key, p.name]));
    const manage = canManage(req);
    const now = Date.now();
    res.json({
      minute: {
        id: m.id,
        number: m.number,
        year: m.year,
        date: m.date,
        kind: m.kind,
        title: m.title,
        status: m.status,
        sessionStatus: m.sessionStatus,
        // El código solo lo ve la mesa (lo muestra en la pantalla de la sala)
        sessionCode: manage && m.sessionStatus === 'abierta' ? m.sessionCode : null,
        sessionOpenedAt: m.sessionOpenedAt,
        sessionClosedAt: m.sessionClosedAt,
      },
      canManage: manage,
      canEditMinute: can(req.auth, 'documents', 'edit'),
      canDelete: isSuper(req),
      roll: [...roll, ...extra].map((p) => {
        const r = byKey.get(p.key);
        return {
          ...p,
          inRoll: p.groupOrder !== 9,
          present: !!r,
          via: r?.via ?? null,
          presentAt: r?.createdAt ?? null,
          codePending: !!(r?.codeHash && r.codeExpiresAt && r.codeExpiresAt.getTime() > now),
          codeUsed: !!r?.deviceHash,
          attended: counts.get(p.key) ?? 0,
        };
      }),
      quorum: quorumOf(roll, present),
      votes: votes.map((v) => voteView(v, names)),
      serverNow: new Date().toISOString(),
    });
  }),
);

/** Empieza el Consejo: aparece el código (y su QR) para dar el presente. Hay uno abierto a la vez. */
councilRouter.post(
  '/:minuteId/open',
  ah(async (req, res) => {
    assertManage(req);
    const m = await loadMinute(req.params.minuteId);
    if (m.status === 'aprobada') throw badRequest('El acta ya está aprobada: el Consejo terminó');
    if (m.sessionStatus === 'abierta') return res.json({ ok: true });
    const other = await CouncilMinute.findOne({ where: { sessionStatus: 'abierta', id: { [Op.ne]: m.id } } });
    if (other) throw badRequest(`Ya hay un Consejo abierto (${minuteLabel(other)}, ${other.title}): terminalo primero`);
    await m.update({ sessionStatus: 'abierta', sessionCode: randomFrom(COUNCIL_SESSION_ALPHABET, 6), sessionOpenedAt: m.sessionOpenedAt ?? new Date(), sessionClosedAt: null });
    await writeAudit({ action: 'update', entity: 'CouncilMinute', entityId: m.id, summary: `Consejo abierto en la app (${minuteLabel(m)})` });
    res.json({ ok: true });
  }),
);

/** Otro código, por si el de la pantalla se compartió fuera de la sala. */
councilRouter.post(
  '/:minuteId/new-code',
  ah(async (req, res) => {
    assertManage(req);
    const m = await loadMinute(req.params.minuteId);
    if (m.sessionStatus !== 'abierta') throw badRequest('El Consejo no está abierto');
    await m.update({ sessionCode: randomFrom(COUNCIL_SESSION_ALPHABET, 6) });
    res.json({ ok: true });
  }),
);

/** Termina el Consejo: cierra la votación que haya abierta y anula los códigos personales sin usar. */
councilRouter.post(
  '/:minuteId/close',
  ah(async (req, res) => {
    assertManage(req);
    const m = await loadMinute(req.params.minuteId);
    if (m.sessionStatus !== 'abierta') return res.json({ ok: true });
    await sequelize.transaction(async (transaction) => {
      await closeVotes({ minuteId: m.id }, transaction);
      await CouncilAttendance.update({ codeHash: null, codeExpiresAt: null }, { where: { minuteId: m.id }, transaction });
      await m.update({ sessionStatus: 'cerrada', sessionCode: null, sessionClosedAt: new Date() }, { transaction });
      await writeAudit({ action: 'update', entity: 'CouncilMinute', entityId: m.id, summary: `Consejo terminado en la app (${minuteLabel(m)})` }, transaction);
    });
    res.json({ ok: true });
  }),
);

/** Presente o ausente, marcado por la mesa. Sirve también para cargar la lista de Consejos anteriores. */
councilRouter.post(
  '/:minuteId/attendance',
  ah(async (req, res) => {
    assertManage(req);
    const m = await loadMinute(req.params.minuteId);
    const d = parse(councilPresentSchema, req.body);
    const where = { minuteId: m.id, ...personWhere(d) };
    if (!d.present) {
      await CouncilAttendance.destroy({ where });
      return res.json({ ok: true });
    }
    const roll = await councilRoll(m.date);
    if (!roll.some((p) => p.key === personKey(d))) throw badRequest('No integra el Consejo de ese año (adultos con cargo y representantes juveniles)');
    await CouncilAttendance.findOrCreate({ where, defaults: { ...where, via: 'mesa', markedByUserId: req.user!.id } });
    res.json({ ok: true });
  }),
);

/** Código personal para quien no tiene cuenta: queda presente y vota desde cualquier celular con ese código. */
councilRouter.post(
  '/:minuteId/personal-code',
  ah(async (req, res) => {
    assertManage(req);
    const m = await loadMinute(req.params.minuteId);
    if (m.sessionStatus !== 'abierta') throw badRequest('Primero empezá el Consejo');
    const d = parse(councilPersonSchema, req.body);
    const roll = await councilRoll(m.date);
    const person = roll.find((p) => p.key === personKey(d));
    if (!person) throw badRequest('No integra el Consejo de este año');
    let code = '';
    for (let i = 0; i < 8 && !code; i++) {
      const c = String(crypto.randomInt(1_000_000)).padStart(6, '0');
      if (!(await CouncilAttendance.count({ where: { codeHash: sha(c), codeExpiresAt: { [Op.gt]: new Date() } } }))) code = c;
    }
    if (!code) throw badRequest('No se pudo generar el código: probá de nuevo');
    const expiresAt = new Date(Date.now() + COUNCIL_CODE_HOURS * 3600_000);
    const where = { minuteId: m.id, ...personWhere(d) };
    const [row] = await CouncilAttendance.findOrCreate({ where, defaults: { ...where, via: 'mesa', markedByUserId: req.user!.id } });
    // Un código nuevo deja afuera el celular que haya entrado con el anterior
    await row.update({ codeHash: sha(code), codeExpiresAt: expiresAt, deviceHash: null });
    res.json({ code, expiresAt, name: person.name });
  }),
);

/** Abre una votación. Solo con quórum y una a la vez. */
councilRouter.post(
  '/:minuteId/votes',
  ah(async (req, res) => {
    assertManage(req);
    await settleVotes();
    const m = await loadMinute(req.params.minuteId);
    if (m.sessionStatus !== 'abierta') throw badRequest('Primero empezá el Consejo');
    const d = parse(councilVoteSchema, req.body);
    if (await CouncilVote.findOne({ where: { minuteId: m.id, status: 'abierta' } })) throw badRequest('Hay una votación abierta: esperá a que termine o cerrala');
    const [roll, rows] = await Promise.all([councilRoll(m.date), CouncilAttendance.findAll({ where: { minuteId: m.id }, attributes: ['adultId', 'memberId'] })]);
    const q = quorumOf(roll, new Set(rows.map(personKey)));
    if (!q.reached) throw badRequest(`No hay quórum: hay ${q.present} presentes que cuentan y hacen falta ${q.needed} (la mitad más uno de ${q.members}: ${COUNCIL_QUORUM_WHO})`);
    const now = new Date();
    const v = await CouncilVote.create({
      minuteId: m.id,
      title: d.title,
      description: d.description ?? null,
      options: d.options.map((label, i) => ({ key: `o${i + 1}`, label })),
      anonymous: d.anonymous,
      openedAt: now,
      closesAt: new Date(now.getTime() + d.minutes * 60_000),
      // Pueden votar todos los integrantes presentes, sumen o no al quórum
      padronCount: roll.length,
      presentCount: q.present + q.others,
      quorum: q.needed,
      tallies: {},
      openedByUserId: req.user!.id,
    });
    await writeAudit({
      action: 'create',
      entity: 'CouncilVote',
      entityId: v.id,
      summary: `Votación abierta en el Consejo (${minuteLabel(m)}): «${d.title}» · ${d.anonymous ? 'secreta' : 'a la vista'} · ${q.present} de ${q.members} para el quórum${q.others ? ` y ${q.others} más presentes` : ''}`,
    });
    res.status(201).json({ id: v.id });
  }),
);

async function loadVote(id: string) {
  const v = await CouncilVote.findByPk(id);
  if (!v) throw notFound();
  return v;
}

councilRouter.post(
  '/votes/:voteId/close',
  ah(async (req, res) => {
    assertManage(req);
    const v = await loadVote(req.params.voteId);
    await closeVotes({ voteId: v.id });
    const full = await CouncilVote.findByPk(v.id, { include: [{ model: CouncilVoteVoter, as: 'voters' }] });
    const m = await loadMinute(v.minuteId);
    await writeAudit({ action: 'update', entity: 'CouncilVote', entityId: v.id, summary: `Votación cerrada (${minuteLabel(m)}): «${v.title}» · ${resultLine(voteView(full!))}` });
    res.json({ ok: true });
  }),
);

/** Un minuto más (o los que se pidan) para la votación abierta. */
councilRouter.post(
  '/votes/:voteId/extend',
  ah(async (req, res) => {
    assertManage(req);
    const v = await loadVote(req.params.voteId);
    if (v.status !== 'abierta' || v.closesAt.getTime() + GRACE_MS < Date.now()) throw badRequest('La votación ya cerró');
    const { minutes } = parse(councilExtendSchema, req.body);
    await v.update({ closesAt: new Date(v.closesAt.getTime() + minutes * 60_000) });
    res.json({ ok: true });
  }),
);

/**
 * Borrar una votación. La mesa la borra si nadie votó todavía (abierta por error).
 * El superadmin borra cualquiera, con sus votos: es para limpiar pruebas.
 */
councilRouter.delete(
  '/votes/:voteId',
  ah(async (req, res) => {
    assertManage(req);
    const v = await loadVote(req.params.voteId);
    const voters = await CouncilVoteVoter.count({ where: { voteId: v.id } });
    if (voters && !isSuper(req)) throw badRequest('Ya votó alguien: no se puede borrar. Cerrala y abrí otra.');
    const m = await loadMinute(v.minuteId);
    await sequelize.transaction(async (transaction) => {
      await v.destroy({ transaction }); // cascada: los votantes
      await writeAudit({ action: 'delete', entity: 'CouncilVote', entityId: v.id, summary: `Votación borrada: «${v.title}» (${minuteLabel(m)}${voters ? `, con ${voters} ${voters === 1 ? 'voto' : 'votos'}` : ''})` }, transaction);
    });
    // Si ya estaba pasada al acta, se rehace ese pedazo sin la votación borrada.
    if (m.status !== 'aprobada' && (m.content ?? '').includes(VOTES_MARK)) {
      const { lines } = await minuteTexts(m);
      await m.update({ content: withVotes(m.content, lines) });
    }
    res.json({ ok: true });
  }),
);

/**
 * Borrar un Consejo (solo el superadmin, para limpiar pruebas).
 * Sin «todo»: se borran la lista, los códigos y las votaciones, y el acta queda como si el Consejo no se hubiera abierto en la app.
 * Con «todo»: se borra también el acta, del todo (no queda en la papelera).
 */
councilRouter.delete(
  '/:minuteId',
  ah(async (req, res) => {
    if (!isSuper(req)) throw forbidden('Borrar un Consejo lo hace el superadmin');
    const m = await loadMinute(req.params.minuteId);
    const all = req.query.todo === '1';
    if (all && m.status === 'aprobada') throw badRequest('Un acta aprobada no se borra. Podés borrar solo la lista y las votaciones.');
    const [present, votes] = await Promise.all([CouncilAttendance.count({ where: { minuteId: m.id } }), CouncilVote.count({ where: { minuteId: m.id } })]);
    const what = `${minuteLabel(m)}: ${present} ${present === 1 ? 'presente' : 'presentes'}, ${votes} ${votes === 1 ? 'votación' : 'votaciones'}`;
    await sequelize.transaction(async (transaction) => {
      if (all) {
        await m.destroy({ force: true, transaction }); // cascada: asistencia, votaciones y votantes
        await writeAudit({ action: 'delete', entity: 'CouncilMinute', entityId: m.id, summary: `Consejo y acta borrados (${what})` }, transaction);
        return;
      }
      await CouncilVote.destroy({ where: { minuteId: m.id }, transaction });
      await CouncilAttendance.destroy({ where: { minuteId: m.id }, transaction });
      const patch: Partial<Pick<CouncilMinute, 'sessionStatus' | 'sessionCode' | 'sessionOpenedAt' | 'sessionClosedAt' | 'attendees' | 'content'>> = {
        sessionStatus: null,
        sessionCode: null,
        sessionOpenedAt: null,
        sessionClosedAt: null,
      };
      // Lo que «Pasar al acta» escribió, se saca (si el acta no está aprobada).
      if (m.status !== 'aprobada') {
        if ((m.content ?? '').includes(VOTES_MARK)) patch.content = withVotes(m.content, []);
        if (GENERATED_ATTENDEES.test(m.attendees ?? '')) patch.attendees = null;
      }
      await m.update(patch, { transaction });
      await writeAudit({ action: 'update', entity: 'CouncilMinute', entityId: m.id, summary: `Lista y votaciones del Consejo borradas (${what})` }, transaction);
    });
    res.json({ ok: true, deleted: all ? 'todo' : 'lista' });
  }),
);

const VOTES_MARK = 'Votaciones del Consejo (registradas en ALCONBAR):';
/** El texto que «Pasar al acta» pone en «Asistentes». */
const GENERATED_ATTENDEES = /^Presentes: \d+ de \d+ integrantes \(quórum: \d+\)/;

/** Agrega (o reemplaza) al final del acta el bloque de las votaciones. Sin votaciones, lo saca. */
function withVotes(content: string | null, lines: string[]) {
  const before = (content ?? '').split(VOTES_MARK)[0].trimEnd();
  return lines.length ? [before, '', VOTES_MARK, ...lines].join('\n').trim() : before || null;
}

/** Lo que va al acta: la lista de presentes con el quórum y una línea por votación cerrada. */
async function minuteTexts(m: CouncilMinute) {
  const [roll, rows, votes] = await Promise.all([
    councilRoll(m.date),
    CouncilAttendance.findAll({ where: { minuteId: m.id } }),
    CouncilVote.findAll({ where: { minuteId: m.id, status: 'cerrada' }, include: [{ model: CouncilVoteVoter, as: 'voters' }], order: [['openedAt', 'ASC']] }),
  ]);
  const present = new Set(rows.map(personKey));
  const people = [...roll, ...(await outsiders(rows, roll))].filter((p) => present.has(p.key));
  const groups = new Map<string, string[]>();
  for (const p of people) groups.set(p.group, [...(groups.get(p.group) ?? []), p.name]);
  const q = quorumOf(roll, present);
  const attendees = [
    `Presentes: ${q.present} de ${q.members} integrantes (quórum: ${q.needed}) — ${q.reached ? 'hubo quórum' : 'no hubo quórum'}. Para el quórum cuentan ${COUNCIL_QUORUM_WHO}.` +
      (q.others ? ` Además, ${q.others} ${q.others === 1 ? 'presente' : 'presentes'} de equipos de apoyo u otros cargos.` : ''),
    ...[...groups.entries()].map(([g, names]) => `${g}: ${names.join(', ')}.`),
  ].join('\n');
  const names = new Map(people.map((p) => [p.key, p.name]));
  const lines = votes.map((raw) => {
    const v = voteView(raw, names);
    const how = v.anonymous ? 'secreta' : 'a la vista';
    const who = !v.anonymous && v.voters?.length ? `\n  Votos: ${v.voters.map((x) => `${x.name}: ${v.options.find((o) => o.key === x.choice)?.label ?? '—'}`).join('; ')}.` : '';
    return `• ${v.title} (${how}). Votaron ${v.votersCount} de ${v.presentCount} presentes. ${resultLine(v)}.${who}`;
  });
  return { attendees, lines, q };
}

/** Pasa al acta la lista de presentes y los resultados de las votaciones. */
councilRouter.post(
  '/:minuteId/to-minute',
  ah(async (req, res) => {
    assertManage(req);
    if (!can(req.auth, 'documents', 'edit')) throw forbidden('Para escribir en el acta hace falta poder editar las actas');
    const m = await loadMinute(req.params.minuteId);
    if (m.status === 'aprobada') throw badRequest('El acta ya está aprobada');
    await settleVotes();
    const { attendees, lines, q } = await minuteTexts(m);
    await m.update({ attendees, content: withVotes(m.content, lines) });
    await writeAudit({ action: 'update', entity: 'CouncilMinute', entityId: m.id, summary: `Lista y votaciones pasadas al ${minuteLabel(m)}` });
    res.json({ ok: true, votes: lines.length, present: q.present });
  }),
);

// ======================= La sala de votación =======================
// Se usa desde el celular de cada integrante: con su cuenta o con el código personal que le dio la mesa.
const joinLimiter = rateLimit({
  windowMs: 10 * 60_000,
  // Todo el Consejo puede estar en el mismo wifi (misma IP)
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Esperá unos minutos o pedile ayuda a la mesa.' },
});
councilRoomRouter.use(optionalAuthenticate(VOTER_HEADER));

interface RoomVoter {
  key: string;
  adultId: string | null;
  memberId: string | null;
  name: string;
  via: 'cuenta' | 'codigo';
  inRoll: boolean;
  attendance: CouncilAttendance | null;
}

/** Quién está votando desde este celular: el código personal manda; si no, la cuenta con la que entró. */
async function roomVoter(req: Request, m: CouncilMinute, roll: RollPerson[]): Promise<RoomVoter | null> {
  const token = req.get(VOTER_HEADER);
  if (token) {
    const row = await CouncilAttendance.findOne({ where: { minuteId: m.id, deviceHash: sha(token) } });
    if (row) {
      const p = roll.find((x) => x.key === personKey(row)) ?? (await outsiders([row], roll))[0];
      return { key: personKey(row), adultId: row.adultId, memberId: row.memberId, name: p?.name ?? '', via: 'codigo', inRoll: roll.some((x) => x.key === personKey(row)), attendance: row };
    }
  }
  const u = req.user;
  if (!u) return null;
  const p = roll.find((x) => (u.adultId && x.adultId === u.adultId) || (u.memberId && x.memberId === u.memberId));
  const ref = p ?? (u.adultId ? { adultId: u.adultId, memberId: null } : u.memberId ? { adultId: null, memberId: u.memberId } : null);
  if (!ref) return { key: '', adultId: null, memberId: null, name: u.name, via: 'cuenta', inRoll: false, attendance: null };
  const attendance = await CouncilAttendance.findOne({ where: { minuteId: m.id, ...personWhere(ref) } });
  return { key: personKey(ref), adultId: ref.adultId, memberId: ref.memberId, name: p?.name ?? u.name, via: 'cuenta', inRoll: !!p, attendance };
}

/** Dar el presente con el código de la pantalla (con la cuenta) o entrar con el código personal (sin cuenta). */
councilRoomRouter.post(
  '/join',
  joinLimiter,
  ah(async (req, res) => {
    const code = normalizeCouncilCode(parse(councilJoinSchema, req.body).code);
    if (/^\d{6}$/.test(code)) {
      const row = await CouncilAttendance.findOne({ where: { codeHash: sha(code), codeExpiresAt: { [Op.gt]: new Date() } } });
      const m = row ? await CouncilMinute.findByPk(row.minuteId) : null;
      if (!row || !m || m.sessionStatus !== 'abierta') throw badRequest('Ese código no existe, ya se usó o venció. Pedile otro a la mesa.');
      const voterToken = crypto.randomBytes(32).toString('base64url');
      await row.update({ deviceHash: sha(voterToken), codeHash: null, codeExpiresAt: null, via: 'codigo' });
      return res.json({ minuteId: m.id, voterToken });
    }
    if (!/^[A-Z]{6}$/.test(code)) throw badRequest('Revisá el código: son 6 letras (el de la pantalla) o 6 números (el tuyo, de la mesa)');
    const m = await CouncilMinute.findOne({ where: { sessionCode: code, sessionStatus: 'abierta' } });
    if (!m) throw badRequest('No hay un Consejo abierto con ese código. Fijate en la pantalla de la mesa.');
    if (!req.user) return res.json({ minuteId: m.id, needsLogin: true });
    const roll = await councilRoll(m.date);
    const voter = await roomVoter(req, m, roll);
    if (!voter?.inRoll) return res.json({ minuteId: m.id, notInCouncil: true });
    if (!voter.attendance) {
      const where = { minuteId: m.id, ...personWhere(voter) };
      await CouncilAttendance.findOrCreate({ where, defaults: { ...where, via: 'qr', markedByUserId: req.user.id } });
    }
    res.json({ minuteId: m.id, checkedIn: true });
  }),
);

/**
 * ¿Hay un Consejo abierto del que esta cuenta es integrante? Para el menú («Votar en el Consejo») y para volver a la
 * sala sin el código si ya dio el presente.
 */
councilRoomRouter.get(
  '/current',
  ah(async (req, res) => {
    const m = req.user ? await CouncilMinute.findOne({ where: { sessionStatus: 'abierta' } }) : null;
    if (!m) return res.json({ open: false, member: false, minuteId: null });
    const voter = await roomVoter(req, m, await councilRoll(m.date));
    res.json({ open: true, member: !!voter?.inRoll, minuteId: voter?.inRoll && voter.attendance ? m.id : null });
  }),
);

/** La sala: el Consejo, mi presente, la votación abierta y los resultados. */
councilRoomRouter.get(
  '/:minuteId',
  ah(async (req, res) => {
    await settleVotes();
    const m = await CouncilMinute.findByPk(req.params.minuteId);
    if (!m || !m.sessionStatus) throw notFound('Ese Consejo no se abrió en la app');
    const roll = await councilRoll(m.date);
    const voter = await roomVoter(req, m, roll);
    const base = { minute: { id: m.id, title: m.title, date: m.date, label: `Consejo de Grupo del ${formatDate(m.date)}` }, sessionStatus: m.sessionStatus, signedIn: !!req.user };
    if (!voter?.inRoll || !voter.attendance) return res.json({ ...base, me: voter ? { name: voter.name, inRoll: voter.inRoll, present: false, via: voter.via } : null });
    const [rows, votes] = await Promise.all([
      CouncilAttendance.findAll({ where: { minuteId: m.id }, attributes: ['adultId', 'memberId'] }),
      CouncilVote.findAll({ where: { minuteId: m.id }, order: [['openedAt', 'DESC']] }),
    ]);
    const mine = await CouncilVoteVoter.findAll({ where: { voteId: votes.map((v) => v.id), ...personWhere(voter) } });
    const counted = await CouncilVoteVoter.findAll({ where: { voteId: votes.map((v) => v.id) }, attributes: ['voteId'] });
    const open = votes.find((v) => v.status === 'abierta');
    const myOn = (v: CouncilVote) => mine.find((x) => x.voteId === v.id);
    const view = (v: CouncilVote) => ({ ...voteView(v), votersCount: counted.filter((x) => x.voteId === v.id).length, voted: !!myOn(v), myChoice: myOn(v)?.choice ?? null });
    res.json({
      ...base,
      me: { name: voter.name, inRoll: true, present: true, via: voter.via },
      quorum: quorumOf(roll, new Set(rows.map(personKey))),
      vote: open ? view(open) : null,
      results: votes.filter((v) => v.status === 'cerrada').map(view),
      serverNow: new Date().toISOString(),
    });
  }),
);

/** Votar. Una vez por votación, estando presente y dentro del tiempo. */
councilRoomRouter.post(
  '/:minuteId/votes/:voteId',
  ah(async (req, res) => {
    const { choice } = parse(councilCastSchema, req.body);
    const m = await CouncilMinute.findByPk(req.params.minuteId);
    if (!m || m.sessionStatus !== 'abierta') throw badRequest('El Consejo no está abierto');
    const voter = await roomVoter(req, m, await councilRoll(m.date));
    if (!voter) throw forbidden('Entrá con tu cuenta o con el código que te dio la mesa');
    if (!voter.inRoll) throw forbidden('No figurás entre quienes integran el Consejo este año');
    if (!voter.attendance) throw badRequest('Primero dá el presente con el código de la pantalla');
    await sequelize.transaction(async (transaction) => {
      const v = await CouncilVote.findOne({ where: { id: req.params.voteId, minuteId: m.id }, transaction, lock: transaction.LOCK.UPDATE });
      if (!v) throw notFound();
      if (v.status !== 'abierta' || Date.now() > v.closesAt.getTime() + GRACE_MS) throw badRequest('La votación ya cerró');
      if (!v.options.some((o) => o.key === choice)) throw badRequest('Esa opción no está en la votación');
      if (await CouncilVoteVoter.findOne({ where: { voteId: v.id, ...personWhere(voter) }, transaction })) throw badRequest('Ya votaste en esta votación');
      await CouncilVoteVoter.create(
        { voteId: v.id, adultId: voter.adultId, memberId: voter.memberId, choice: v.anonymous ? null : choice, via: voter.via, castByUserId: req.user?.id ?? null },
        { transaction },
      );
      const tallies = { ...(v.tallies ?? {}) };
      tallies[choice] = { count: (tallies[choice]?.count ?? 0) + 1 };
      await v.update({ tallies }, { transaction });
    });
    res.json({ ok: true });
  }),
);
