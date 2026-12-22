/**
 * Factura electrónica de ARCA (ex AFIP): Factura C por web services (WSAA para entrar, WSFEv1 para pedir el CAE).
 *
 * - La app genera la clave privada y el pedido de certificado (CSR). La clave nunca sale del servidor: se guarda
 *   cifrada en app_settings ('arca'). Quien tiene la clave fiscal del Grupo sube el CSR en ARCA y pega acá el
 *   certificado que le da ARCA (uno para prueba/homologación y otro para producción).
 * - El ticket de acceso de WSAA dura unas horas y ARCA no da otro mientras esté vigente: se guarda y se reusa.
 * - Los números de factura los da ARCA en orden: se piden de a uno, con un candado, y si una respuesta se pierde,
 *   antes de pedir otra se consulta si esa quedó autorizada (para no duplicar).
 */
import crypto from 'node:crypto';
import forge from 'node-forge';
import { Op, type Transaction } from 'sequelize';
import { config } from '../config';
import { sequelize } from '../db';
import { AppSetting, Invoice } from '../models/treasury';
import { round2, todayIso } from '../shared';
import { badRequest } from './errors';

export type ArcaEnv = 'homologacion' | 'produccion';
export const ARCA_ENVS: ArcaEnv[] = ['homologacion', 'produccion'];
/** Factura C (la de exentos de IVA y monotributistas) y su Nota de Crédito C. */
export const CBTE_FACTURA_C = 11;
export const CBTE_NOTA_CREDITO_C = 13;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export interface ArcaConfig {
  enabled: boolean;
  environment: ArcaEnv;
  cuit: string;
  businessName: string;
  address: string;
  ivaCondition: string;
  iibb: string;
  activityStart: string | null;
  pointOfSale: number | null;
  /** Clave privada cifrada (nunca se muestra). */
  keyEnc: string | null;
  csr: string | null;
  certificates: Partial<Record<ArcaEnv, string | null>>;
  lastTest: { environment: ArcaEnv; ok: boolean; at: string; message: string; lastNumber: number | null } | null;
}

const EMPTY: ArcaConfig = {
  enabled: false,
  environment: 'homologacion',
  cuit: '',
  businessName: '',
  address: '',
  ivaCondition: 'IVA Exento',
  iibb: '',
  activityStart: null,
  pointOfSale: null,
  keyEnc: null,
  csr: null,
  certificates: {},
  lastTest: null,
};

export async function loadArcaConfig(): Promise<ArcaConfig> {
  const row = await AppSetting.findByPk('arca');
  return { ...EMPTY, ...((row?.value as Partial<ArcaConfig>) ?? {}) };
}

export async function saveArcaConfig(cfg: ArcaConfig, userId: string | null) {
  const [row] = await AppSetting.findOrCreate({ where: { key: 'arca' }, defaults: { key: 'arca', value: cfg, updatedByUserId: userId } as never });
  await row.update({ value: cfg, updatedByUserId: userId });
}

/** Lo que se puede mostrar (sin la clave). */
export function publicArcaConfig(cfg: ArcaConfig) {
  const certs = Object.fromEntries(ARCA_ENVS.map((e) => [e, cfg.certificates[e] ? certificateInfo(cfg.certificates[e]!) : null]));
  const { keyEnc, certificates, ...rest } = cfg;
  return { ...rest, hasKey: !!keyEnc, certificates: certs };
}

