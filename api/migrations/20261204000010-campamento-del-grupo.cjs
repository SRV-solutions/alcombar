'use strict';

/**
 * Campamento largo del Grupo:
 *  - app_settings: ajustes del Grupo (por ahora el «día modelo» de los campamentos, que define Jefatura).
 *  - camps.parent_camp_id: el campamento de una unidad cuelga del campamento del Grupo (el anual).
 *  - camp_days: la grilla común de cada día de un campamento (la que baja Jefatura): unidad de servicio, valor o
 *    testimonio del día y los momentos de todos (diana, comidas, izado, arrío, celebración, silencio).
 *  - Jefatura de Grupo crea y edita los campamentos del Grupo (camps:create y camps:edit para todo el Grupo).
 * Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql, replacements) => queryInterface.sequelize.query(sql, { transaction, replacements });
      await q(`CREATE TABLE IF NOT EXISTS app_settings (
        key VARCHAR(60) PRIMARY KEY,
        value JSONB NOT NULL,
        updated_by_user_id UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await q('ALTER TABLE camps ADD COLUMN IF NOT EXISTS parent_camp_id UUID REFERENCES camps(id) ON UPDATE CASCADE ON DELETE SET NULL');
      await q('CREATE INDEX IF NOT EXISTS camps_parent_camp_id ON camps (parent_camp_id)');
      await q(`CREATE TABLE IF NOT EXISTS camp_days (
        id UUID PRIMARY KEY,
        camp_id UUID NOT NULL REFERENCES camps(id) ON UPDATE CASCADE ON DELETE CASCADE,
        date DATE NOT NULL,
        service_unit_ids JSONB NOT NULL DEFAULT '[]',
        service_text VARCHAR(80),
        theme VARCHAR(200),
        items JSONB NOT NULL DEFAULT '[]',
        notes VARCHAR(500),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (camp_id, date)
      )`);
      for (const action of ['create', 'edit']) {
        await q(
          `INSERT INTO role_permissions (id, role_id, permission_id, unit_limited, created_at, updated_at)
           SELECT gen_random_uuid(), r.id, p.id, false, now(), now()
           FROM roles r, permissions p
           WHERE r.key = 'jefatura' AND r.deleted_at IS NULL AND p.module = 'camps' AND p.action = :action
           ON CONFLICT (role_id, permission_id) DO NOTHING`,
          { action },
        );
      }
    });
  },
  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q('DROP TABLE IF EXISTS camp_days');
    await q('ALTER TABLE camps DROP COLUMN IF EXISTS parent_camp_id');
    await q('DROP TABLE IF EXISTS app_settings');
  },
};
