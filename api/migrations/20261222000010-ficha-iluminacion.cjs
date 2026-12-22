'use strict';

/**
 * Fichas de actividad: la Iluminación pasa a tener su propio lugar (opcional), al lado del Recupero.
 * Antes no existía y al importar las fichas de Word quedaba escrita adentro del Recupero.
 * Idempotente. Al deshacer se borra la columna (lo escrito en Iluminación se pierde).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('activity_sheets');
    if (!cols.illumination) {
      await queryInterface.addColumn('activity_sheets', 'illumination', { type: Sequelize.TEXT, allowNull: true });
    }
  },

  async down(queryInterface) {
    const cols = await queryInterface.describeTable('activity_sheets');
    if (cols.illumination) await queryInterface.removeColumn('activity_sheets', 'illumination');
  },
};