// ---- Clave cifrada ----
const secretKey = () => crypto.scryptSync(`${process.env.ARCA_KEY_SECRET || config.jwtSecret}:arca`, 'alconbar-arca', 32);
function encrypt(text: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function decrypt(enc: string) {
  const [iv, tag, data] = enc.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

export const cleanCuit = (s: string) => s.replace(/\D/g, '');
/** CUIT válido (11 dígitos con su dígito verificador). */
export function validCuit(s: string) {
  const d = cleanCuit(s);
  if (d.length !== 11) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = w.reduce((acc, x, i) => acc + x * Number(d[i]), 0);
  const v = 11 - (sum % 11);
  return (v === 11 ? 0 : v === 10 ? 9 : v) === Number(d[10]);
}

/** Genera la clave y el pedido de certificado (CSR) para subir a ARCA. */
export function generateKeyAndCsr(cfg: ArcaConfig) {
  if (!validCuit(cfg.cuit)) throw badRequest('Revisá los datos', { cuit: 'Poné el CUIT del Grupo (11 números)' });
  if (!cfg.businessName.trim()) throw badRequest('Revisá los datos', { businessName: 'Poné la razón social tal como figura en ARCA' });
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const key = forge.pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  csr.setSubject([
    { name: 'countryName', value: 'AR' },
    { name: 'organizationName', value: cfg.businessName.trim().slice(0, 64) },
    { name: 'commonName', value: 'alconbar' },
    { type: '2.5.4.5', value: `CUIT ${cleanCuit(cfg.cuit)}` },
  ]);
  csr.sign(key, forge.md.sha256.create());
  return { keyEnc: encrypt(privateKey), csr: forge.pki.certificationRequestToPem(csr) };
}

/** Datos de un certificado (para mostrar y controlar). */
export function certificateInfo(pem: string) {
  const cert = forge.pki.certificateFromPem(pem);
  const serial = cert.subject.attributes.find((a) => a.type === '2.5.4.5')?.value as string | undefined;
  return {
    subject: cert.subject.attributes.map((a) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', '),
    cuit: serial ? cleanCuit(serial) : null,
    issuer: cert.issuer.attributes.map((a) => `${a.shortName ?? a.name ?? a.type}=${a.value}`).join(', '),
    validFrom: cert.validity.notBefore.toISOString().slice(0, 10),
    validTo: cert.validity.notAfter.toISOString().slice(0, 10),
  };
}

/** Controla que el certificado sea de la clave que generó la app y del CUIT del Grupo. */
export function checkCertificate(cfg: ArcaConfig, pem: string) {
  if (!cfg.keyEnc) throw badRequest('Primero generá el pedido de certificado');
  let cert: forge.pki.Certificate;
  try {
    cert = forge.pki.certificateFromPem(pem.trim());
  } catch {
    throw badRequest('Eso no parece un certificado: pegá el archivo .crt completo, con las líneas BEGIN y END CERTIFICATE');
  }
  const key = forge.pki.privateKeyFromPem(decrypt(cfg.keyEnc)) as forge.pki.rsa.PrivateKey;
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  if (pub.n.compareTo(key.n) !== 0) throw badRequest('Ese certificado no es del pedido que generó la app (¿se generó otro pedido después?)');
  const info = certificateInfo(pem);
  if (info.cuit && info.cuit !== cleanCuit(cfg.cuit)) throw badRequest(`El certificado es del CUIT ${info.cuit}, no del ${cleanCuit(cfg.cuit)}`);
  if (info.validTo < todayIso()) throw badRequest('Ese certificado ya venció');
  return forge.pki.certificateToPem(cert);
}

// ---- SOAP ----
const URLS: Record<ArcaEnv, { wsaa: string; wsfe: string }> = {
  homologacion: { wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx' },
  produccion: { wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx' },
};
/** Para las pruebas locales: un ARCA de mentira (nunca en producción). */
function urls(env: ArcaEnv) {
  const mock = process.env.ARCA_MOCK_URL;
  if (mock && !config.isProd) return { wsaa: `${mock}/wsaa`, wsfe: `${mock}/wsfe` };
  return URLS[env];
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
export const tag = (xml: string, name: string) => xml.match(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`))?.[1] ?? null;
export const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'g'))].map((m) => m[1]);

export class ArcaUnreachable extends Error {}

async function soap(url: string, action: string, body: string) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25_000);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${action}"` }, body, signal: ctrl.signal });
    const text = await r.text();
    if (!r.ok && !/Fault/.test(text)) throw new ArcaUnreachable(`ARCA respondió ${r.status}`);
    return text;
  } catch (e) {
    if (e instanceof ArcaUnreachable) throw e;
    throw new ArcaUnreachable(`No se pudo hablar con ARCA (${(e as Error).name === 'AbortError' ? 'tardó demasiado' : (e as Error).message})`);
  } finally {
    clearTimeout(timer);
  }
}

/** Fecha y hora con el huso de Argentina (UTC−3, sin horario de verano). */
const arTime = (ms: number) => `${new Date(ms - 3 * 3600_000).toISOString().slice(0, 19)}-03:00`;

function signCms(text: string, certPem: string, keyPem: string) {
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(text, 'utf8');
  const cert = forge.pki.certificateFromPem(certPem);
  p7.addCertificate(cert);
  p7.addSigner({
    key: forge.pki.privateKeyFromPem(keyPem),
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() as unknown as string },
    ],
  });
  p7.sign();
  return forge.util.encode64(forge.asn1.toDer(p7.toAsn1()).getBytes());
}

