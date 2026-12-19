'use strict';

/**
 * Gastos pagados por un educador o educadora de su bolsillo:
 *  - transactions.paid_by_adult_id: quién lo pagó (null = salió de la cuenta).
 *  - transactions.reimbursement: 'pendiente' (hay que devolvérselo de la cuenta del gasto, por ejemplo el fondo de la
 *    unidad), 'devuelto' (ya se le devolvió) o 'donado' (no quiere que se lo devuelvan).
 *  - transactions.reimbursed_at: cuándo se le devolvió.
 *  - transactions.donation_of_id: si lo donó, la donación (un ingreso en la misma cuenta) apunta al gasto que cubre;
 *    así la caja no baja y el campamento muestra el gasto y la donación.
 * Gastos del campamento enlazados a su línea del presupuesto (para ver si salió más caro o más barato y por qué):
 *  - transactions.camp_budget_line_id: la línea del presupuesto («3 kg de carne»).
 *  - transactions.quantity: cuánto se compró (para comparar el precio unitario).
 *  - transactions.budget_note: por qué salió distinto de lo previsto.
 * Idempotente. Al deshacer se borran las donaciones automáticas y las columnas.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS paid_by_adult_id UUID REFERENCES adults(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reimbursement VARCHAR(12)');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reimbursed_at DATE');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS donation_of_id UUID REFERENCES transactions(id) ON UPDATE CASCADE ON DELETE CASCADE');
      await q(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_reimbursement_check') THEN
          ALTER TABLE transactions ADD CONSTRAINT transactions_reimbursement_check CHECK (reimbursement IS NULL OR reimbursement IN ('pendiente', 'devuelto', 'donado'));
        END IF; END $$`);
      await q('CREATE INDEX IF NOT EXISTS transactions_paid_by_adult ON transactions (paid_by_adult_id) WHERE paid_by_adult_id IS NOT NULL');
      await q('CREATE INDEX IF NOT EXISTS transactions_donation_of ON transactions (donation_of_id) WHERE donation_of_id IS NOT NULL');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS camp_budget_line_id UUID REFERENCES camp_budget_lines(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS quantity NUMERIC(12,3)');
      await q('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS budget_note VARCHAR(300)');
      await q('CREATE INDEX IF NOT EXISTS transactions_camp_budget_line ON transactions (camp_budget_line_id) WHERE camp_budget_line_id IS NOT NULL');
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q('DROP INDEX IF EXISTS transactions_camp_budget_line');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS budget_note');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS quantity');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS camp_budget_line_id');
      await q('DELETE FROM transactions WHERE donation_of_id IS NOT NULL');
      await q('ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_reimbursement_check');
      await q('DROP INDEX IF EXISTS transactions_paid_by_adult');
      await q('DROP INDEX IF EXISTS transactions_donation_of');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS donation_of_id');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS reimbursed_at');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS reimbursement');
      await q('ALTER TABLE transactions DROP COLUMN IF EXISTS paid_by_adult_id');
    });
  },
};
