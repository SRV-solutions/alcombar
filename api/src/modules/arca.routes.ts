/**
 * Factura electrónica de ARCA: la configuración (Tesorería), ver una factura y reintentarla.
 * Las facturas se crean solas al cobrar cuotas por transferencia o Mercado Pago (cobros.routes.ts).
 */
import { Router, type Request } from 'express';
import { arcaCertificateSchema, arcaConfigSchema, arcaEnvSchema, canGroupWide } from '../shared';
import { Adult, Member } from '../models';
import { Invoice, Payment } from '../models/treasury';
import { writeAudit } from '../lib/audit';
import { ah, badRequest, forbidden, notFound, parse } from '../lib/errors';
import {
  authorizeInvoice,
  certificateInfo,
  checkCertificate,
  cleanCuit,
  generateKeyAndCsr,
  loadArcaConfig,
  publicArcaConfig,
  qrUrl,
  saveArcaConfig,
  testConnection,
  validCuit,
} from '../lib/arca';

export const arcaRouter = Router();

/** La configuración de ARCA la maneja Tesorería. */
const assertAdmin = (req: Request) => {
  if (!canGroupWide(req.auth, 'accounting', 'approve')) throw forbidden('La facturación de ARCA la configura Tesorería');
};

arcaRouter.get(
  '/config',
  ah(async (req, res) => {
    assertAdmin(req);
    res.json(publicArcaConfig(await loadArcaConfig()));
  }),
);

arcaRouter.put(
  '/config',
  ah(async (req, res) => {
    assertAdmin(req);
    const data = parse(arcaConfigSchema, req.body);
    if (!validCuit(data.cuit)) throw badRequest('Revisá los datos', { cuit: 'Ese CUIT no es válido (revisá los números)' });
    const cfg = await loadArcaConfig();
    // El certificado es de un CUIT: si cambia, hay que pedir otro
    if (cfg.cuit && cleanCuit(cfg.cuit) !== data.cuit && cfg.keyEnc) {
      cfg.keyEnc = null;
      cfg.csr = null;
      cfg.certificates = {};
      cfg.lastTest = null;
      data.enabled = false;
    }
    if (data.enabled && !cfg.certificates[data.environment]) throw badRequest(`Para facturar en ${data.environment === 'produccion' ? 'producción' : 'prueba'} falta cargar ese certificado`);
    const next = { ...cfg, ...data, iibb: data.iibb ?? '', activityStart: data.activityStart ?? null };
    await saveArcaConfig(next, req.user!.id);
    await writeAudit({ action: 'update', entity: 'AppSetting', entityId: 'arca', summary: `ARCA: ${data.enabled ? `factura en ${data.environment}` : 'facturación apagada'} · punto de venta ${data.pointOfSale}` });
    res.json(publicArcaConfig(next));
  }),
);

/** Genera la clave y el pedido de certificado. Si ya había, ?nuevo=1 los reemplaza (los certificados dejan de servir). */
arcaRouter.post(
  '/csr',
  ah(async (req, res) => {
    assertAdmin(req);
    const cfg = await loadArcaConfig();
    if (cfg.keyEnc && req.query.nuevo !== '1') return res.json({ csr: cfg.csr });
    const { keyEnc, csr } = generateKeyAndCsr(cfg);
    const next = { ...cfg, keyEnc, csr, certificates: {}, enabled: false, lastTest: null };
    await saveArcaConfig(next, req.user!.id);
    await writeAudit({ action: 'create', entity: 'AppSetting', entityId: 'arca', summary: 'ARCA: se generó un pedido de certificado nuevo' });
    res.json({ csr });
  }),
);

arcaRouter.put(
  '/certificate',
  ah(async (req, res) => {
    assertAdmin(req);
    const data = parse(arcaCertificateSchema, req.body);
    const cfg = await loadArcaConfig();
    const pem = checkCertificate(cfg, data.pem);
    const next = { ...cfg, certificates: { ...cfg.certificates, [data.environment]: pem } };
    await saveArcaConfig(next, req.user!.id);
    await writeAudit({ action: 'update', entity: 'AppSetting', entityId: 'arca', summary: `ARCA: certificado de ${data.environment} (vence ${certificateInfo(pem).validTo})` });
    res.json(publicArcaConfig(next));
  }),
);

