'use strict';

/**
 * Consejo de Grupo: todos los votos valen 1. Se saca el voto «por asistencia» (un punto por Consejo del último año):
 *  - council_votes.weighting y council_vote_voters.weight dejan de existir.
 *  - En los totales de cada votación queda solo la cantidad de votos.
 * Idempotente. Al deshacer vuelven las columnas con todo en «igual» y 1 (lo que se borró no se recupera).
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q('ALTER TABLE council_votes DROP COLUMN IF EXISTS weighting');
      await q('ALTER TABLE council_vote_voters DROP COLUMN IF EXISTS weight');
      await q(`UPDATE council_votes SET tallies = (
          SELECT COALESCE(jsonb_object_agg(t.key, jsonb_build_object('count', COALESCE((t.value->>'count')::int, 0))), '{}'::jsonb)
          FROM jsonb_each(council_votes.tallies) t
        )
        WHERE EXISTS (SELECT 1 FROM jsonb_each(council_votes.tallies) t WHERE t.value ? 'weight')`);
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q(`ALTER TABLE council_votes ADD COLUMN IF NOT EXISTS weighting VARCHAR(12) NOT NULL DEFAULT 'igual' CHECK (weighting IN ('igual', 'asistencia'))`);
      await q('ALTER TABLE council_vote_voters ADD COLUMN IF NOT EXISTS weight INTEGER NOT NULL DEFAULT 1');
      await q(`UPDATE council_votes SET tallies = (
          SELECT COALESCE(jsonb_object_agg(t.key, jsonb_build_object('count', COALESCE((t.value->>'count')::int, 0), 'weight', COALESCE((t.value->>'count')::int, 0))), '{}'::jsonb)
          FROM jsonb_each(council_votes.tallies) t
        )`);
    });
  },
};
