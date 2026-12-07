'use strict';

/**
 * Lo que aprendimos en cada campamento: lo que salió bien y lo que hay que mejorar («nos costó organizarnos»),
 * para tenerlo a mano en los próximos. Cada uno lo escribe quien quiere, con su nombre. Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q(`CREATE TABLE IF NOT EXISTS camp_feedback (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        camp_id UUID NOT NULL REFERENCES camps(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        kind VARCHAR(12) NOT NULL DEFAULT 'mejorar' CHECK (kind IN ('bien', 'mejorar')),
        text VARCHAR(1000) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await q('CREATE INDEX IF NOT EXISTS camp_feedback_camp ON camp_feedback (camp_id)');
    });
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS camp_feedback');
  },
};
