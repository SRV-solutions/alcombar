import { z } from 'zod';
import { cargoFunctionOf, cargoScopeOf } from './cargos';
import { optStr, reqStr } from './schemas';

/**
 * Consejo de Grupo en vivo: lista, quórum y votaciones desde la app.
 *  - Integran el Consejo los adultos con cargo ese año y los representantes juveniles marcados.
 *  - Para el quórum cuentan solo la Jefatura de Grupo, los educadores de las unidades y los representantes juveniles.
 *    Los equipos de apoyo (padres) y los demás (acompañantes, padres representantes, colaboradores) están en la lista y
 *    votan, pero no suman al quórum.
 *  - Quórum: la mitad más uno de quienes cuentan. Sin quórum no se abre una votación.
 *  - Cada votación: secreta o a la vista, con unos minutos para votar. Cada presente tiene un voto y todos valen 1.
 */
export const councilQuorum = (members: number) => Math.floor(members / 2) + 1;

/** Quiénes cuentan para el quórum, dicho para mostrarlo en pantalla. */
export const COUNCIL_QUORUM_WHO = 'la Jefatura de Grupo, los educadores de las unidades y los representantes juveniles';

/**
 * Si un cargo cuenta para el quórum: Jefe/a o Subjefe/a de Grupo, y Jefe/a, Subjefe/a o Ayudante de Unidad (o un
 * cargo de unidad escrito a mano que diga «educador»). No cuentan los equipos de apoyo, los acompañantes, los padres
 * representantes, los colaboradores ni otros cargos de Grupo (por ejemplo, Secretaría).
 */
export function cargoCountsForQuorum(c: { position: string; unitId?: string | null; supportTeamId?: string | null; branch?: string | null }) {
  const scope = cargoScopeOf(c);
  const fn = scope === 'grupo' || scope === 'unidad' ? cargoFunctionOf(scope, c.position) : '';
  if (scope === 'grupo') return fn === 'jefe' || fn === 'subjefe';
  if (scope === 'unidad') return fn === 'jefe' || fn === 'subjefe' || fn === 'ayudante' || /educador/i.test(c.position);
  return false;
}
export const COUNCIL_VOTE_MAX_MINUTES = 30;
/** Cuánto vale un código personal (para quien no tiene cuenta) desde que la mesa lo da. */
export const COUNCIL_CODE_HOURS = 4;

/** Opciones listas para empezar: después se cambian. */
export const COUNCIL_VOTE_PRESETS = {
  sino: ['A favor', 'En contra', 'Abstención'],
  eleccion: ['En blanco'],
} as const;

const personRef = {
  adultId: z.string().uuid().optional().nullable(),
  memberId: z.string().uuid().optional().nullable(),
};
const onePerson = (v: { adultId?: string | null; memberId?: string | null }) => !!v.adultId !== !!v.memberId;
export const councilPersonSchema = z.object(personRef).refine(onePerson, 'Indicá de quién se trata');
export const councilPresentSchema = z.object({ ...personRef, present: z.boolean() }).refine(onePerson, 'Indicá de quién se trata');

export const councilVoteSchema = z.object({
  title: reqStr(200),
  description: optStr(2000),
  options: z
    .array(z.string().trim().min(1, 'Hay una opción vacía').max(80, 'Hasta 80 letras por opción'))
    .min(2, 'Poné al menos dos opciones')
    .max(20, 'Hasta 20 opciones')
    .refine((o) => new Set(o.map((x) => x.toLowerCase())).size === o.length, 'Hay opciones repetidas'),
  anonymous: z.boolean().default(true),
  minutes: z.coerce.number().int().min(1, 'Al menos 1 minuto').max(COUNCIL_VOTE_MAX_MINUTES, `Hasta ${COUNCIL_VOTE_MAX_MINUTES} minutos`).default(3),
});
export type CouncilVoteInput = z.input<typeof councilVoteSchema>;
export const councilExtendSchema = z.object({ minutes: z.coerce.number().int().min(1).max(10).default(1) });
export const councilCastSchema = z.object({ choice: z.string().trim().min(1).max(40) });
export const councilJoinSchema = z.object({ code: z.string().trim().min(4, 'Revisá el código').max(16, 'Revisá el código') });

/** El código que se ve en la pantalla de la mesa: 6 letras, sin las que se confunden (I, O). */
export const COUNCIL_SESSION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** «k7p-2qm», «K7P 2QM» → «K7P2QM». */
export const normalizeCouncilCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const isPersonalCouncilCode = (s: string) => /^\d{6}$/.test(normalizeCouncilCode(s));
