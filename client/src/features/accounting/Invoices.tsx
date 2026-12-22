import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { AlertTriangle, CheckCircle2, Clock, Copy, Download, FileText, Plug, Printer, RefreshCw, Upload, XCircle } from 'lucide-react';
import { formatDate, formatMoney, PAYMENT_METHOD_LABELS, type PaymentMethod } from '@shared';
import { api, ApiError } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Checkbox, ConfirmButton, ErrorBox, Field, Input, LinkButton, Loading, PageHeader, Select, Textarea } from '../../components/ui';
import { invoiceNumber, type InvoiceBrief, type InvoiceFull } from './types';
import './accounting.css';

const kindLabel = (i: { kind?: string; cbteType?: number }) => (i.kind === 'nota' || i.cbteType === 13 ? 'Nota de crédito C' : 'Factura C');
/** «la Factura C» / «la nota de crédito» (dentro de una frase). */
const theKind = (i: { kind?: string; cbteType?: number }) => (i.kind === 'nota' || i.cbteType === 13 ? 'la nota de crédito' : 'la Factura C');

/** Cómo está la factura de un cobro (en el recibo y al terminar de cobrar). */
export function InvoiceStatus({ invoices, canRetry, onChanged }: { invoices: InvoiceBrief[]; canRetry: boolean; onChanged?: () => void }) {
  if (!invoices.length) return null;
  return (
    <div className="invoice-status no-print" id="factura-estado">
      {invoices.map((inv) => (
        <InvoiceLine key={inv.id} inv={inv} canRetry={canRetry} onChanged={onChanged} />
      ))}
    </div>
  );
}

