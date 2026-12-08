/** Consejo de Grupo en vivo: quién estuvo y las votaciones de cada Consejo (cada uno es un acta). */
import { DataTypes, Model, type CreationOptional, type ForeignKey, type InferAttributes, type InferCreationAttributes, type NonAttribute } from 'sequelize';
import { Adult, Member, sequelize, User } from './index';
import { CouncilMinute } from './operations';

const { UUID, UUIDV4, STRING, TEXT, BOOLEAN, INTEGER, DATE, JSONB } = DataTypes;
const id = { type: UUID, defaultValue: UUIDV4, primaryKey: true };
const opts = (tableName: string, modelName: string) => ({ sequelize, tableName, modelName, paranoid: false });

/** Un presente: un adulto o un representante juvenil. Sin fila = no vino. */
export class CouncilAttendance extends Model<InferAttributes<CouncilAttendance>, InferCreationAttributes<CouncilAttendance>> {
  declare id: CreationOptional<string>;
  declare minuteId: ForeignKey<CouncilMinute['id']>;
  declare adultId: ForeignKey<Adult['id']> | null;
  declare memberId: ForeignKey<Member['id']> | null;
  /** qr = lo dio desde su cuenta con el código de la pantalla; mesa = lo marcó la mesa; codigo = entró con su código personal. */
  declare via: CreationOptional<string>;
  declare markedByUserId: ForeignKey<User['id']> | null;
  /** Código personal pendiente (hash) y hasta cuándo vale. */
  declare codeHash: CreationOptional<string | null>;
  declare codeExpiresAt: CreationOptional<Date | null>;
  /** El celular que entró con el código personal (hash del token que guarda ese celular). */
  declare deviceHash: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}
CouncilAttendance.init(
  {
    id,
    via: { type: STRING(8), allowNull: false, defaultValue: 'mesa' },
    codeHash: STRING(64),
    codeExpiresAt: DATE,
    deviceHash: STRING(64),
    createdAt: DATE,
    updatedAt: DATE,
  },
  opts('council_attendance', 'CouncilAttendance'),
);

export interface CouncilOption {
  key: string;
  label: string;
}
export type CouncilTallies = Record<string, { count: number; weight: number }>;

export class CouncilVote extends Model<InferAttributes<CouncilVote>, InferCreationAttributes<CouncilVote>> {
  declare id: CreationOptional<string>;
  declare minuteId: ForeignKey<CouncilMinute['id']>;
  declare title: string;
  declare description: string | null;
  declare options: CouncilOption[];
  declare anonymous: boolean;
  declare weighting: string;
  declare status: CreationOptional<string>;
  declare openedAt: Date;
  declare closesAt: Date;
  declare closedAt: CreationOptional<Date | null>;
  /** Integrantes, presentes y quórum al abrir la votación. */
  declare padronCount: number;
  declare presentCount: number;
  declare quorum: number;
  /** Totales por opción: cantidad de votos y suma de lo que valían. */
  declare tallies: CreationOptional<CouncilTallies>;
  declare openedByUserId: ForeignKey<User['id']> | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare voters?: NonAttribute<CouncilVoteVoter[]>;
}
CouncilVote.init(
  {
    id,
    title: { type: STRING(200), allowNull: false },
    description: TEXT,
    options: { type: JSONB, allowNull: false, defaultValue: [] },
    anonymous: { type: BOOLEAN, allowNull: false, defaultValue: true },
    weighting: { type: STRING(12), allowNull: false, defaultValue: 'igual' },
    status: { type: STRING(10), allowNull: false, defaultValue: 'abierta' },
    openedAt: { type: DATE, allowNull: false },
    closesAt: { type: DATE, allowNull: false },
    closedAt: DATE,
    padronCount: { type: INTEGER, allowNull: false },
    presentCount: { type: INTEGER, allowNull: false },
    quorum: { type: INTEGER, allowNull: false },
    tallies: { type: JSONB, allowNull: false, defaultValue: {} },
    createdAt: DATE,
    updatedAt: DATE,
  },
  opts('council_votes', 'CouncilVote'),
);

/** Quién votó y cuánto valía su voto. Qué votó, solo si la votación no es secreta. */
export class CouncilVoteVoter extends Model<InferAttributes<CouncilVoteVoter>, InferCreationAttributes<CouncilVoteVoter>> {
  declare id: CreationOptional<string>;
  declare voteId: ForeignKey<CouncilVote['id']>;
  declare adultId: ForeignKey<Adult['id']> | null;
  declare memberId: ForeignKey<Member['id']> | null;
  declare weight: number;
  declare choice: string | null;
  declare via: string;
  declare castByUserId: ForeignKey<User['id']> | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}
CouncilVoteVoter.init(
  {
    id,
    weight: { type: INTEGER, allowNull: false, defaultValue: 1 },
    choice: STRING(40),
    via: { type: STRING(8), allowNull: false, defaultValue: 'cuenta' },
    createdAt: DATE,
    updatedAt: DATE,
  },
  opts('council_vote_voters', 'CouncilVoteVoter'),
);

CouncilAttendance.belongsTo(CouncilMinute, { as: 'minute', foreignKey: 'minuteId' });
CouncilAttendance.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
CouncilAttendance.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
CouncilAttendance.belongsTo(User, { as: 'markedBy', foreignKey: 'markedByUserId' });
CouncilVote.belongsTo(CouncilMinute, { as: 'minute', foreignKey: 'minuteId' });
CouncilVote.belongsTo(User, { as: 'openedBy', foreignKey: 'openedByUserId' });
CouncilVote.hasMany(CouncilVoteVoter, { as: 'voters', foreignKey: 'voteId' });
CouncilVoteVoter.belongsTo(CouncilVote, { as: 'vote', foreignKey: 'voteId' });
CouncilVoteVoter.belongsTo(Adult, { as: 'adult', foreignKey: 'adultId' });
CouncilVoteVoter.belongsTo(Member, { as: 'member', foreignKey: 'memberId' });
CouncilVoteVoter.belongsTo(User, { as: 'castBy', foreignKey: 'castByUserId' });
