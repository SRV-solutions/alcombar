'use strict';

/**
 * El camión del campamento: la lista de lo que lleva (mesas, tablones, caballetes…) y los controles al cargar y al
 * descargar, para que vuelva todo.
 *  - camps.truck_adult_ids: los adultos que Jefatura pone a cargo del camión (pueden hacer los controles).
 *  - camp_truck_lines: cada cosa de la lista, con su cantidad (del inventario o escrita a mano).
 *  - camp_truck_checks: un control por etapa (salida, llegada, regreso, vuelta): cuándo empezó y si se cerró.
 *  - camp_truck_counts: lo contado en cada control: cuántas están y cuántas rotas (las que faltan salen de ahí).
 * Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q("ALTER TABLE camps ADD COLUMN IF NOT EXISTS truck_adult_ids JSONB NOT NULL DEFAULT '[]'::jsonb");
      await q(`CREATE TABLE IF NOT EXISTS camp_truck_lines (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        camp_id UUID NOT NULL REFERENCES camps(id) ON DELETE CASCADE,
        item_id UUID REFERENCES items(id) ON DELETE SET NULL,
        name VARCHAR(160) NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
        owner_unit_id UUID REFERENCES units(id) ON DELETE SET NULL,
        notes VARCHAR(300),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await q('CREATE INDEX IF NOT EXISTS camp_truck_lines_camp ON camp_truck_lines (camp_id)');
      await q(`CREATE TABLE IF NOT EXISTS camp_truck_checks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        camp_id UUID NOT NULL REFERENCES camps(id) ON DELETE CASCADE,
        stage VARCHAR(20) NOT NULL,
        started_at TIMESTAMPTZ,
        started_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        closed_at TIMESTAMPTZ,
        closed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (camp_id, stage)
      )`);
      await q(`CREATE TABLE IF NOT EXISTS camp_truck_counts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        check_id UUID NOT NULL REFERENCES camp_truck_checks(id) ON DELETE CASCADE,
        line_id UUID NOT NULL REFERENCES camp_truck_lines(id) ON DELETE CASCADE,
        count INTEGER NOT NULL CHECK (count >= 0),
        broken INTEGER NOT NULL DEFAULT 0 CHECK (broken >= 0),
        notes VARCHAR(300),
        checked_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (check_id, line_id)
      )`);
    });
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS camp_truck_counts');
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS camp_truck_checks');
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS camp_truck_lines');
    await queryInterface.sequelize.query('ALTER TABLE camps DROP COLUMN IF EXISTS truck_adult_ids');
  },
};
