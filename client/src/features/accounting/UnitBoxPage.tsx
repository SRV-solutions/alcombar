import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { HandCoins, Plus, Wallet } from 'lucide-react';
import { formatDate, formatMoney, programFundDeliverSchema, todayIso } from '@shared';
import { api, ApiError, qs } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, UnitBadge } from '../../components/ui';
import type { UnitRef } from '../../lib/types';
import type { UnitForecast } from '../camps/types';
import { campDates } from '../camps/CampsPage';
import { Money, MovementDialog, MovementsMini, Stat, useAccounts, useRefreshTreasury } from './common';
import type { MovementRow } from './types';

interface FundRow {
  cuotas: number;
  accrued: number;
  delivered: number;
  pending: number;
}
interface UnitBoxResponse {
  year: number;
  units: (UnitRef & { code: string })[];
  groupWide: boolean;
  canDeliver: boolean;
  fundTable: { share: number; hasPlan: boolean; rows: ({ unit: UnitRef & { code: string } } & FundRow)[] } | null;
  box:
    | (UnitForecast & {
        unit: UnitRef & { code: string };
        managers: string[];
        recent: MovementRow[];
        canRecord: boolean;
        canCreateAccount: boolean;
      })
    | null;
}
const money = (n: number) => formatMoney(n).replace(/,00$/, '');
const cuotas = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });

/**
 * Caja de la unidad: la plata de la unidad (sus cuentas y quién la tiene), el fondo de programa del año (lo que le
 * corresponde por las cuotas pagadas, lo que el Grupo ya le entregó y lo que falta), los campamentos que paga el fondo
 * y si alcanza. La ven todos los educadores de la unidad; la manejan el Jefe de Unidad y quien lleva sus finanzas.
 */
