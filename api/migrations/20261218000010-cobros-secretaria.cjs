'use strict';

/**
 * Cobros de Secretaría (pasar el Excel de cuotas a la app y cobrar fácil):
 *  - Familias para cobrar: chicos y adultos que pagan juntos (families + family_people). Sirven para el descuento por
 *    hermano y para ver y cobrar a toda la familia en una sola pantalla.
 *  - Cargos y pagos de adultos: charges.adult_id y payments.adult_id (member_id deja de ser obligatorio; cada cargo es de
 *    una sola persona).
 *  - Saldo a favor: lo que se pagó de más queda sin imputar en el pago y se usa después (no hace falta columna nueva).
 *    Un pago puede no tener número (los registros «sin recibo» del Excel).
 *  - Conceptos de la caja (cash_concepts): los códigos del Excel de Secretaría (1003 cuota marzo, 4002 mantenimiento…)
 *    con su categoría; los cargos y los movimientos guardan el concepto.
 *  - Descuento por hermano en pesos (fee_plans.sibling_discount_amount), además del porcentaje que ya existía.
 *  - Columna source en lo que se carga desde el Excel, para poder volver a cargarlo limpio.
 *  - Categorías nuevas para los rubros del Excel que no tenían una.
 * Idempotente. Al deshacer se borra lo nuevo (las familias, los conceptos y los cargos/pagos de adultos se pierden).
 */