interface Ticket {
  token: string;
  sign: string;
  expiresAt: string;
}

/** Ticket de acceso de WSAA (se reusa mientras esté vigente). */
async function loginTicket(cfg: ArcaConfig, env: ArcaEnv): Promise<Ticket> {
  const key = `arca-ta-${env}`;
  const cached = (await AppSetting.findByPk(key))?.value as Ticket | undefined;
  if (cached && new Date(cached.expiresAt).getTime() > Date.now() + 10 * 60_000) return cached;
  const cert = cfg.certificates[env];
  if (!cert || !cfg.keyEnc) throw badRequest(`Falta el certificado de ${env === 'produccion' ? 'producción' : 'prueba'}`);
  const now = Date.now();
  const tra = `<?xml version="1.0" encoding="UTF-8"?><loginTicketRequest version="1.0"><header><uniqueId>${Math.floor(now / 1000)}</uniqueId><generationTime>${arTime(now - 10 * 60_000)}</generationTime><expirationTime>${arTime(now + 10 * 60_000)}</expirationTime></header><service>wsfe</service></loginTicketRequest>`;
  const cms = signCms(tra, cert, decrypt(cfg.keyEnc));
  const xml = await soap(
    urls(env).wsaa,
    '',
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov"><soapenv:Header/><soapenv:Body><wsaa:loginCms><wsaa:in0>${cms}</wsaa:in0></wsaa:loginCms></soapenv:Body></soapenv:Envelope>`,
  );
  const ret = tag(xml, 'loginCmsReturn');
  if (!ret) {
    const fault = xmlUnesc(tag(xml, 'faultstring') ?? 'sin respuesta');
    // Si ARCA dice que ya hay un ticket vigente y lo tenemos guardado, se usa ese
    if (/alreadyAuthenticated|ya posee un TA/i.test(fault)) {
      if (cached && new Date(cached.expiresAt).getTime() > Date.now()) return cached;
      throw badRequest('ARCA dice que ya hay una sesión abierta con este certificado (dura hasta 12 horas). Probá de nuevo más tarde: las facturas pendientes se piden solas.');
    }
    throw badRequest(`ARCA no dejó entrar: ${fault}`);
  }
  const t = xmlUnesc(ret);
  const ticket: Ticket = { token: tag(t, 'token') ?? '', sign: tag(t, 'sign') ?? '', expiresAt: tag(t, 'expirationTime') ?? new Date(now + 11 * 3600_000).toISOString() };
  if (!ticket.token || !ticket.sign) throw badRequest('ARCA respondió sin el ticket de acceso');
  await AppSetting.upsert({ key, value: ticket, updatedByUserId: null } as never);
  return ticket;
}

const NS = 'http://ar.gov.afip.dif.FEV1/';
async function wsfe(cfg: ArcaConfig, env: ArcaEnv, method: string, inner: string, auth = true) {
  const a = auth ? await loginTicket(cfg, env) : null;
  const authXml = a ? `<ar:Auth><ar:Token>${a.token}</ar:Token><ar:Sign>${a.sign}</ar:Sign><ar:Cuit>${cleanCuit(cfg.cuit)}</ar:Cuit></ar:Auth>` : '';
  return soap(
    urls(env).wsfe,
    `${NS}${method}`,
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${NS}"><soap:Body><ar:${method}>${authXml}${inner}</ar:${method}></soap:Body></soap:Envelope>`,
  );
}

