'use strict';

/**
 * Presupuesto del campamento como una planilla de costos: cada línea puede llevar su sección (Cena, Almuerzo…),
 * precio unitario y cantidad (el total se calcula), cuánto es por persona y una nota («confirmar precio»).
 * Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS section VARCHAR(60)');
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12,2)');
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS quantity NUMERIC(10,2)');
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS per_person NUMERIC(8,2)');
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS notes VARCHAR(200)');
    await q('ALTER TABLE camp_budget_lines ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0');
  },
  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    for (const c of ['sort_order', 'notes', 'per_person', 'quantity', 'unit_price', 'section']) await q(`ALTER TABLE camp_budget_lines DROP COLUMN IF EXISTS ${c}`);
  },
};
