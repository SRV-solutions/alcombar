'use strict';

/**
 * Cuotas del campamento (el anual del Grupo): Administración pone el precio y en qué cuotas se paga, con su vencimiento.
 *  - camps.adult_cost: precio para los adultos que van (los chicos pagan camps.cost).
 *  - camps.sibling_discount: cuánto menos paga cada hermano (el mayor paga entero), en pesos.
 *  - camps.installments: las cuotas para un chico a precio entero, [{ dueDate, amount }]; vacío = un solo pago (como antes).
 *    Los campamentos de cada unidad que cuelgan del del Grupo usan las cuotas del del Grupo.
 *  - camp_enrollments.sibling_discount: el descuento por hermano que le toca a esa inscripción (lo calcula la app).
 *  - charges.camp_enrollment_id + charges.installment: cada cuota del campamento es un cargo de la inscripción
 *    (la regla de «un cargo por persona y campamento» pasa a ser por cuota).
 * Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q('ALTER TABLE camps ADD COLUMN IF NOT EXISTS adult_cost NUMERIC(12,2) NOT NULL DEFAULT 0');
      await q('ALTER TABLE camps ADD COLUMN IF NOT EXISTS sibling_discount NUMERIC(12,2) NOT NULL DEFAULT 0');
      await q(`ALTER TABLE camps ADD COLUMN IF NOT EXISTS installments JSONB NOT NULL DEFAULT '[]'::jsonb`);
      await q('ALTER TABLE camp_enrollments ADD COLUMN IF NOT EXISTS sibling_discount NUMERIC(12,2) NOT NULL DEFAULT 0');
      await q('ALTER TABLE charges ADD COLUMN IF NOT EXISTS camp_enrollment_id UUID REFERENCES camp_enrollments(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('ALTER TABLE charges ADD COLUMN IF NOT EXISTS installment INTEGER');
      await q('CREATE INDEX IF NOT EXISTS charges_camp_enrollment ON charges (camp_enrollment_id) WHERE camp_enrollment_id IS NOT NULL');
      // Un cargo por persona, campamento y cuota (antes era uno solo por persona y campamento)
      await q('DROP INDEX IF EXISTS charges_member_camp_unique');
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_member_camp_installment_unique ON charges (member_id, camp_id, (COALESCE(installment, 0)))
               WHERE deleted_at IS NULL AND status <> 'anulado' AND camp_id IS NOT NULL AND member_id IS NOT NULL`);
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_adult_camp_installment_unique ON charges (adult_id, camp_id, (COALESCE(installment, 0)))
               WHERE deleted_at IS NULL AND status <> 'anulado' AND camp_id IS NOT NULL AND adult_id IS NOT NULL`);
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q('DROP INDEX IF EXISTS charges_adult_camp_installment_unique');
      await q('DROP INDEX IF EXISTS charges_member_camp_installment_unique');
      await q(`CREATE UNIQUE INDEX IF NOT EXISTS charges_member_camp_unique ON charges (member_id, camp_id)
               WHERE deleted_at IS NULL AND status <> 'anulado' AND camp_id IS NOT NULL`);
      await q('DROP INDEX IF EXISTS charges_camp_enrollment');
      await q('ALTER TABLE charges DROP COLUMN IF EXISTS installment');
      await q('ALTER TABLE charges DROP COLUMN IF EXISTS camp_enrollment_id');
      await q('ALTER TABLE camp_enrollments DROP COLUMN IF EXISTS sibling_discount');
      await q('ALTER TABLE camps DROP COLUMN IF EXISTS installments');
      await q('ALTER TABLE camps DROP COLUMN IF EXISTS sibling_discount');
      await q('ALTER TABLE camps DROP COLUMN IF EXISTS adult_cost');
    });
  },
};