const errorsOf = (xml: string) =>
  [...tags(xml, 'Err'), ...tags(xml, 'Obs')].map((e) => `${tag(e, 'Code') ?? ''} ${xmlUnesc(tag(e, 'Msg') ?? '')}`.trim()).filter(Boolean);

/** Último número autorizado de ese tipo de comprobante en el punto de venta. */
async function lastNumber(cfg: ArcaConfig, env: ArcaEnv, pto: number, type: number) {
  const xml = await wsfe(cfg, env, 'FECompUltimoAutorizado', `<ar:PtoVta>${pto}</ar:PtoVta><ar:CbteTipo>${type}</ar:CbteTipo>`);
  const n = tag(xml, 'CbteNro');
  if (n == null) throw badRequest(`ARCA no dio el último número: ${errorsOf(xml).join(' · ') || xmlUnesc(tag(xml, 'faultstring') ?? 'sin respuesta')}`);
  return Number(n);
}

/** Prueba: los servidores de ARCA, entrar con el certificado y el último número del punto de venta. */
export async function testConnection(cfg: ArcaConfig, env: ArcaEnv) {
  if (!cfg.pointOfSale) throw badRequest('Revisá los datos', { pointOfSale: 'Poné el número del punto de venta para web services' });
  const dummy = await wsfe(cfg, env, 'FEDummy', '', false);
  if (tag(dummy, 'AppServer') !== 'OK') throw badRequest(`Los servidores de ARCA no están andando ahora (${tag(dummy, 'AppServer') ?? 'sin respuesta'}). Probá más tarde.`);
  return { lastNumber: await lastNumber(cfg, env, cfg.pointOfSale, CBTE_FACTURA_C) };
}

const ymd = (iso: string) => iso.replace(/-/g, '');
const fromYmd = (s: string | null) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);

/** Un comprobante ya autorizado en ARCA. */
async function consult(cfg: ArcaConfig, env: ArcaEnv, pto: number, type: number, number: number) {
  const xml = await wsfe(cfg, env, 'FECompConsultar', `<ar:FeCompConsReq><ar:CbteTipo>${type}</ar:CbteTipo><ar:CbteNro>${number}</ar:CbteNro><ar:PtoVta>${pto}</ar:PtoVta></ar:FeCompConsReq>`);
  const res = tag(xml, 'ResultGet');
  if (!res) return null;
  return { cae: tag(res, 'CodAutorizacion'), caeDue: fromYmd(tag(res, 'FchVto')), date: fromYmd(tag(res, 'CbteFch')) };
}

/**
 * Números que quedaron colgados (se pidieron y ARCA no contestó). Mientras se tiene el candado solo la app da
 * números en ese punto de venta: si ARCA ya llegó a ese número, ese pedido se autorizó; si no, el número se libera.
 */
