'use strict';

/**
 * Colores, como en la planilla del Grupo:
 *  - meeting_items.color: el color de cada momento del cronograma (de un sábado o de un día de campamento).
 *  - saturdays.color: el color de un sábado en el calendario anual.
 * Los momentos de la grilla del Grupo y del día modelo guardan el color dentro de su JSON (no hace falta columna).
 * Es una clave de la paleta (verde, celeste, lila…), no un color libre. Idempotente.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE meeting_items ADD COLUMN IF NOT EXISTS color VARCHAR(16)');
    await queryInterface.sequelize.query('ALTER TABLE saturdays ADD COLUMN IF NOT EXISTS color VARCHAR(16)');
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE saturdays DROP COLUMN IF EXISTS color');
    await queryInterface.sequelize.query('ALTER TABLE meeting_items DROP COLUMN IF EXISTS color');
  },
};
