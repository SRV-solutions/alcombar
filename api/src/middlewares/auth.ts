import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { can, type Action, type ModuleKey, type PermissionSubject } from '../shared';
import { config } from '../config';
import { Session, User } from '../models';
import { loadSubject } from '../lib/access';
import { currentContext } from '../lib/context';
import { ah, forbidden, HttpError, notFound, unauthorized } from '../lib/errors';
import { ACCESS_COOKIE, type AccessPayload } from '../lib/session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
      sessionId?: string;
      auth?: PermissionSubject & { roles: { name: string; unitId: string | null }[] };
    }
  }
}

/** Verifica el token de acceso (cookie httpOnly) y carga usuario y permisos. */
export const authenticate = ah(async (req, _res, next) => {
  const token = req.cookies?.[ACCESS_COOKIE];
  if (!token) throw unauthorized('Tenés que iniciar sesión', 'token_expired');
  let payload: AccessPayload;
  try {
    payload = jwt.verify(token, config.jwtSecret) as AccessPayload;
  } catch {
    throw unauthorized('Sesión vencida', 'token_expired');
  }
  const [user, session] = await Promise.all([User.findByPk(payload.sub), Session.findByPk(payload.sid)]);
  if (!session || (session.revokedAt && !session.replacedById)) throw unauthorized('Sesión cerrada', 'session_expired');
  if (!user || !user.active) throw unauthorized('Usuario inactivo', 'session_expired');
  // Con la contraseña que le dictó su educador solo puede ver quién es y elegir la suya
  if (user.mustChangePassword && !/\/auth\/(me|change-password|logout)\/?(\?.*)?$/.test(req.originalUrl)) {
    throw new HttpError(403, 'Primero elegí tu contraseña', 'must_change_password');
  }
  req.user = user;
  req.sessionId = session.id;
  req.auth = await loadSubject(user.id, user.adultId ?? null);
  currentContext().userId = user.id;
  next();
});

/**
 * Para pantallas que también se usan sin cuenta (votar en el Consejo con un código): si hay una sesión válida carga
 * usuario y permisos; si no, sigue sin usuario. Si la sesión venció, pide renovarla (el cliente lo hace solo), salvo
 * que `unlessHeader` venga en el pedido (ese celular ya se identificó de otra forma).
 */
export function optionalAuthenticate(unlessHeader?: string) {
  return ah(async (req, _res, next) => {
    const token = req.cookies?.[ACCESS_COOKIE];
    if (!token) return next();
    let payload: AccessPayload;
    try {
      payload = jwt.verify(token, config.jwtSecret) as AccessPayload;
    } catch (e) {
      if ((e as Error)?.name === 'TokenExpiredError' && !(unlessHeader && req.get(unlessHeader))) throw unauthorized('Sesión vencida', 'token_expired');
      return next();
    }
    const [user, session] = await Promise.all([User.findByPk(payload.sub), Session.findByPk(payload.sid)]);
    if (!session || (session.revokedAt && !session.replacedById) || !user || !user.active || user.mustChangePassword) return next();
    req.user = user;
    req.sessionId = session.id;
    req.auth = await loadSubject(user.id, user.adultId ?? null);
    currentContext().userId = user.id;
    next();
  });
}

type UnitResolver = (req: Request) => Promise<string | null | undefined>;

/**
 * Middleware de autorización único (informe §6.1): recibe módulo, acción y, si corresponde,
 * cómo obtener la unidad del recurso. Si el resolver devuelve undefined, el recurso no existe (404).
 */
export function authorize(module: ModuleKey, action: Action, resolveUnit?: UnitResolver) {
  return ah(async (req, _res, next) => {
    let unitId: string | null | undefined;
    if (resolveUnit) {
      unitId = await resolveUnit(req);
      if (unitId === undefined) throw notFound();
    }
    if (!can(req.auth, module, action, unitId)) throw forbidden();
    next();
  });
}

/** Chequeo puntual dentro de un handler. */
export function assertCan(req: Request, module: ModuleKey, action: Action, unitId?: string | null) {
  if (!can(req.auth, module, action, unitId)) throw forbidden();
}

export const canReq = (req: Request, module: ModuleKey, action: Action, unitId?: string | null) => can(req.auth, module, action, unitId);