export function UnitBoxPage() {
  const thisYear = new Date().getFullYear();
  // ?anio= y ?unidad= abren directo un año y una unidad (por ejemplo, desde un campamento)
  const [params] = useSearchParams();
  const [year, setYear] = useState(Number(params.get('anio')) || thisYear);
  const [unitId, setUnitId] = useState(params.get('unidad') ?? '');
  const q = useQuery({ queryKey: ['unit-box', unitId, year], queryFn: () => api.get<UnitBoxResponse>(`/accounting/unit-box${qs({ unitId, year })}`) });
  const [mov, setMov] = useState<'ingreso' | 'egreso' | null>(null);
  const [deliver, setDeliver] = useState<{ unit: UnitRef; pending: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const refresh = useRefreshTreasury();
  // Con una sola unidad (un educador), se abre directo la suya
  useEffect(() => {
    if (!unitId && q.data && !q.data.groupWide && q.data.units.length === 1) setUnitId(q.data.units[0].id);
  }, [q.data, unitId]);
  const d = q.data;
  const box = d?.box ?? null;
  const reload = async () => {
    await Promise.all([q.refetch(), refresh()]);
  };
  const createBox = async () => {
    if (!box) return;
    setCreating(true);
    try {
      await api.post('/accounting/accounts', { name: `Caja ${box.unit.name}`, type: 'efectivo', unitId: box.unit.id, initialBalance: 0, active: true });
      toast.ok('Caja creada');
      await reload();
    } catch (e) {
      toast.error(e);
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Caja de la unidad"
        sub="La plata de cada unidad: lo que tiene, el fondo de programa que le corresponde por las cuotas, los campamentos que paga y si alcanza."
      />
      <div className="toolbar">
        {d && (d.groupWide || d.units.length > 1) ? (
          <Select value={unitId} onChange={(e) => setUnitId(e.target.value)} aria-label="Unidad" id="unit-box-unit">
            <option value="">{d.groupWide ? 'Todas las unidades' : 'Elegí la unidad'}</option>
            {d.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        ) : null}
        <Select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Año" style={{ width: 'auto' }}>
          {[...new Set([thisYear + 1, thisYear, thisYear - 1, year])].sort((a, b) => b - a).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
      </div>

      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !d ? null : (
        <div className="stack">
          {d.fundTable && !box ? <FundTable d={d} onPick={setUnitId} onDeliver={setDeliver} /> : null}

          {box ? (
            <>
              <div className="acc-stats">
                <Stat label="Saldo de la caja" value={money(box.balance)} hint={box.accounts.length ? `${box.accounts.length === 1 ? '1 cuenta' : `${box.accounts.length} cuentas`}` : 'Todavía no tiene caja'} />
                <Stat
                  label={`Fondo ${box.year}: falta recibir`}
                  value={money(Math.max(0, box.fund.pending))}
                  hint={box.fund.share ? `Le corresponde ${money(box.fund.accrued)} · recibió ${money(box.fund.delivered)}` : 'Falta el monto para programa en el plan'}
                  tone={box.fund.pending > 0 ? 'warn' : undefined}
                />
                <Stat label="Falta gastar en campamentos" value={money(box.committed)} hint={`${box.camps.length} ${box.camps.length === 1 ? 'campamento' : 'campamentos'} que paga el fondo`} />
                <Stat
                  label={box.available >= 0 ? 'Queda' : 'Falta'}
                  value={money(Math.abs(box.available))}
                  hint="Saldo + lo que falta recibir − lo que falta gastar"
                  tone={box.available >= 0 ? 'ok' : 'danger'}
                />
              </div>

              <div className="grid grid-2" style={{ alignItems: 'start' }}>
                <Card title="Cuentas de la unidad">
                  {!box.accounts.length ? (
                    <Empty icon={<Wallet />}>
                      {box.unit.name} todavía no tiene caja en la app.
                      {box.canCreateAccount ? (
                        <div className="mt">
                          <Button size="sm" loading={creating} onClick={() => void createBox()} id="btn-create-box">
                            <Plus /> Crear la caja de la unidad
                          </Button>
                        </div>
                      ) : null}
                    </Empty>
                  ) : (
                    <ul className="box-accounts">
                      {box.accounts.map((a) => (
                        <li key={a.id} className={a.active ? '' : 'muted'}>
                          <span>
                            <strong>{a.name}</strong>
                            {a.holder ? <span className="muted"> · la tiene {a.holder}</span> : null}
                            {!a.active ? <Badge>Inactiva</Badge> : null}
                          </span>
                          <Money value={a.balance} strong />
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="muted" style={{ marginBottom: 0 }}>
                    {box.managers.length ? `La lleva ${box.managers.join(' y ')} (Finanzas de la unidad).` : 'Nadie tiene todavía el rol «Finanzas de la unidad» en esta unidad.'} También la
                    maneja el Jefe o la Jefa de Unidad; el resto de los educadores la ve.
                  </p>
                </Card>

                <Card title={`Fondo de programa ${box.year}`}>
                  {!box.fund.hasPlan || !box.fund.share ? (
                    <div className="alert alert-warn">
                      Falta que Tesorería cargue en el <Link to="/contabilidad/cuotas">plan de cuotas {box.year}</Link> cuánto de cada cuota va al programa de la unidad.
                    </div>
                  ) : null}
                  <dl className="dl">
                    <dt>De cada cuota</dt>
                    <dd>{box.fund.share ? `${money(box.fund.share)} de ${money(box.fund.monthly)}` : '—'}</dd>
                    <dt>Cuotas pagadas</dt>
                    <dd>{cuotas(box.fund.cuotas)}</dd>
                    <dt>Le corresponde</dt>
                    <dd>{money(box.fund.accrued)}</dd>
                    <dt>Ya recibió</dt>
                    <dd>{money(box.fund.delivered)}</dd>
                    <dt>Falta recibir</dt>
                    <dd>
                      <strong>{money(Math.max(0, box.fund.pending))}</strong>
                      {d.canDeliver && box.fund.pending > 0 ? (
                        <Button size="sm" variant="secondary" style={{ marginLeft: 10 }} onClick={() => setDeliver({ unit: box.unit, pending: box.fund.pending })}>
                          <HandCoins /> Entregar
                        </Button>
                      ) : null}
                    </dd>
                  </dl>
                  <p className="muted" style={{ marginBottom: 0 }}>
                    Sale de las cuotas que Secretaría registra en la app: por cada cuota pagada de un chico de la unidad, le corresponde el monto para programa (una cuota pagada en
                    parte suma en proporción).
                  </p>
                </Card>
              </div>

              <Card title="Campamentos que paga el fondo" bodyClass="table-wrap">
                {!box.camps.length ? (
                  <Empty>Ningún campamento de la unidad está marcado «Lo paga el fondo de programa» (se marca al crearlo o editarlo).</Empty>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Campamento</th>
                        <th className="num">Presupuesto</th>
                        <th className="num">Gastado</th>
                        <th className="num">Falta gastar</th>
                      </tr>
                    </thead>
                    <tbody>
                      {box.camps.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <Link to={`/campamentos/${c.id}?tab=presupuesto`}>{c.name}</Link>
                            <div className="muted">{campDates(c.startDate, c.endDate)}</div>
                          </td>
                          <td className="num">{c.planned ? <Money value={c.planned} /> : <span className="bud-warn">Sin presupuesto</span>}</td>
                          <td className="num">
                            <Money value={c.spent} />
                          </td>
                          <td className="num">
                            <Money value={c.remaining} strong />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>

              <Card
                title="Últimos movimientos"
                actions={
                  box.canRecord && box.accounts.length ? (
                    <div className="row no-print">
                      <Button size="sm" onClick={() => setMov('egreso')}>
                        <Plus /> Registrar gasto
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setMov('ingreso')}>
                        <Plus /> Registrar ingreso
                      </Button>
                    </div>
                  ) : null
                }
              >
                <MovementsMini rows={box.recent} />
                <p className="muted" style={{ marginBottom: 0 }}>
                  Todos los movimientos, con filtros y para exportar, en <Link to="/contabilidad">Contabilidad</Link>.
                </p>
              </Card>
            </>
          ) : !d.fundTable ? (
            <Empty>Elegí la unidad.</Empty>
          ) : null}
        </div>
      )}
      {mov && box ? (
        <MovementDialog
          defaults={{ kind: mov, accountId: box.accounts.find((a) => a.active)?.id ?? box.accounts[0]?.id }}
          onClose={() => {
            setMov(null);
            void q.refetch();
          }}
        />
      ) : null}
      {deliver && d ? <DeliverDialog unit={deliver.unit} pending={deliver.pending} year={d.year} onClose={() => setDeliver(null)} onDone={reload} /> : null}
    </>
  );
}

/** Para quien lleva las cuentas del Grupo: el fondo de programa de todas las unidades. */
function FundTable({ d, onPick, onDeliver }: { d: UnitBoxResponse; onPick: (id: string) => void; onDeliver: (x: { unit: UnitRef; pending: number }) => void }) {
  const t = d.fundTable!;
  const total = (k: keyof FundRow) => t.rows.reduce((s, r) => s + r[k], 0);
  return (
    <Card title={`Fondo de programa ${d.year}`} bodyClass="table-wrap">
      {!t.hasPlan || !t.share ? (
        <div className="alert alert-warn" style={{ margin: 12 }}>
          Falta cargar en el <Link to="/contabilidad/cuotas">plan de cuotas {d.year}</Link> cuánto de cada cuota va al programa de la unidad. Hasta entonces, no le corresponde
          nada a ninguna.
        </div>
      ) : (
        <p className="muted" style={{ margin: '12px 16px 0' }}>
          De cada cuota pagada, {money(t.share)} van al programa de la unidad del chico.
        </p>
      )}
      <table className="table" id="fund-table">
        <thead>
          <tr>
            <th>Unidad</th>
            <th className="num">Cuotas pagadas</th>
            <th className="num">Le corresponde</th>
            <th className="num">Entregado</th>
            <th className="num">Falta entregar</th>
            <th className="no-print" />
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => (
            <tr key={r.unit.id}>
              <td>
                <button type="button" className="link-btn" onClick={() => onPick(r.unit.id)} title="Ver la caja de la unidad">
                  <UnitBadge unit={r.unit} />
                </button>
              </td>
              <td className="num">{cuotas(r.cuotas)}</td>
              <td className="num">
                <Money value={r.accrued} />
              </td>
              <td className="num">
                <Money value={r.delivered} />
              </td>
              <td className="num">
                <Money value={Math.max(0, r.pending)} strong />
              </td>
              <td className="num no-print">
                {d.canDeliver && r.pending > 0 ? (
                  <Button size="sm" variant="secondary" onClick={() => onDeliver({ unit: r.unit, pending: r.pending })}>
                    <HandCoins /> Entregar
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <strong>Total</strong>
            </td>
            <td className="num">{cuotas(total('cuotas'))}</td>
            <td className="num">
              <Money value={total('accrued')} strong />
            </td>
            <td className="num">
              <Money value={total('delivered')} strong />
            </td>
            <td className="num">
              <Money value={Math.max(0, total('pending'))} strong />
            </td>
            <td className="no-print" />
          </tr>
        </tbody>
      </table>
    </Card>
  );
}

/** Entregar el fondo: de una cuenta del Grupo a la caja de la unidad. */
function DeliverDialog({ unit, pending, year, onClose, onDone }: { unit: UnitRef; pending: number; year: number; onClose: () => void; onDone: () => Promise<void> }) {
  const toast = useToast();
  const accounts = useAccounts();
  const groupAccounts = (accounts.data ?? []).filter((a) => !a.unitId && a.active);
  const unitAccounts = (accounts.data ?? []).filter((a) => a.unitId === unit.id && a.active);
  const [v, setV] = useState({ fromAccountId: '', toAccountId: '', amount: String(Math.max(0, pending)), date: todayIso() });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setV((p) => ({ ...p, fromAccountId: p.fromAccountId || groupAccounts[0]?.id || '', toAccountId: p.toAccountId || unitAccounts[0]?.id || '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts.data]);
  const save = async () => {
    const payload = { unitId: unit.id, year, ...v, amount: Number(v.amount || 0) };
    const check = programFundDeliverSchema.safeParse(payload);
    if (!check.success) {
      setErrors(Object.fromEntries(check.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setBusy(true);
    try {
      await api.post('/accounting/program-fund/deliver', payload);
      toast.ok(`Fondo entregado a ${unit.name}`);
      await onDone();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.details) setErrors(e.details);
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Entregar el fondo de programa · ${unit.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={busy} onClick={save} disabled={!unitAccounts.length || !groupAccounts.length}>
            <HandCoins /> Entregar
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <p className="full" style={{ margin: 0 }}>
          Se registra como una transferencia de la cuenta del Grupo a la caja de la unidad, marcada como fondo de programa {year}. Falta entregar {money(Math.max(0, pending))}.
        </p>
        {!unitAccounts.length ? <div className="alert alert-warn full">{unit.name} todavía no tiene caja en la app: creala desde «Caja de la unidad».</div> : null}
        <Field label="Sale de (cuenta del Grupo)" error={errors.fromAccountId}>
          <Select value={v.fromAccountId} onChange={(e) => setV({ ...v, fromAccountId: e.target.value })}>
            {groupAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.balance !== null ? ` (${money(a.balance)})` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Entra a (caja de la unidad)" error={errors.toAccountId}>
          <Select value={v.toAccountId} onChange={(e) => setV({ ...v, toAccountId: e.target.value })}>
            {unitAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Monto" error={errors.amount}>
          <Input type="number" min="0" step="0.01" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
        </Field>
        <Field label="Fecha" error={errors.date} hint={formatDate(v.date)}>
          <Input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}
