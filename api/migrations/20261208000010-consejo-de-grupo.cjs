'use strict';

/**
 * Consejo de Grupo en vivo, sobre el acta de cada Consejo:
 *  - council_minutes.session_*: la sesión abierta (con su código y QR para dar el presente).
 *  - council_attendance: quién estuvo (adulto o representante juvenil), y cómo dio el presente. Si no tiene cuenta, la
 *    mesa le da un código personal de un solo uso (se guarda solo su hash) que deja votar desde ese celular.
 *  - council_votes: cada votación, con su tiempo, si es secreta y si todos valen lo mismo o pesa la asistencia. En una
 *    votación secreta solo se guardan los totales por opción.
 *  - council_vote_voters: quién votó (y qué, solo si no es secreta) y cuánto valía su voto.
 *  - Permiso nuevo council (ver / conducir): conduce la Jefatura de Grupo y Secretaría; ven los adultos con rol.
 * Idempotente.
 */
const VIEWERS = ['jefe_unidad', 'educador', 'tesoreria', 'finanzas_unidad', 'programa', 'intendencia'];
const MANAGERS = ['jefatura', 'secretaria'];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql, replacements) => queryInterface.sequelize.query(sql, { transaction, replacements });
      await q(`ALTER TABLE council_minutes
        ADD COLUMN IF NOT EXISTS session_status VARCHAR(10) CHECK (session_status IN ('abierta', 'cerrada')),
        ADD COLUMN IF NOT EXISTS session_code VARCHAR(8),
        ADD COLUMN IF NOT EXISTS session_opened_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS session_closed_at TIMESTAMPTZ`);
      await q(`CREATE INDEX IF NOT EXISTS council_minutes_session_code ON council_minutes (session_code) WHERE session_code IS NOT NULL`);

      await q(`CREATE TABLE IF NOT EXISTS council_attendance (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        minute_id UUID NOT NULL REFERENCES council_minutes(id) ON DELETE CASCADE,
        adult_id UUID REFERENCES adults(id) ON DELETE CASCADE,
        member_id UUID REFERENCES members(id) ON DELETE CASCADE,
        via VARCHAR(8) NOT NULL DEFAULT 'mesa' CHECK (via IN ('qr', 'mesa', 'codigo')),
        marked_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        code_hash VARCHAR(64),
        code_expires_at TIMESTAMPTZ,
        device_hash VARCHAR(64),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK ((adult_id IS NULL) <> (member_id IS NULL))
      )`);
      await q('CREATE UNIQUE INDEX IF NOT EXISTS council_attendance_adult ON council_attendance (minute_id, adult_id) WHERE adult_id IS NOT NULL');
      await q('CREATE UNIQUE INDEX IF NOT EXISTS council_attendance_member ON council_attendance (minute_id, member_id) WHERE member_id IS NOT NULL');
      await q('CREATE INDEX IF NOT EXISTS council_attendance_code ON council_attendance (code_hash) WHERE code_hash IS NOT NULL');
      await q('CREATE INDEX IF NOT EXISTS council_attendance_device ON council_attendance (device_hash) WHERE device_hash IS NOT NULL');

      await q(`CREATE TABLE IF NOT EXISTS council_votes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        minute_id UUID NOT NULL REFERENCES council_minutes(id) ON DELETE CASCADE,
        title VARCHAR(200) NOT NULL,
        description TEXT,
        options JSONB NOT NULL DEFAULT '[]',
        anonymous BOOLEAN NOT NULL DEFAULT true,
        weighting VARCHAR(12) NOT NULL DEFAULT 'igual' CHECK (weighting IN ('igual', 'asistencia')),
        status VARCHAR(10) NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta', 'cerrada')),
        opened_at TIMESTAMPTZ NOT NULL,
        closes_at TIMESTAMPTZ NOT NULL,
        closed_at TIMESTAMPTZ,
        padron_count INTEGER NOT NULL,
        present_count INTEGER NOT NULL,
        quorum INTEGER NOT NULL,
        tallies JSONB NOT NULL DEFAULT '{}',
        opened_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await q('CREATE INDEX IF NOT EXISTS council_votes_minute ON council_votes (minute_id)');

      await q(`CREATE TABLE IF NOT EXISTS council_vote_voters (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        vote_id UUID NOT NULL REFERENCES council_votes(id) ON DELETE CASCADE,
        adult_id UUID REFERENCES adults(id) ON DELETE CASCADE,
        member_id UUID REFERENCES members(id) ON DELETE CASCADE,
        weight INTEGER NOT NULL DEFAULT 1,
        choice VARCHAR(40),
        via VARCHAR(8) NOT NULL DEFAULT 'cuenta' CHECK (via IN ('cuenta', 'codigo')),
        cast_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK ((adult_id IS NULL) <> (member_id IS NULL))
      )`);
      await q('CREATE UNIQUE INDEX IF NOT EXISTS council_vote_voters_adult ON council_vote_voters (vote_id, adult_id) WHERE adult_id IS NOT NULL');
      await q('CREATE UNIQUE INDEX IF NOT EXISTS council_vote_voters_member ON council_vote_voters (vote_id, member_id) WHERE member_id IS NOT NULL');

      for (const action of ['view', 'edit']) {
        await q(
          `INSERT INTO permissions (id, module, action, created_at, updated_at)
           VALUES (gen_random_uuid(), 'council', :action, now(), now())
           ON CONFLICT (module, action) DO NOTHING`,
          { action },
        );
        const roles = action === 'edit' ? MANAGERS : [...MANAGERS, ...VIEWERS];
        await q(
          `INSERT INTO role_permissions (id, role_id, permission_id, unit_limited, created_at, updated_at)
           SELECT gen_random_uuid(), r.id, p.id, false, now(), now()
           FROM roles r, permissions p
           WHERE r.key IN (:roles) AND r.deleted_at IS NULL AND p.module = 'council' AND p.action = :action
           ON CONFLICT (role_id, permission_id) DO NOTHING`,
          { action, roles },
        );
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q(`DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE module = 'council')`);
      await q(`DELETE FROM permissions WHERE module = 'council'`);
      await q('DROP TABLE IF EXISTS council_vote_voters');
      await q('DROP TABLE IF EXISTS council_votes');
      await q('DROP TABLE IF EXISTS council_attendance');
      await q(`ALTER TABLE council_minutes
        DROP COLUMN IF EXISTS session_status, DROP COLUMN IF EXISTS session_code,
        DROP COLUMN IF EXISTS session_opened_at, DROP COLUMN IF EXISTS session_closed_at`);
    });
  },
};