function InvoiceLine({ inv, canRetry, onChanged }: { inv: InvoiceBrief; canRetry: boolean; onChanged?: () => void }) {
  const toast = useToast();
  const [dni, setDni] = useState(inv.docNumber ?? '');
  const [busy, setBusy] = useState(false);
  const test = inv.environment === 'homologacion' ? (
    <Badge tone="warn">De prueba: no vale</Badge>
  ) : null;
  const retry = async (body: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await api.post<InvoiceBrief>(`/arca/invoices/${inv.id}/retry`, body);
      if (r.status === 'autorizada') toast.ok(`Listo: ${kindLabel(inv)} ${invoiceNumber(r.pointOfSale, r.number)}`);
      else toast.info(r.status === 'rechazada' ? 'ARCA no la aceptó: mirá el motivo' : 'ARCA sigue sin contestar: se vuelve a pedir sola');
      onChanged?.();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  if (inv.status === 'autorizada')
    return (
      <div className="invoice-line ok">
        <CheckCircle2 />
        <div className="invoice-line-text">
          <strong>
            {kindLabel(inv)} {invoiceNumber(inv.pointOfSale, inv.number)}
          </strong>{' '}
          · {formatMoney(inv.amount)} {inv.kind === 'nota' ? '(anula la factura)' : inv.docNumber ? `· DNI ${inv.docNumber}` : '· consumidor final'} {test}
        </div>
        <LinkButton to={`/contabilidad/facturas/${inv.id}`} variant="secondary" size="sm">
          <FileText /> Ver e imprimir
        </LinkButton>
      </div>
    );
  if (inv.status === 'anulada')
    return (
      <div className="invoice-line muted">
        <XCircle />
        <div className="invoice-line-text">La factura no se hizo: el cobro se anuló antes.</div>
      </div>
    );
  if (inv.status === 'rechazada')
    return (
      <div className="invoice-line bad">
        <AlertTriangle />
        <div className="invoice-line-text">
          <div>
            <strong>ARCA no aceptó {theKind(inv)}.</strong> {test}
          </div>
          <div className="muted">Motivo: {inv.message ?? 'sin detalle'}</div>
          {canRetry && inv.kind === 'factura' ? (
            <div className="invoice-retry">
              <Field label="DNI de quien paga" hint="Si está mal, corregilo. Si no lo sabés, dejalo vacío (consumidor final).">
                <Input value={dni} onChange={(e) => setDni(e.target.value)} inputMode="numeric" id="factura-dni-corregir" />
              </Field>
              <Button onClick={() => retry({ docNumber: dni })} loading={busy} id="factura-reintentar">
                <RefreshCw /> Volver a pedirla
              </Button>
            </div>
          ) : canRetry ? (
            <Button onClick={() => retry()} loading={busy} size="sm">
              <RefreshCw /> Volver a pedirla
            </Button>
          ) : null}
        </div>
      </div>
    );
  return (
    <div className="invoice-line wait">
      <Clock />
      <div className="invoice-line-text">
        <div>
          <strong>{theKind(inv).replace(/^la/, 'La')} todavía no salió:</strong> ARCA no contestó. La app la vuelve a pedir sola cada 10 minutos. {test}
        </div>
        {inv.message ? <div className="muted">{inv.message}</div> : null}
      </div>
      {canRetry ? (
        <Button variant="secondary" size="sm" onClick={() => retry()} loading={busy}>
          <RefreshCw /> Pedirla ahora
        </Button>
      ) : null}
    </div>
  );
}

/** La Factura C (o la nota de crédito) para ver e imprimir. */
export function InvoicePage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['arca', 'invoice', id], queryFn: () => api.get<InvoiceFull>(`/arca/invoices/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const inv = q.data!;
  const nota = inv.cbteType === 13;
  const title = nota ? 'NOTA DE CRÉDITO' : 'FACTURA';
  const code = nota ? '013' : '011';
  const back = inv.payment ? `/contabilidad/recibos/${inv.payment.id}` : '/contabilidad/arca';
  const ok = inv.status === 'autorizada';
  return (
    <>
      <PageHeader
        title={`${kindLabel(inv)} ${invoiceNumber(inv.pointOfSale, inv.number)}`}
        crumbs={inv.payment?.receiptNumber ? [{ to: back, label: `Recibo ${inv.payment.receiptNumber}` }] : []}
        actions={
          ok ? (
            <Button onClick={() => window.print()} id="factura-imprimir">
              <Printer /> Imprimir
            </Button>
          ) : null
        }
      />
      {!ok ? (
        <Card>
          <InvoiceStatus invoices={[inv]} canRetry={inv.canRetry} onChanged={() => q.refetch()} />
        </Card>
      ) : (
        <div className="invoice" id="factura">
          {inv.environment === 'homologacion' ? <div className="invoice-test">COMPROBANTE DE PRUEBA · SIN VALIDEZ FISCAL</div> : null}
          <div className="invoice-original">ORIGINAL</div>
          <div className="invoice-head">
            <div className="invoice-issuer">
              <div className="invoice-name">{inv.issuer.businessName}</div>
              <div>
                <span className="muted">Domicilio:</span> {inv.issuer.address}
              </div>
              <div>
                <span className="muted">Condición frente al IVA:</span> {inv.issuer.ivaCondition}
              </div>
            </div>
            <div className="invoice-letter">
              <span>C</span>
              <small>COD. {code}</small>
            </div>
            <div className="invoice-ids">
              <div className="invoice-title">{title}</div>
              <div>
                <span className="muted">Punto de venta:</span> {String(inv.pointOfSale).padStart(5, '0')} · <span className="muted">Comp. Nro:</span> {String(inv.number).padStart(8, '0')}
              </div>
              <div>
                <span className="muted">Fecha de emisión:</span> {formatDate(inv.date)}
              </div>
              <div>
                <span className="muted">CUIT:</span> {inv.issuer.cuit}
              </div>
              {inv.issuer.iibb ? (
                <div>
                  <span className="muted">Ingresos Brutos:</span> {inv.issuer.iibb}
                </div>
              ) : null}
              {inv.issuer.activityStart ? (
                <div>
                  <span className="muted">Inicio de actividades:</span> {formatDate(inv.issuer.activityStart)}
                </div>
              ) : null}
            </div>
          </div>
          <div className="invoice-band">
            <span>
              <span className="muted">Período facturado desde:</span> {formatDate(inv.serviceFrom)}
            </span>
            <span>
              <span className="muted">Hasta:</span> {formatDate(inv.serviceTo)}
            </span>
            <span>
              <span className="muted">Vto. para el pago:</span> {formatDate(inv.date)}
            </span>
          </div>
          <div className="invoice-band invoice-to">
            <span>
              <span className="muted">Apellido y nombre:</span> {inv.recipientName || 'Consumidor final'}
            </span>
            <span>
              <span className="muted">DNI:</span> {inv.docType === 96 ? inv.docNumber : '—'}
            </span>
            <span>
              <span className="muted">Condición frente al IVA:</span> Consumidor Final
            </span>
            <span>
              <span className="muted">Condición de venta:</span> Contado{inv.payment ? ` (${PAYMENT_METHOD_LABELS[inv.payment.method as PaymentMethod] ?? inv.payment.method})` : ''}
            </span>
          </div>
          {nota && inv.cancels ? (
            <div className="invoice-band">
              <span>
                <span className="muted">Comprobante asociado:</span> Factura C {invoiceNumber(inv.cancels.pointOfSale, inv.cancels.number)} del {formatDate(inv.cancels.date)}
              </span>
            </div>
          ) : null}
          <table className="table invoice-items">
            <thead>
              <tr>
                <th>Descripción</th>
                <th className="num">Cantidad</th>
                <th className="num">Precio unit.</th>
                <th className="num">Subtotal</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{inv.description}</td>
                <td className="num">1</td>
                <td className="num">{formatMoney(inv.amount)}</td>
                <td className="num">{formatMoney(inv.amount)}</td>
              </tr>
            </tbody>
          </table>
          <div className="invoice-total">
            <span>Importe total</span>
            <span>{formatMoney(inv.amount)}</span>
          </div>
          <div className="invoice-foot">
            {inv.qr ? <QRCodeSVG value={inv.qr} size={112} level="M" marginSize={1} bgColor="#ffffff" fgColor="#000000" /> : null}
            <div className="invoice-cae">
              <div className="invoice-arca">Comprobante autorizado por ARCA</div>
              <div>
                <span className="muted">CAE N°:</span> <strong>{inv.cae}</strong>
              </div>
              <div>
                <span className="muted">Fecha de vto. de CAE:</span> {inv.caeDue ? formatDate(inv.caeDue) : '—'}
              </div>
              {inv.payment?.receiptNumber ? <div className="muted">Recibo {inv.payment.receiptNumber}</div> : null}
            </div>
          </div>
        </div>
      )}
      <p className="muted no-print" style={{ textAlign: 'center' }}>
        <Link to={back}>Volver</Link>
      </p>
    </>
  );
}

// ===================================================================
// Configuración (Tesorería)
// ===================================================================
type Env = 'homologacion' | 'produccion';
interface CertInfo {
  subject: string;
  cuit: string | null;
  issuer: string;
  validFrom: string;
  validTo: string;
}
interface ArcaConfigView {
  enabled: boolean;
  environment: Env;
  cuit: string;
  businessName: string;
  address: string;
  ivaCondition: string;
  iibb: string;
  activityStart: string | null;
  pointOfSale: number | null;
  csr: string | null;
  hasKey: boolean;
  certificates: Record<Env, CertInfo | null>;
  lastTest: { environment: Env; ok: boolean; at: string; message: string; lastNumber: number | null } | null;
}
const ENV_LABEL: Record<Env, string> = { homologacion: 'de prueba (homologación)', produccion: 'real (producción)' };
const IVA_CONDITIONS = ['IVA Exento', 'IVA No Alcanzado', 'Responsable Monotributo'];

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/pkcs10' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ArcaPage() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['arca', 'config'], queryFn: () => api.get<ArcaConfigView>('/arca/config') });
  const list = useQuery({ queryKey: ['arca', 'invoices'], queryFn: () => api.get<(InvoiceBrief & { cbteType: number; payment: { id: string; receiptNumber: string | null } | null; createdAt: string; recipientName: string | null })[]>('/arca/invoices?limit=30') });
  const [form, setForm] = useState<Partial<ArcaConfigView>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [certEnv, setCertEnv] = useState<Env>('homologacion');
  const [pem, setPem] = useState('');
  useEffect(() => {
    if (q.data) setForm(q.data);
  }, [q.data]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const cfg = q.data!;
  const f = { ...cfg, ...form };
  const set = (k: keyof ArcaConfigView, v: unknown) => setForm((x) => ({ ...x, [k]: v }));
  const run = async (key: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(key);
    setErrors({});
    try {
      await fn();
      if (okMsg) toast.ok(okMsg);
      await Promise.all([q.refetch(), list.refetch()]);
    } catch (e) {
      if (e instanceof ApiError && e.details) setErrors(e.details);
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };
  const save = (extra: Partial<ArcaConfigView> = {}, msg = 'Guardado') =>
    run(
      'save',
      () =>
        api.put('/arca/config', {
          cuit: f.cuit,
          businessName: f.businessName,
          address: f.address,
          ivaCondition: f.ivaCondition,
          iibb: f.iibb || null,
          activityStart: f.activityStart || null,
          pointOfSale: f.pointOfSale,
          environment: f.environment,
          enabled: f.enabled,
          ...extra,
        }),
      msg,
    );
  const dataSaved = !!cfg.cuit && !!cfg.businessName && !!cfg.pointOfSale;
  const anyCert = !!cfg.certificates.homologacion || !!cfg.certificates.produccion;
  const readFile = (file: File | undefined) => {
    if (!file) return;
    const r = new FileReader();
    r.onload = () => setPem(String(r.result ?? ''));
    r.readAsText(file);
  };

  return (
    <>
      <PageHeader
        title="Factura electrónica (ARCA)"
        sub="Factura C de las cuotas mensuales que se pagan por transferencia o Mercado Pago. En efectivo, solo el recibo."
        crumbs={[{ to: '/contabilidad', label: 'Contabilidad' }]}
      />
      <div className="arca-state" id="arca-estado">
        {cfg.enabled ? (
          <Badge tone={cfg.environment === 'produccion' ? 'ok' : 'warn'}>Facturando: {ENV_LABEL[cfg.environment]}</Badge>
        ) : (
          <Badge tone="neutral">Apagada: los cobros salen solo con recibo</Badge>
        )}
      </div>

      <Card title="1. Datos del Grupo (como figuran en ARCA)">
        <div className="form-grid">
          <Field label="CUIT" required error={errors.cuit}>
            <Input value={f.cuit ?? ''} onChange={(e) => set('cuit', e.target.value)} inputMode="numeric" placeholder="30-12345678-9" id="arca-cuit" />
          </Field>
          <Field label="Razón social" required error={errors.businessName}>
            <Input value={f.businessName ?? ''} onChange={(e) => set('businessName', e.target.value)} id="arca-razon" />
          </Field>
          <Field label="Domicilio comercial" required error={errors.address} full>
            <Input value={f.address ?? ''} onChange={(e) => set('address', e.target.value)} id="arca-domicilio" />
          </Field>
          <Field label="Condición frente al IVA" error={errors.ivaCondition}>
            <Select value={f.ivaCondition ?? 'IVA Exento'} onChange={(e) => set('ivaCondition', e.target.value)}>
              {[...new Set([...IVA_CONDITIONS, f.ivaCondition ?? 'IVA Exento'])].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </Select>
          </Field>
          <Field label="Ingresos Brutos" hint="Número o «Exento»" error={errors.iibb}>
            <Input value={f.iibb ?? ''} onChange={(e) => set('iibb', e.target.value)} />
          </Field>
          <Field label="Inicio de actividades" error={errors.activityStart}>
            <Input type="date" value={f.activityStart ?? ''} onChange={(e) => set('activityStart', e.target.value || null)} />
          </Field>
          <Field label="Punto de venta para web services" required hint="El número que dieron de alta en ARCA para «Factura electrónica – Web Services»" error={errors.pointOfSale}>
            <Input value={f.pointOfSale ?? ''} onChange={(e) => set('pointOfSale', e.target.value ? Number(e.target.value.replace(/\D/g, '')) : null)} inputMode="numeric" id="arca-pto" />
          </Field>
        </div>
        <div className="row mt">
          <Button onClick={() => save()} loading={busy === 'save'} id="arca-guardar">
            Guardar los datos
          </Button>
        </div>
      </Card>

      <Card title="2. Certificado (se hace una vez, con la clave fiscal del Grupo)">
        {!dataSaved ? (
          <p className="muted">Primero guardá los datos del paso 1.</p>
        ) : !cfg.hasKey ? (
          <>
            <p>La app arma un «pedido de certificado». Lo sube a ARCA quien tiene la clave fiscal del Grupo, y ARCA devuelve el certificado.</p>
            <Button onClick={() => run('csr', () => api.post('/arca/csr'), 'Pedido de certificado listo')} loading={busy === 'csr'} id="arca-generar">
              <FileText /> Armar el pedido de certificado
            </Button>
          </>
        ) : (
          <>
            <ol className="arca-steps">
              <li>
                <strong>Bajá el pedido</strong> (archivo <code>alconbar.csr</code>):{' '}
                <span className="row arca-inline">
                  <Button variant="secondary" size="sm" onClick={() => download(cfg.csr ?? '', 'alconbar.csr')} id="arca-bajar-csr">
                    <Download /> Bajar el pedido
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      await navigator.clipboard.writeText(cfg.csr ?? '');
                      toast.ok('Copiado');
                    }}
                  >
                    <Copy /> Copiar
                  </Button>
                </span>
              </li>
              <li>
                Entrá a ARCA con la clave fiscal del Grupo:
                <ul>
                  <li>
                    <strong>Para probar:</strong> servicio «WSASS – Autogestión Certificados Homologación» → «Nuevo certificado», pegá el pedido y copiá el certificado que da. Después, en «Crear autorización a servicio», autorizá ese certificado para <code>wsfe</code>.
                  </li>
                  <li>
                    <strong>Para facturar de verdad:</strong> servicio «Administración de Certificados Digitales» → agregar alias <code>alconbar</code> → subir el pedido → bajar el certificado (<code>.crt</code>). Después, en «Administrador de Relaciones de Clave Fiscal» → «Nueva relación» → ARCA → WebServices → «Facturación Electrónica», y elegí como representante el alias <code>alconbar</code>.
                  </li>
                </ul>
              </li>
              <li>Pegá acá el certificado (o subí el archivo .crt):</li>
            </ol>
            <div className="form-grid">
              <Field label="¿De cuál es?">
                <Select value={certEnv} onChange={(e) => setCertEnv(e.target.value as Env)} id="arca-cert-env">
                  <option value="homologacion">De prueba (homologación)</option>
                  <option value="produccion">Real (producción)</option>
                </Select>
              </Field>
              <Field label="Archivo .crt">
                <label className="btn btn-secondary arca-file">
                  <Upload /> Elegir archivo
                  <input type="file" accept=".crt,.pem,.cer,text/plain" onChange={(e) => readFile(e.target.files?.[0])} hidden />
                </label>
              </Field>
              <Field label="Certificado" full error={errors.pem}>
                <Textarea rows={5} value={pem} onChange={(e) => setPem(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" id="arca-cert" />
              </Field>
            </div>
            <div className="row mt">
              <Button
                disabled={pem.trim().length < 100}
                loading={busy === 'cert'}
                onClick={() =>
                  run('cert', async () => {
                    await api.put('/arca/certificate', { environment: certEnv, pem });
                    setPem('');
                  }, 'Certificado cargado')
                }
                id="arca-cargar-cert"
              >
                <Upload /> Cargar el certificado
              </Button>
            </div>
            <div className="arca-certs mt">
              {(['homologacion', 'produccion'] as Env[]).map((e) => {
                const c = cfg.certificates[e];
                return (
                  <div className="arca-cert" key={e}>
                    <div className="arca-cert-name">Certificado {ENV_LABEL[e]}</div>
                    <div>{c ? <Badge tone={c.validTo < new Date().toISOString().slice(0, 10) ? 'danger' : 'ok'}>Cargado · vence {formatDate(c.validTo)}</Badge> : <span className="muted">Todavía no</span>}</div>
                    {c ? (
                      <Button variant="secondary" size="sm" loading={busy === `test-${e}`} onClick={() => run(`test-${e}`, () => api.post('/arca/test', { environment: e }))} id={`arca-probar-${e}`}>
                        <Plug /> Probar conexión
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {cfg.lastTest ? (
              <p className={cfg.lastTest.ok ? 'arca-test ok' : 'arca-test bad'} id="arca-prueba">
                {cfg.lastTest.ok ? <CheckCircle2 /> : <AlertTriangle />} Última prueba de conexión ({ENV_LABEL[cfg.lastTest.environment]}): {cfg.lastTest.message}
              </p>
            ) : null}
            <div className="mt">
              <ConfirmButton
                variant="secondary"
                size="sm"
                title="¿Armar un pedido nuevo?"
                message="Los certificados que ya están cargados dejan de servir y hay que pedirlos de nuevo en ARCA. Hacelo solo si el pedido anterior se perdió o el certificado venció."
                confirmLabel="Sí, armar otro"
                onConfirm={() => run('csr', () => api.post('/arca/csr?nuevo=1'), 'Pedido nuevo listo: hay que subirlo a ARCA')}
              >
                Armar un pedido nuevo
              </ConfirmButton>
            </div>
          </>
        )}
      </Card>

      <Card title="3. Encender la factura">
        {!anyCert ? (
          <p className="muted">Cuando el certificado esté cargado y la prueba de conexión ande, se enciende acá.</p>
        ) : (
          <>
            <div className="form-grid">
              <Field label="¿Qué facturas hace?">
                <Select value={f.environment} onChange={(e) => set('environment', e.target.value as Env)} id="arca-ambiente">
                  <option value="homologacion">De prueba (no valen, para ensayar)</option>
                  <option value="produccion">Reales (valen ante ARCA)</option>
                </Select>
              </Field>
              <div className="field">
                <label>&nbsp;</label>
                <Checkbox label="Hacer la Factura C al cobrar cuotas por transferencia o Mercado Pago" checked={!!f.enabled} onChange={(e) => set('enabled', e.target.checked)} id="arca-encender" />
              </div>
            </div>
            <div className="row mt">
              <Button onClick={() => save({}, f.enabled ? 'Listo: la factura está encendida' : 'Listo: la factura está apagada')} loading={busy === 'save'} id="arca-guardar-encendido">
                Guardar
              </Button>
            </div>
          </>
        )}
      </Card>

      <Card title="Últimas facturas">
        {list.isLoading ? (
          <Loading />
        ) : !list.data?.length ? (
          <p className="muted">Todavía no se hizo ninguna.</p>
        ) : (
          <div className="table-wrap">
            <table className="table" id="arca-facturas">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Comprobante</th>
                  <th className="arca-hide-sm">A nombre de</th>
                  <th className="num">Importe</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((i) => (
                  <tr key={i.id}>
                    <td>{formatDate(i.date)}</td>
                    <td>
                      <Link to={`/contabilidad/facturas/${i.id}`}>
                        {i.cbteType === 13 ? 'NC C' : 'Fact. C'} {invoiceNumber(i.pointOfSale, i.number)}
                      </Link>
                      {i.environment === 'homologacion' ? <span className="muted"> · prueba</span> : null}
                    </td>
                    <td className="arca-hide-sm">{i.recipientName ?? '—'}</td>
                    <td className="num">{formatMoney(i.amount)}</td>
                    <td>
                      <Badge tone={i.status === 'autorizada' ? 'ok' : i.status === 'rechazada' ? 'danger' : i.status === 'anulada' ? 'neutral' : 'warn'}>
                        {i.status === 'autorizada' ? 'Autorizada' : i.status === 'rechazada' ? 'Rechazada' : i.status === 'anulada' ? 'No se hizo' : 'En espera'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
