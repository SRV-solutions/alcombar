/**
 * Paleta de colores del cronograma y del calendario, como la de la planilla del Grupo: cada momento (o sábado) se
 * pinta con uno de estos. Se guarda la clave, no el color, así se ve bien también en modo oscuro.
 */
import { z } from 'zod';

export const MOMENT_COLORS = [
  { key: 'verde', label: 'Verde', fill: '#d9ead3', strong: '#6aa84f' },
  { key: 'celeste', label: 'Celeste', fill: '#cfe2f3', strong: '#3d85c6' },
  { key: 'azul', label: 'Azul', fill: '#a4c2f4', strong: '#3c78d8' },
  { key: 'lila', label: 'Lila', fill: '#d9d2e9', strong: '#8e7cc3' },
  { key: 'rosa', label: 'Rosa', fill: '#ead1dc', strong: '#c27ba0' },
  { key: 'fucsia', label: 'Fucsia', fill: '#f6c6f0', strong: '#c929b8' },
  { key: 'rojo', label: 'Rojo', fill: '#f4cccc', strong: '#cc0000' },
  { key: 'naranja', label: 'Naranja', fill: '#fce5cd', strong: '#e69138' },
  { key: 'amarillo', label: 'Amarillo', fill: '#fff2cc', strong: '#f1c232' },
  { key: 'gris', label: 'Gris', fill: '#efefef', strong: '#999999' },
] as const;
export type MomentColor = (typeof MOMENT_COLORS)[number]['key'];
export const MOMENT_COLOR_KEYS = MOMENT_COLORS.map((c) => c.key) as [MomentColor, ...MomentColor[]];
export const momentColorInfo = (key: string | null | undefined) => MOMENT_COLORS.find((c) => c.key === key) ?? null;

/** Color opcional: vacío o desconocido → sin color. */
export const optMomentColor = z
  .union([z.literal(''), z.enum(MOMENT_COLOR_KEYS)])
  .nullish()
  .transform((v) => (v ? v : null));

/** Para comparar nombres de momentos: sin acentos, mayúsculas ni espacios de más. */
export const foldMomentTitle = (s: string | null | undefined) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
