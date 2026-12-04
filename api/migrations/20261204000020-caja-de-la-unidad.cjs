'use strict';

/**
 * Caja de la unidad y fondo de programa:
 *  - fee_plans.program_share: de cada cuota, cuánto va al fondo de programa de la unidad del protagonista.
 *  - transactions.program_fund_year: la transferencia del Grupo a la unidad es la entrega del fondo de ese año.
 *  - camps.paid_by_fund: el campamento lo paga el fondo de programa de la unidad (a los chicos no se les cobra).
 *  - La caja de la unidad la ven todos los educadores de la unidad (contabilidad: ver, limitado a su unidad) y la
 *    manejan el Jefe de Unidad (ver, cargar y editar, limitado a su unidad) y quien lleva las finanzas de la unidad.
 * Idempotente.
 */
const GRANTS = [
  ['educador', 'accounting', 'view'],
  ['jefe_unidad', 'accounting', 'view'],
  ['jefe_unidad', 'accounting', 'create'],
  ['jefe_unidad', 'accounting', 'edit'],
];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql, replacements) => queryInterface.sequelize.query(sql, { transaction, replacements });
      await q('ALTER TABLE fee_plans ADD COLUMN IF NOT EXISTS program_share NUMERIC(12,2) NOT NULL DEFAULT 0');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS program_fund_year INTEGER');
      await q('ALTER TABLE camps ADD COLUMN IF NOT EXISTS paid_by_fund BOOLEAN NOT NULL DEFAULT false');
      for (const [role, module, action] of GRANTS) {
        await q(
          `INSERT INTO role_permissions (id, role_id, permission_id, unit_limited, created_at, updated_at)
           SELECT gen_random_uuid(), r.id, p.id, true, now(), now()
           FROM roles r, permissions p
           WHERE r.key = :role AND r.deleted_at IS NULL AND p.module = :module AND p.action = :action
           ON CONFLICT (role_id, permission_id) DO NOTHING`,
          { role, module, action },
        );
      }
    });
  },
  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q('ALTER TABLE camps DROP COLUMN IF EXISTS paid_by_fund');
    await q('ALTER TABLE transactions DROP COLUMN IF EXISTS program_fund_year');
    await q('ALTER TABLE fee_plans DROP COLUMN IF EXISTS program_share');
  },
};
