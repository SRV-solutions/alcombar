import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ClipboardPaste, Copy, Pencil, Plus, Printer, Trash2, Truck, UserCog } from 'lucide-react';
import { parseTruckSheet, TRUCK_STAGES, type TruckStage } from '@shared';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { adultName, useAdults, useUnits } from '../../lib/queries';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Checkbox, ConfirmButton, Empty, ErrorBox, Field, Input, Loading, Modal, Select, Textarea } from '../../components/ui';
import type { Item } from '../inventory/types';
import { campDates } from './CampsPage';
import { countOf, expectedOf, lineStateOf, STATE_TONE, stageSummary, truckKey, useTruck, type TruckData, type TruckLine } from './truck';

/** El camión del campamento: quién está a cargo, los cuatro controles y la lista. Va en la pestaña Camión y en su propia página. */
export function CampTruckPanel({ campId }: { campId: string }) {
  const q = useTruck(campId);
  const [dialog, setDialog] = useState<null | { kind: 'line'; line?: TruckLine } | { kind: 'paste' } | { kind: 'copy' } | { kind: 'team' }>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const units = d.lines.reduce((s, l) => s + l.quantity, 0);
  // En cada cosa se muestran solo los controles que ya empezaron
  const started = TRUCK_STAGES.filter((s) => d.checks.find((k) => k.stage === s.key)?.counts.length);
  const close = () => setDialog(null);
  return (
    <>
      <div className="stack no-print" id="truck-panel">
        <Card title="Controles del camión">
          {!d.lines.length ? (
            <p className="muted" style={{ margin: 0 }}>
              Primero armá la lista de lo que va en el camión (acá abajo). Después, al cargar y al descargar, se controla cosa por cosa desde el celular.
            </p>
          ) : (
            <div className="truck-stages">
              {TRUCK_STAGES.map((s) => (
                <StageTile key={s.key} d={d} stage={s.key} />
              ))}
            </div>
          )}
          <ReturnResult d={d} />
        </Card>

        <Card
          title={
            <h2>
              Lo que va en el camión{' '}
              {d.lines.length ? (
                <span className="muted small" style={{ fontWeight: 400 }}>
                  · {d.lines.length === 1 ? '1 cosa' : `${d.lines.length} cosas`}, {units} en total
                </span>
              ) : null}
            </h2>
          }
          actions={
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {d.canWork ? (
                <>
                  <Button size="sm" id="btn-truck-add" onClick={() => setDialog({ kind: 'line' })}>
                    <Plus /> Agregar
                  </Button>
                  <Button size="sm" variant="secondary" id="btn-truck-paste" onClick={() => setDialog({ kind: 'paste' })} title="Pegar una lista de una planilla o un mensaje">
                    <ClipboardPaste /> Pegar lista
                  </Button>
                  <Button size="sm" variant="secondary" id="btn-truck-copy" onClick={() => setDialog({ kind: 'copy' })} title="Traer la lista de otro campamento">
                    <Copy /> Copiar de otro
                  </Button>
                </>
              ) : null}
              {d.lines.length ? (
                <Button size="sm" variant="secondary" onClick={() => window.print()} title="Planilla en papel para controlar sin celular">
                  <Printer /> Imprimir
                </Button>
              ) : null}
            </div>
          }
        >
          {!d.lines.length ? (
            <Empty icon={<Truck />}>
              {d.canWork ? 'Todavía no hay nada en la lista. Agregá mesas, tablones, caballetes… a mano, del inventario, pegando una lista o copiando la de otro campamento.' : 'Todavía no hay lista del camión.'}
            </Empty>
          ) : (
            <div className="truck-lines">
              {d.lines.map((l) => (
                <LineRow key={l.id} d={d} line={l} stages={started} onEdit={() => setDialog({ kind: 'line', line: l })} />
              ))}
            </div>
          )}
        </Card>

        <Card
          title="A cargo del camión"
          actions={
            d.canAssign ? (
              <Button size="sm" variant="secondary" id="btn-truck-team" onClick={() => setDialog({ kind: 'team' })}>
                <UserCog /> Elegir
              </Button>
            ) : null
          }
        >
          {d.team.length ? (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {d.team.map((t) => (
                <Badge key={t.id} tone="info">
                  {adultName(t)}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="muted" style={{ margin: 0 }}>Nadie todavía.</p>
          )}
          <p className="muted small" style={{ margin: '8px 0 0' }}>
            Los que pone Jefatura pueden armar la lista y hacer los controles, aunque no sean de la unidad que organiza. También pueden Jefatura, Intendencia y quien arma este
            campamento.
          </p>
        </Card>
      </div>
      <TruckPrint d={d} />
      {dialog?.kind === 'line' ? <LineDialog d={d} line={dialog.line} onClose={close} /> : null}
      {dialog?.kind === 'paste' ? <PasteDialog d={d} onClose={close} /> : null}
      {dialog?.kind === 'copy' ? <CopyDialog d={d} onClose={close} /> : null}
      {dialog?.kind === 'team' ? <TeamDialog d={d} onClose={close} /> : null}
    </>
  );
}

function StageTile({ d, stage }: { d: TruckData; stage: TruckStage }) {
  const info = TRUCK_STAGES.find((s) => s.key === stage)!;
  const s = stageSummary(d, stage);
  const k = d.checks.find((c) => c.stage === stage)!;
  const problems = s.missing.length + s.broken.length;
  const status = s.closed ? (problems ? 'Cerrado con problemas' : 'Cerrado: todo bien') : s.started ? `En curso: ${s.checked} de ${s.total}` : 'Sin empezar';
  const tone = s.closed ? (problems ? 'danger' : 'ok') : s.started ? 'warn' : 'neutral';
  return (
    <Link to={`/campamentos/${d.camp.id}/camion/${stage}`} className={`truck-stage ${tone}`} id={`truck-stage-${stage}`}>
      <div className="ts-head">
        <strong>{info.label}</strong>
        {stage === 'llegada' ? <span className="muted small">(si quieren)</span> : null}
      </div>
      <div className="ts-bar" aria-hidden>
        <span style={{ width: `${s.total ? (100 * s.checked) / s.total : 0}%` }} />
      </div>
      <Badge tone={tone}>{status}</Badge>
      {s.missing.length ? <div className="small danger-text">Faltan: {s.missing.map((m) => `${m.n} ${m.line.name}`).join(', ')}</div> : null}
      {s.broken.length ? <div className="small warn-text">Rotas: {s.broken.map((m) => `${m.n} ${m.line.name}`).join(', ')}</div> : null}
      {s.closed && k.closedBy ? <div className="muted small">Cerró {k.closedBy}</div> : null}
      <span className="ts-go">{s.closed ? 'Ver' : d.canWork ? (s.started ? 'Seguir controlando' : 'Controlar') : 'Ver'} →</span>
    </Link>
  );
}

/** Al volver: qué no volvió o volvió roto, comparado con lo que salió. */
function ReturnResult({ d }: { d: TruckData }) {
  const v = stageSummary(d, 'vuelta');
  if (!v.started) return null;
  const done = v.closed && v.checked === v.total;
  if (!v.missing.length && !v.broken.length)
    return done ? <p className="truck-result ok">Volvió todo lo que salió.</p> : null;
  return (
    <div className="truck-result bad">
      <strong>Al volver al Grupo</strong>
      <ul>
        {v.missing.map((m) => (
          <li key={`f${m.line.id}`}>
            {m.line.name}: {m.n === 1 ? 'falta 1' : `faltan ${m.n}`}
            {m.line.owner ? ` (de ${m.line.owner.code})` : ''}
          </li>
        ))}
        {v.broken.map((m) => (
          <li key={`r${m.line.id}`}>
            {m.line.name}: {m.n === 1 ? 'volvió 1 rota' : `volvieron ${m.n} rotas`}
            {countOf(d, 'vuelta', m.line.id)?.notes ? ` — ${countOf(d, 'vuelta', m.line.id)!.notes}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LineRow({ d, line, stages, onEdit }: { d: TruckData; line: TruckLine; stages: readonly (typeof TRUCK_STAGES)[number][]; onEdit: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const counted = d.checks.some((k) => k.counts.some((c) => c.lineId === line.id));
  return (
    <div className="truck-line">
      <div className="tl-main">
        <span className="tl-qty">{line.quantity}</span>
        <span className="tl-name">
          {line.name}
          {line.owner ? (
            <span className="muted small" title={line.owner.name}>
              {' '}
              · de {line.owner.code}
            </span>
          ) : null}
          {line.notes ? <span className="muted small tl-notes">{line.notes}</span> : null}
        </span>
      </div>
      <div className="tl-stages">
        {stages.map((s) => {
          const c = countOf(d, s.key, line.id);
          const st = lineStateOf(d, s.key, line);
          return (
            <span key={s.key} className={`tl-chip ${STATE_TONE[st]}`} title={`${s.label}: ${c ? `${c.count} de ${expectedOf(d, s.key, line)}${c.broken ? `, ${c.broken} rotas` : ''}` : 'sin controlar'}`}>
              <span className="tl-chip-k">{s.short}</span> {c ? `${c.count}/${expectedOf(d, s.key, line)}` : '—'}
              {c?.broken ? <span className="tl-broken">·{c.broken}✗</span> : null}
            </span>
          );
        })}
      </div>
      {d.canWork ? (
        <div className="tl-actions">
          <Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Editar ${line.name}`}>
            <Pencil />
          </Button>
          <ConfirmButton
            size="sm"
            variant="ghost"
            title="Quitar de la lista"
            message={counted ? `¿Quitar «${line.name}»? También se borra lo que ya se contó de esto en los controles.` : `¿Quitar «${line.name}» de la lista del camión?`}
            confirmLabel="Quitar"
            onConfirm={async () => {
              try {
                await api.del(`/camps/${d.camp.id}/truck/lines/${line.id}`);
                await qc.invalidateQueries({ queryKey: truckKey(d.camp.id) });
              } catch (e) {
                toast.error(e);
              }
            }}
          >
            <Trash2 />
          </ConfirmButton>
        </div>
      ) : null}
    </div>
  );
}

// ---------------- Diálogos ----------------
function LineDialog({ d, line, onClose }: { d: TruckData; line?: TruckLine; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();
  const units = useUnits();
  const showInv = !line && can('inventory', 'view');
  const inv = useQuery({ queryKey: ['inventory', 'items', 'truck'], queryFn: () => api.get<Item[]>('/inventory/items'), enabled: showInv });
  const [f, setF] = useState({ name: line?.name ?? '', quantity: String(line?.quantity ?? 1), ownerUnitId: line?.ownerUnitId ?? '', notes: line?.notes ?? '', itemId: line?.itemId ?? '' });
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string>>({});
  const items = useMemo(() => {
    const t = find.trim().toLowerCase();
    return (inv.data ?? []).filter((i) => !t || i.name.toLowerCase().includes(t) || (i.category?.name ?? '').toLowerCase().includes(t)).slice(0, 80);
  }, [inv.data, find]);
  const save = async (again: boolean) => {
    const body = { name: f.name.trim(), quantity: f.quantity, ownerUnitId: f.ownerUnitId || null, notes: f.notes.trim() || null, itemId: f.itemId || null };
    setBusy(true);
    setErr({});
    try {
      if (line) await api.put(`/camps/${d.camp.id}/truck/lines/${line.id}`, body);
      else await api.post(`/camps/${d.camp.id}/truck/lines`, { lines: [body] });
      await qc.invalidateQueries({ queryKey: truckKey(d.camp.id) });
      if (again) {
        toast.ok(`«${body.name}» agregado`);
        setF({ name: '', quantity: '1', ownerUnitId: f.ownerUnitId, notes: '', itemId: '' });
        setFind('');
        (document.getElementById('truck-line-name') as HTMLInputElement | null)?.focus();
      } else onClose();
    } catch (e) {
      if (e instanceof ApiError && e.details && Object.keys(e.details).length)
        setErr(Object.fromEntries(Object.entries(e.details).map(([k, v]) => [k.replace(/^lines\.0\./, ''), v])));
      else toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={line ? `Editar «${line.name}»` : 'Agregar al camión'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          {!line ? (
            <Button variant="secondary" loading={busy} disabled={!f.name.trim()} onClick={() => save(true)}>
              Guardar y otra
            </Button>
          ) : null}
          <Button loading={busy} disabled={!f.name.trim()} onClick={() => save(false)} id="btn-truck-line-save">
            Guardar
          </Button>
        </>
      }
    >
      <div className="form-grid">
        {showInv && (inv.data?.length ?? 0) > 0 ? (
          <Field label="Del inventario del Grupo" hint="Elegí una cosa del inventario o escribila abajo" full>
            <Input placeholder="Buscar en el inventario…" value={find} onChange={(e) => setFind(e.target.value)} />
            <Select
              value={f.itemId}
              onChange={(e) => {
                const it = inv.data!.find((i) => i.id === e.target.value);
                setF((x) => (it ? { ...x, itemId: it.id, name: it.name, quantity: String(it.quantity), ownerUnitId: it.unitId ?? '' } : { ...x, itemId: '' }));
              }}
              style={{ marginTop: 6 }}
            >
              <option value="">— Escrita a mano —</option>
              {items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.quantity}){i.unit ? ` · ${i.unit.code}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Qué es" required error={err.name} full>
          <Input id="truck-line-name" autoFocus value={f.name} maxLength={160} placeholder="Tablones, caballetes, mesas plegables…" onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} />
        </Field>
        <Field label="Cuántas van" required error={err.quantity}>
          <Input type="number" inputMode="numeric" min={0} max={9999} value={f.quantity} onChange={(e) => setF((x) => ({ ...x, quantity: e.target.value }))} />
        </Field>
        <Field label="De quién es" error={err.ownerUnitId}>
          <Select value={f.ownerUnitId} onChange={(e) => setF((x) => ({ ...x, ownerUnitId: e.target.value }))}>
            <option value="">Del Grupo</option>
            {(units.data ?? [])
              .filter((u) => u.active)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} · {u.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Nota" error={err.notes} full>
          <Input value={f.notes} maxLength={300} placeholder="Ej.: las plegables, van atadas de a 5" onChange={(e) => setF((x) => ({ ...x, notes: e.target.value }))} />
        </Field>
      </div>
    </Modal>
  );
}

function PasteDialog({ d, onClose }: { d: TruckData; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => parseTruckSheet(text).slice(0, 300), [text]);
  return (
    <Modal
      title="Pegar una lista"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={busy}
            disabled={!rows.length}
            onClick={async () => {
              setBusy(true);
              try {
                await api.post(`/camps/${d.camp.id}/truck/lines`, { lines: rows });
                await qc.invalidateQueries({ queryKey: truckKey(d.camp.id) });
                toast.ok(rows.length === 1 ? 'Se agregó 1 cosa' : `Se agregaron ${rows.length} cosas`);
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Agregar {rows.length || ''}
          </Button>
        </>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        Copiá las filas de la planilla (o un mensaje) y pegalas acá: una cosa por renglón, con la cantidad antes o después. Por ejemplo «20 tablones», «Caballetes x 8» o
        «Mesas: 4». Sin número, va 1.
      </p>
      <Textarea rows={8} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={'20 tablones\nCaballetes x 8\nMesas plegables: 4\nOlla grande'} />
      {rows.length ? (
        <div className="truck-paste-preview">
          {rows.map((r, i) => (
            <span key={i}>
              <strong>{r.quantity}</strong> {r.name}
            </span>
          ))}
        </div>
      ) : null}
    </Modal>
  );
}

function CopyDialog({ d, onClose }: { d: TruckData; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const src = useQuery({ queryKey: ['camp-truck-sources'], queryFn: () => api.get<{ id: string; name: string; startDate: string; lines: number }[]>('/camps/truck/sources') });
  const options = (src.data ?? []).filter((c) => c.id !== d.camp.id);
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="Copiar la lista de otro campamento"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={busy}
            disabled={!from}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.post<{ added: number; skipped: number }>(`/camps/${d.camp.id}/truck/copy`, { fromCampId: from });
                await qc.invalidateQueries({ queryKey: truckKey(d.camp.id) });
                toast.ok(`Se agregaron ${r.added}${r.skipped ? ` (${r.skipped} ya estaban)` : ''}`);
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Copiar
          </Button>
        </>
      }
    >
      {src.isLoading ? (
        <Loading />
      ) : !options.length ? (
        <Empty>No hay otro campamento con lista del camión todavía.</Empty>
      ) : (
        <Field label="Campamento" hint="Se copia la lista (sin lo contado). Lo que ya está acá con el mismo nombre no se repite." full>
          <Select value={from} onChange={(e) => setFrom(e.target.value)} autoFocus>
            <option value="">Elegí…</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {campDates(c.startDate, c.startDate)} · {c.lines} cosas
              </option>
            ))}
          </Select>
        </Field>
      )}
    </Modal>
  );
}

function TeamDialog({ d, onClose }: { d: TruckData; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const adults = useAdults();
  const [sel, setSel] = useState<string[]>(d.team.map((t) => t.id));
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => {
    const t = find.trim().toLowerCase();
    return (adults.data ?? [])
      .filter((a) => (a as { status?: string }).status !== 'baja' || sel.includes(a.id))
      .filter((a) => !t || adultName(a).toLowerCase().includes(t))
      .sort((a, b) => Number(sel.includes(b.id)) - Number(sel.includes(a.id)) || adultName(a).localeCompare(adultName(b)));
  }, [adults.data, find, sel]);
  return (
    <Modal
      title="A cargo del camión"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={busy}
            id="btn-truck-team-save"
            onClick={async () => {
              setBusy(true);
              try {
                await api.put(`/camps/${d.camp.id}/truck/team`, { adultIds: sel });
                await qc.invalidateQueries({ queryKey: truckKey(d.camp.id) });
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Guardar{sel.length ? ` (${sel.length})` : ''}
          </Button>
        </>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        Pueden armar la lista y hacer los controles al cargar y descargar. Lo ven en Inventario → Camión. No se les manda ningún aviso.
      </p>
      <Input placeholder="Buscar adulto…" value={find} onChange={(e) => setFind(e.target.value)} autoFocus />
      {adults.isLoading ? <Loading /> : null}
      <div className="truck-team-list">
        {list.map((a) => (
          <Checkbox
            key={a.id}
            label={adultName(a)}
            checked={sel.includes(a.id)}
            onChange={(e) => setSel((s) => (e.target.checked ? [...s, a.id] : s.filter((x) => x !== a.id)))}
          />
        ))}
      </div>
    </Modal>
  );
}

/** Planilla en papel: la lista con un casillero por control. */
function TruckPrint({ d }: { d: TruckData }) {
  if (!d.lines.length) return null;
  return (
    <div className="print-only truck-print">
      <h2>
        Camión · {d.camp.name} <small>({campDates(d.camp.startDate, d.camp.endDate)})</small>
      </h2>
      <table>
        <thead>
          <tr>
            <th>Qué</th>
            <th>Cant.</th>
            <th>De</th>
            {TRUCK_STAGES.map((s) => (
              <th key={s.key}>{s.label}</th>
            ))}
            <th>Notas</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.name}</td>
              <td className="num">{l.quantity}</td>
              <td>{l.owner?.code ?? 'Grupo'}</td>
              {TRUCK_STAGES.map((s) => {
                const c = countOf(d, s.key, l.id);
                return <td key={s.key} className="box">{c ? `${c.count}${c.broken ? ` (${c.broken} rotas)` : ''}` : ''}</td>;
              })}
              <td>{l.notes ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">A cargo: {d.team.map((t) => adultName(t)).join(', ') || '—'}</p>
    </div>
  );
}