async function settleHeld(cfg: ArcaConfig, env: ArcaEnv, pto: number, type: number, transaction: Transaction) {
  const held = await Invoice.findAll({
    where: { environment: env, pointOfSale: pto, cbteType: type, number: { [Op.ne]: null }, status: { [Op.in]: ['pendiente', 'error'] } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const last = await lastNumber(cfg, env, pto, type);
  for (const h of held) {
    const got = h.number! <= last ? await consult(cfg, env, pto, type, h.number!) : null;
    if (got?.cae) await h.update({ status: 'autorizada', cae: got.cae, caeDue: got.caeDue, date: got.date ?? h.date, message: null, lastAttemptAt: new Date() }, { transaction });
    else await h.update({ number: null }, { transaction });
  }
  return last;
}

/**
 * Pide el CAE de una factura (o nota de crédito). No tira error: la deja autorizada, rechazada (con el motivo) o
 * con error (ARCA no respondió; se reintenta).
 */
export async function authorizeInvoice(invoiceId: string): Promise<Invoice> {
  const cfg = await loadArcaConfig();
  return sequelize.transaction(async (transaction) => {
    // De a una: los números los da ARCA en orden
    await sequelize.query('SELECT pg_advisory_xact_lock(155000777)', { transaction });
    const inv = await Invoice.findByPk(invoiceId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!inv) throw badRequest('Factura inexistente');
    if (inv.status === 'autorizada' || inv.status === 'anulada') return inv;
    const env = inv.environment;
    const fail = (status: 'rechazada' | 'error', message: string, keepNumber: boolean) =>
      inv.update({ status, message: message.slice(0, 2000), number: keepNumber ? inv.number : null, attempts: inv.attempts + 1, lastAttemptAt: new Date() }, { transaction });
    try {
      const last = await settleHeld(cfg, env, inv.pointOfSale, inv.cbteType, transaction);
      await inv.reload({ transaction });
      if ((inv.status as Invoice['status']) === 'autorizada') return inv;
      let assoc = '';
      if (inv.cbteType === CBTE_NOTA_CREDITO_C) {
        const orig = inv.cancelsInvoiceId ? await Invoice.findByPk(inv.cancelsInvoiceId, { transaction }) : null;
        if (!orig || orig.status !== 'autorizada' || !orig.number) return fail('rechazada', 'La factura que cancela no está autorizada', false);
        assoc = `<ar:CbtesAsoc><ar:CbteAsoc><ar:Tipo>${orig.cbteType}</ar:Tipo><ar:PtoVta>${orig.pointOfSale}</ar:PtoVta><ar:Nro>${orig.number}</ar:Nro><ar:Cuit>${cleanCuit(cfg.cuit)}</ar:Cuit><ar:CbteFch>${ymd(orig.date)}</ar:CbteFch></ar:CbteAsoc></ar:CbtesAsoc>`;
      }
      const next = last + 1;
      // Con la fecha de hoy: no puede ser anterior a la del último comprobante del punto de venta
      const date = todayIso();
      await inv.update({ number: next, date }, { transaction });
      const total = round2(inv.amount).toFixed(2);
      const det = [
        `<ar:Concepto>2</ar:Concepto>`,
        `<ar:DocTipo>${inv.docType}</ar:DocTipo>`,
        `<ar:DocNro>${inv.docType === 99 ? 0 : inv.docNumber}</ar:DocNro>`,
        `<ar:CbteDesde>${next}</ar:CbteDesde>`,
        `<ar:CbteHasta>${next}</ar:CbteHasta>`,
        `<ar:CbteFch>${ymd(date)}</ar:CbteFch>`,
        `<ar:ImpTotal>${total}</ar:ImpTotal>`,
        `<ar:ImpTotConc>0</ar:ImpTotConc>`,
        `<ar:ImpNeto>${total}</ar:ImpNeto>`,
        `<ar:ImpOpEx>0</ar:ImpOpEx>`,
        `<ar:ImpTrib>0</ar:ImpTrib>`,
        `<ar:ImpIVA>0</ar:ImpIVA>`,
        `<ar:FchServDesde>${ymd(inv.serviceFrom)}</ar:FchServDesde>`,
        `<ar:FchServHasta>${ymd(inv.serviceTo)}</ar:FchServHasta>`,
        `<ar:FchVtoPago>${ymd(date)}</ar:FchVtoPago>`,
        `<ar:MonId>PES</ar:MonId>`,
        `<ar:MonCotiz>1</ar:MonCotiz>`,
        // Consumidor final
        `<ar:CondicionIVAReceptorId>5</ar:CondicionIVAReceptorId>`,
        assoc,
      ].join('');
      const xml = await wsfe(
        cfg,
        env,
        'FECAESolicitar',
        `<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>${inv.pointOfSale}</ar:PtoVta><ar:CbteTipo>${inv.cbteType}</ar:CbteTipo></ar:FeCabReq><ar:FeDetReq><ar:FECAEDetRequest>${det}</ar:FECAEDetRequest></ar:FeDetReq></ar:FeCAEReq>`,
      );
      const detResp = tag(xml, 'FECAEDetResponse') ?? '';
      const result = tag(detResp, 'Resultado') ?? tag(xml, 'Resultado');
      const cae = tag(detResp, 'CAE');
      if (result === 'A' && cae) {
        return inv.update(
          { status: 'autorizada', cae, caeDue: fromYmd(tag(detResp, 'CAEFchVto')), message: errorsOf(xml).join(' · ') || null, attempts: inv.attempts + 1, lastAttemptAt: new Date() },
          { transaction },
        );
      }
      const msg = errorsOf(xml).join(' · ') || xmlUnesc(tag(xml, 'faultstring') ?? '') || 'ARCA no la autorizó';
      return fail('rechazada', msg, false);
    } catch (e) {
      // Sin respuesta: el número queda guardado y se aclara en el próximo pedido
      return fail('error', (e as Error).message, e instanceof ArcaUnreachable);
    }
  });
}

/** Lo que se factura de un cobro: las cuotas mensuales pagadas por transferencia o Mercado Pago. */
export const INVOICED_METHODS = ['transferencia', 'mercadopago'];

/**
 * Deja armada (sin pedirla todavía) la Factura C de un cobro, si corresponde. Se pide a ARCA después de guardar
 * el cobro (authorizeInvoice), para que un problema de ARCA no frene el cobro.
 */
export async function draftInvoice(
  p: { paymentId: string; method: string; cuotas: { amount: number; period: string | null }[]; dni: string | null; recipientName: string; userId: string | null },
  transaction: Transaction,
) {
  if (!INVOICED_METHODS.includes(p.method)) return null;
  const amount = round2(p.cuotas.reduce((s, c) => s + c.amount, 0));
  if (amount <= 0) return null;
  const cfg = await loadArcaConfig();
  if (!cfg.enabled || !cfg.pointOfSale || !cfg.certificates[cfg.environment]) return null;
  const periods = p.cuotas.map((c) => c.period).filter((x): x is string => !!x && /^\d{4}-\d{2}$/.test(x)).sort();
  const today = todayIso();
  const from = periods.length ? `${periods[0]}-01` : today;
  const lastP = periods.length ? periods[periods.length - 1] : today.slice(0, 7);
  const to = new Date(Date.UTC(Number(lastP.slice(0, 4)), Number(lastP.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const months = [...new Set(periods)].map((x) => `${MONTHS[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}`);
  return Invoice.create(
    {
      paymentId: p.paymentId,
      environment: cfg.environment,
      cbteType: CBTE_FACTURA_C,
      pointOfSale: cfg.pointOfSale,
      date: today,
      amount,
      serviceFrom: from,
      serviceTo: to < from ? from : to,
      docType: p.dni ? 96 : 99,
      docNumber: p.dni || '0',
      recipientName: p.recipientName.slice(0, 160),
      description: (months.length ? `Cuota social ${months.join(', ')}` : 'Cuota social').slice(0, 300),
      status: 'pendiente',
      createdByUserId: p.userId,
    },
    { transaction },
  );
}

/**
 * Al anular un cobro: si la factura está autorizada se arma la Nota de Crédito C que la cancela (se pide después
 * con authorizeInvoice); si todavía no se había autorizado, queda anulada y no se pide.
 * Devuelve la nota de crédito a pedir, si hay.
 */
export async function cancelPaymentInvoice(paymentId: string, userId: string | null, transaction: Transaction) {
  const inv = await Invoice.findOne({ where: { paymentId, cbteType: CBTE_FACTURA_C }, transaction, lock: transaction.LOCK.UPDATE });
  if (!inv || inv.status === 'anulada') return null;
  // Con número pedido y sin respuesta puede estar autorizada: se arma la nota igual y se aclara al pedirla
  if (inv.status !== 'autorizada' && !(inv.status === 'error' && inv.number)) {
    await inv.update({ status: 'anulada', message: 'Se anuló el cobro antes de autorizarla' }, { transaction });
    return null;
  }
  const existing = await Invoice.findOne({ where: { paymentId, cbteType: CBTE_NOTA_CREDITO_C }, transaction });
  if (existing) return existing;
  return Invoice.create(
    {
      paymentId,
      cancelsInvoiceId: inv.id,
      environment: inv.environment,
      cbteType: CBTE_NOTA_CREDITO_C,
      pointOfSale: inv.pointOfSale,
      date: todayIso(),
      amount: inv.amount,
      serviceFrom: inv.serviceFrom,
      serviceTo: inv.serviceTo,
      docType: inv.docType,
      docNumber: inv.docNumber,
      recipientName: inv.recipientName,
      description: `Anula la factura de ${inv.description ?? 'cuotas'}`.slice(0, 300),
      status: 'pendiente',
      createdByUserId: userId,
    },
    { transaction },
  );
}

/** Pide el CAE sin esperar más de unos segundos (si ARCA tarda, sigue sola y se ve después en el recibo). */
export async function authorizeSoon(invoiceId: string, waitMs = 20_000) {
  const job = authorizeInvoice(invoiceId).catch((e) => {
    console.error('ARCA:', (e as Error).message);
    return null;
  });
  return Promise.race([job, new Promise<null>((r) => setTimeout(() => r(null), waitMs))]);
}

/** Datos para el código QR de la factura (RG 4892). */
export function qrUrl(cfg: ArcaConfig, inv: Invoice) {
  const data = {
    ver: 1,
    fecha: inv.date,
    cuit: Number(cleanCuit(cfg.cuit)),
    ptoVta: inv.pointOfSale,
    tipoCmp: inv.cbteType,
    nroCmp: inv.number,
    importe: round2(inv.amount),
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: inv.docType,
    nroDocRec: inv.docType === 99 ? 0 : Number(inv.docNumber),
    tipoCodAut: 'E',
    codAut: Number(inv.cae),
  };
  return `https://www.afip.gob.ar/fe/qr/?p=${Buffer.from(JSON.stringify(data)).toString('base64')}`;
}

/** Lo que se muestra de una factura en un cobro o un recibo. */
export const invoiceBrief = (inv: Invoice) => ({
  id: inv.id,
  kind: inv.cbteType === CBTE_NOTA_CREDITO_C ? ('nota' as const) : ('factura' as const),
  status: inv.status,
  environment: inv.environment,
  number: inv.number,
  pointOfSale: inv.pointOfSale,
  amount: inv.amount,
  date: inv.date,
  docNumber: inv.docType === 99 ? null : inv.docNumber,
  message: inv.message,
});

/**
 * Reintenta solas las facturas que ARCA no contestó (las rechazadas no: hay que corregir algo).
 * Cada 10 minutos, las que tienen más de 2 minutos y menos de 30 intentos.
 */
export async function retryPendingInvoices() {
  const cfg = await loadArcaConfig();
  if (!cfg.keyEnc) return 0;
  const list = await Invoice.findAll({
    where: { status: { [Op.in]: ['pendiente', 'error'] }, attempts: { [Op.lt]: 30 }, createdAt: { [Op.lt]: new Date(Date.now() - 2 * 60_000) } },
    order: [['createdAt', 'ASC']],
    limit: 20,
  });
  let done = 0;
  for (const inv of list) {
    if (!cfg.certificates[inv.environment]) continue;
    const r = await authorizeInvoice(inv.id).catch(() => null);
    if (r?.status === 'autorizada') done++;
    // Si ARCA sigue sin contestar, no tiene sentido insistir con las demás ahora
    else if (r?.status === 'error') break;
  }
  return done;
}

export function startInvoiceRetries() {
  const tick = () => retryPendingInvoices().catch((e) => console.error('ARCA (reintento):', (e as Error).message));
  setInterval(tick, 10 * 60_000).unref();
}