/** Prueba la conexión: servidores, entrar con el certificado y el último número del punto de venta. */
arcaRouter.post(
  '/test',
  ah(async (req, res) => {
    assertAdmin(req);
    const { environment } = parse(arcaEnvSchema, req.body);
    const cfg = await loadArcaConfig();
    let result: NonNullable<typeof cfg.lastTest>;
    try {
      const { lastNumber } = await testConnection(cfg, environment);
      result = { environment, ok: true, at: new Date().toISOString(), message: `Anduvo. La última Factura C del punto de venta ${cfg.pointOfSale} es la ${lastNumber}.`, lastNumber };
    } catch (e) {
      result = { environment, ok: false, at: new Date().toISOString(), message: (e as Error).message, lastNumber: null };
    }
    await saveArcaConfig({ ...cfg, lastTest: result }, req.user!.id);
    res.json(result);
  }),
);

const canSeeInvoices = (req: Request) => canGroupWide(req.auth, 'fees', 'view') || canGroupWide(req.auth, 'accounting', 'view');

arcaRouter.get(
  '/invoices',
  ah(async (req, res) => {
    if (!canSeeInvoices(req)) throw forbidden();
    const list = await Invoice.findAll({
      include: [{ model: Payment, as: 'payment', attributes: ['id', 'receiptNumber', 'method'] }],
      order: [['createdAt', 'DESC']],
      limit: Math.min(200, Number(req.query.limit) || 50),
    });
    res.json(list);
  }),
);

arcaRouter.get(
  '/invoices/:id',
  ah(async (req, res) => {
    if (!canSeeInvoices(req)) throw forbidden();
    const inv = await Invoice.findByPk(req.params.id, {
      include: [
        {
          model: Payment,
          as: 'payment',
          attributes: ['id', 'receiptNumber', 'method', 'date', 'amount'],
          include: [
            { model: Member, as: 'member', attributes: ['id', 'firstName', 'lastName'] },
            { model: Adult, as: 'adult', attributes: ['id', 'firstName', 'lastName'] },
          ],
        },
        { model: Invoice, as: 'cancels', attributes: ['id', 'cbteType', 'pointOfSale', 'number', 'date'] },
      ],
    });
    if (!inv) throw notFound('Factura inexistente');
    const cfg = await loadArcaConfig();
    res.json({
      ...inv.toJSON(),
      issuer: { cuit: cfg.cuit, businessName: cfg.businessName, address: cfg.address, ivaCondition: cfg.ivaCondition, iibb: cfg.iibb, activityStart: cfg.activityStart },
      qr: inv.status === 'autorizada' && inv.cae ? qrUrl(cfg, inv) : null,
      canRetry: (inv.status === 'error' || inv.status === 'rechazada' || inv.status === 'pendiente') && canGroupWide(req.auth, 'fees', 'create'),
    });
  }),
);

arcaRouter.post(
  '/invoices/:id/retry',
  ah(async (req, res) => {
    if (!canGroupWide(req.auth, 'fees', 'create')) throw forbidden();
    const inv = await Invoice.findByPk(req.params.id);
    if (!inv) throw notFound('Factura inexistente');
    if (inv.status === 'autorizada') return res.json(inv);
    const cfg = await loadArcaConfig();
    if (!cfg.certificates[inv.environment]) throw badRequest('Falta el certificado de ARCA: avisale a Tesorería');
    if (inv.status === 'anulada') throw badRequest('Esa factura no se pide: el cobro se anuló antes');
    // Si se reintenta una rechazada, puede que hayan corregido el DNI
    if (typeof req.body?.docNumber === 'string') {
      const dni = req.body.docNumber.replace(/\D/g, '');
      if (dni && (dni.length < 7 || dni.length > 8)) throw badRequest('El DNI tiene 7 u 8 números');
      await inv.update({ docType: dni ? 96 : 99, docNumber: dni || '0' });
    }
    const done = await authorizeInvoice(inv.id);
    await writeAudit({ action: 'update', entity: 'Invoice', entityId: inv.id, summary: `Factura ARCA reintentada: ${done.status}${done.number ? ` (${done.pointOfSale}-${done.number})` : ''}` });
    res.json(done);
  }),
);