const NEW_CATEGORIES = [
  ['ventas', 'Ventas (ropa y merchandising)', 'ingreso', 60],
  ['intereses', 'Intereses', 'ingreso', 70],
  ['pagos_a_cuenta', 'Pagos a cuenta (saldo a favor)', 'ingreso', 80],
  ['refrigerio', 'Refrigerio', 'egreso', 95],
  ['equipamiento', 'Equipos y carpas', 'egreso', 96],
  ['representacion', 'Representación', 'egreso', 97],
  ['aportes_ramas', 'Aportes a las ramas', 'egreso', 98],
  ['compras_venta', 'Compras para vender (ropa y merchandising)', 'egreso', 99],
  ['ajustes', 'Ajustes de caja', 'egreso', 120],
];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql, replacements) => queryInterface.sequelize.query(sql, { transaction, replacements });

      // Familias para cobrar
      await q(`CREATE TABLE IF NOT EXISTS families (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(120) NOT NULL,
        source VARCHAR(20),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        deleted_at TIMESTAMPTZ
      )`);
      await q(`CREATE TABLE IF NOT EXISTS family_people (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        family_id UUID NOT NULL REFERENCES families(id) ON UPDATE CASCADE ON DELETE CASCADE,
        member_id UUID REFERENCES members(id) ON UPDATE CASCADE ON DELETE CASCADE,
        adult_id UUID REFERENCES adults(id) ON UPDATE CASCADE ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT family_people_one_person CHECK ((member_id IS NULL) <> (adult_id IS NULL))
      )`);
      await q('CREATE INDEX IF NOT EXISTS family_people_family ON family_people (family_id)');
      await q('CREATE UNIQUE INDEX IF NOT EXISTS family_people_member_unique ON family_people (member_id) WHERE member_id IS NOT NULL');
      await q('CREATE UNIQUE INDEX IF NOT EXISTS family_people_adult_unique ON family_people (adult_id) WHERE adult_id IS NOT NULL');

      // Conceptos de la caja (los códigos del Excel)
      await q(`CREATE TABLE IF NOT EXISTS cash_concepts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code INTEGER NOT NULL,
        name VARCHAR(160) NOT NULL,
        kind VARCHAR(10) NOT NULL CHECK (kind IN ('ingreso', 'egreso')),
        category_id UUID REFERENCES categories(id) ON UPDATE CASCADE ON DELETE SET NULL,
        charge_concept VARCHAR(20),
        active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        deleted_at TIMESTAMPTZ
      )`);
      await q('CREATE UNIQUE INDEX IF NOT EXISTS cash_concepts_code_unique ON cash_concepts (code) WHERE deleted_at IS NULL');

      // Cargos: de un protagonista o de un adulto
      await q('ALTER TABLE charges ALTER COLUMN member_id DROP NOT NULL');
      await q('ALTER TABLE charges ADD COLUMN IF NOT EXISTS adult_id UUID REFERENCES adults(id) ON UPDATE CASCADE ON DELETE RESTRICT');
      await q('ALTER TABLE charges ADD COLUMN IF NOT EXISTS cash_concept_id UUID REFERENCES cash_concepts(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('ALTER TABLE charges ADD COLUMN IF NOT EXISTS source VARCHAR(20)');
      await q(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'charges_one_person') THEN
          ALTER TABLE charges ADD CONSTRAINT charges_one_person CHECK ((member_id IS NULL) <> (adult_id IS NULL));
        END IF; END $$`);
      await q('CREATE INDEX IF NOT EXISTS charges_adult_id ON charges (adult_id)');
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_adult_concept_period_unique ON charges (adult_id, concept, period)
               WHERE deleted_at IS NULL AND status <> 'anulado' AND period IS NOT NULL AND adult_id IS NOT NULL`);

      // Pagos: de un protagonista, de un adulto (o de nadie en particular); pueden no tener número
      await q('ALTER TABLE payments ALTER COLUMN member_id DROP NOT NULL');
      await q('ALTER TABLE payments ALTER COLUMN receipt_number DROP NOT NULL');
      await q('ALTER TABLE payments ADD COLUMN IF NOT EXISTS adult_id UUID REFERENCES adults(id) ON UPDATE CASCADE ON DELETE RESTRICT');
      await q('ALTER TABLE payments ADD COLUMN IF NOT EXISTS source VARCHAR(20)');
      await q(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_one_person') THEN
          ALTER TABLE payments ADD CONSTRAINT payments_one_person CHECK (member_id IS NULL OR adult_id IS NULL);
        END IF; END $$`);
      await q('CREATE INDEX IF NOT EXISTS payments_adult_id ON payments (adult_id)');

      // Movimientos: concepto de la caja y origen
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS cash_concept_id UUID REFERENCES cash_concepts(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS source VARCHAR(20)');
      await q('CREATE INDEX IF NOT EXISTS transactions_source ON transactions (source) WHERE source IS NOT NULL');

      // Descuento por hermano en pesos
      await q('ALTER TABLE fee_plans ADD COLUMN IF NOT EXISTS sibling_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0');

      // Categorías para los rubros del Excel
      for (const [code, name, kind, sort] of NEW_CATEGORIES) {
        await q(
          `INSERT INTO categories (id, code, name, kind, active, sort_order, created_at, updated_at)
           SELECT gen_random_uuid(), :code, :name, :kind, true, :sort, now(), now()
           WHERE NOT EXISTS (SELECT 1 FROM categories WHERE code = :code)`,
          { code, name, kind, sort },
        );
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql, replacements) => queryInterface.sequelize.query(sql, { transaction, replacements });
      await q('DELETE FROM payment_allocations WHERE charge_id IN (SELECT id FROM charges WHERE adult_id IS NOT NULL)');
      await q('DELETE FROM charges WHERE adult_id IS NOT NULL');
      await q('UPDATE transactions SET payment_id = NULL WHERE payment_id IN (SELECT id FROM payments WHERE member_id IS NULL OR receipt_number IS NULL)');
      await q('DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE member_id IS NULL OR receipt_number IS NULL)');
      await q('DELETE FROM payments WHERE member_id IS NULL OR receipt_number IS NULL');
      await q('ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_one_person');
      await q('ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_one_person');
      await q('DROP INDEX IF EXISTS charges_adult_concept_period_unique');
      await q('ALTER TABLE charges DROP COLUMN IF EXISTS adult_id');
      await q('ALTER TABLE charges DROP COLUMN IF EXISTS cash_concept_id');
      await q('ALTER TABLE charges DROP COLUMN IF EXISTS source');
      await q('ALTER TABLE charges ALTER COLUMN member_id SET NOT NULL');
      await q('ALTER TABLE payments DROP COLUMN IF EXISTS adult_id');
      await q('ALTER TABLE payments DROP COLUMN IF EXISTS source');
      await q('ALTER TABLE payments ALTER COLUMN member_id SET NOT NULL');
      await q('ALTER TABLE payments ALTER COLUMN receipt_number SET NOT NULL');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS cash_concept_id');
      await q('DROP INDEX IF EXISTS transactions_source');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS source');
      await q('ALTER TABLE fee_plans DROP COLUMN IF EXISTS sibling_discount_amount');
      await q('DROP TABLE IF EXISTS cash_concepts');
      await q('DROP TABLE IF EXISTS family_people');
      await q('DROP TABLE IF EXISTS families');
      await q(
        `DELETE FROM categories c WHERE c.code IN (:codes)
           AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.category_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM budget_lines b WHERE b.category_id = c.id)`,
        { codes: NEW_CATEGORIES.map((c) => c[0]) },
      );
    });
  },
};
