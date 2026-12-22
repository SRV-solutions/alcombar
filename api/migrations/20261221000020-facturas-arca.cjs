'use strict';

/**
 * Facturas electrónicas de ARCA (Factura C) para las cuotas que se pagan por transferencia o Mercado Pago.
 *  - invoices: una por pago (la parte del pago que fue a cuotas). Queda 'pendiente' hasta que ARCA la autoriza
 *    ('autorizada', con número y CAE) o la rechaza ('rechazada'); si ARCA no responde queda 'error' y se reintenta.
 *    Si se anula el pago: la factura autorizada se cancela con una Nota de Crédito C (cbte_type 13, cancels_invoice_id);
 *    la que todavía no se había autorizado queda 'anulada' (no se pide).
 *  - environment: 'homologacion' (prueba, no vale) o 'produccion' (la de verdad). El número es por punto de venta.
 * La configuración (CUIT, datos del emisor, punto de venta, certificado) va en app_settings, clave 'arca'.
 * Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q(`CREATE TABLE IF NOT EXISTS invoices (
        id UUID PRIMARY KEY,
        payment_id UUID REFERENCES payments(id) ON UPDATE CASCADE ON DELETE SET NULL,
        cancels_invoice_id UUID REFERENCES invoices(id) ON UPDATE CASCADE ON DELETE SET NULL,
        environment VARCHAR(12) NOT NULL,
        cbte_type INTEGER NOT NULL DEFAULT 11,
        point_of_sale INTEGER NOT NULL,
        number INTEGER,
        date DATE NOT NULL,
        amount NUMERIC(12,2) NOT NULL,
        service_from DATE NOT NULL,
        service_to DATE NOT NULL,
        doc_type INTEGER NOT NULL DEFAULT 99,
        doc_number VARCHAR(20) NOT NULL DEFAULT '0',
        recipient_name VARCHAR(160),
        description VARCHAR(300),
        status VARCHAR(12) NOT NULL DEFAULT 'pendiente',
        cae VARCHAR(20),
        cae_due DATE,
        message TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TIMESTAMPTZ,
        created_by_user_id UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT invoices_status_check CHECK (status IN ('pendiente', 'autorizada', 'rechazada', 'error', 'anulada')),
        CONSTRAINT invoices_environment_check CHECK (environment IN ('homologacion', 'produccion')),
        CONSTRAINT invoices_type_check CHECK (cbte_type IN (11, 13))
      )`);
      await q('CREATE UNIQUE INDEX IF NOT EXISTS invoices_payment_unique ON invoices (payment_id, cbte_type) WHERE deleted_at IS NULL AND payment_id IS NOT NULL');
      await q('CREATE UNIQUE INDEX IF NOT EXISTS invoices_number_unique ON invoices (environment, point_of_sale, cbte_type, number) WHERE number IS NOT NULL');
      await q('CREATE INDEX IF NOT EXISTS invoices_status ON invoices (status)');
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS invoices');
    await queryInterface.sequelize.query("DELETE FROM app_settings WHERE key IN ('arca', 'arca-ta-homologacion', 'arca-ta-produccion')");
  },
};
