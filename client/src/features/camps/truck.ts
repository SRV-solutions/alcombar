import { useQuery } from '@tanstack/react-query';
import { TRUCK_STAGES, truckExpected, truckLineState, type TruckStage } from '@shared';
import { api } from '../../lib/api';

export interface TruckLine {
  id: string;
  itemId: string | null;
  name: string;
  quantity: number;
  ownerUnitId: string | null;
  owner: { code: string; name: string } | null;
  notes: string | null;
}
export interface TruckCount {
  lineId: string;
  count: number;
  broken: number;
  notes: string | null;
  checkedBy: string | null;
  checkedAt: string;
}
export interface TruckCheck {
  stage: TruckStage;
  startedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  notes: string | null;
  counts: TruckCount[];
}
export interface TruckData {
  camp: { id: string; name: string; startDate: string; endDate: string; ownerUnitId: string | null };
  lines: TruckLine[];
  checks: TruckCheck[];
  team: { id: string; firstName: string; lastName: string; totem: string | null }[];
  canAssign: boolean;
  canWork: boolean;
  assigned: boolean;
  canSeeCamp: boolean;
}
export type LineState = ReturnType<typeof truckLineState>;

export const truckKey = (campId: string) => ['camp-truck', campId];
export const useTruck = (campId: string, poll = false) =>
  useQuery({ queryKey: truckKey(campId), queryFn: () => api.get<TruckData>(`/camps/${campId}/truck`), refetchInterval: poll ? 15_000 : false });

export const checkOf = (d: TruckData, stage: string) => d.checks.find((c) => c.stage === stage)!;
export const countOf = (d: TruckData, stage: string, lineId: string) => checkOf(d, stage)?.counts.find((c) => c.lineId === lineId) ?? null;
/** Cuántas tienen que estar de una cosa en un control (después de salir, las que salieron). */
export const expectedOf = (d: TruckData, stage: string, line: TruckLine) => truckExpected(stage, line.quantity, countOf(d, 'salida', line.id)?.count);
export const lineStateOf = (d: TruckData, stage: string, line: TruckLine): LineState => truckLineState(expectedOf(d, stage, line), countOf(d, stage, line.id));

export interface StageSummary {
  checked: number;
  total: number;
  missing: { line: TruckLine; n: number }[];
  broken: { line: TruckLine; n: number }[];
  extra: { line: TruckLine; n: number }[];
  closed: boolean;
  started: boolean;
}
export function stageSummary(d: TruckData, stage: string): StageSummary {
  const k = checkOf(d, stage);
  const out: StageSummary = { checked: 0, total: d.lines.length, missing: [], broken: [], extra: [], closed: !!k?.closedAt, started: !!k?.counts.length };
  for (const l of d.lines) {
    const c = countOf(d, stage, l.id);
    if (!c) continue;
    out.checked++;
    const exp = expectedOf(d, stage, l);
    if (c.count < exp) out.missing.push({ line: l, n: exp - c.count });
    if (c.count > exp) out.extra.push({ line: l, n: c.count - exp });
    if (c.broken) out.broken.push({ line: l, n: c.broken });
  }
  return out;
}
export const stageLabel = (stage: string) => TRUCK_STAGES.find((s) => s.key === stage)?.label ?? stage;

export const STATE_TONE: Record<LineState, 'neutral' | 'ok' | 'danger' | 'warn' | 'info'> = { pendiente: 'neutral', ok: 'ok', falta: 'danger', rota: 'warn', sobra: 'info' };
