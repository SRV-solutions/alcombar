export interface CouncilOption {
  key: string;
  label: string;
}
export type Tallies = Record<string, { count: number }>;

export interface CouncilVoteView {
  id: string;
  title: string;
  description: string | null;
  options: CouncilOption[];
  anonymous: boolean;
  status: 'abierta' | 'cerrada';
  openedAt: string;
  closesAt: string;
  closedAt: string | null;
  padronCount: number;
  presentCount: number;
  quorum: number;
  votersCount: number;
  /** Recién cuando cierra. */
  tallies: Tallies | null;
  /** Solo para la mesa: quién votó (y qué, si no es secreta). */
  voters?: { key: string; name: string; via: string; choice: string | null }[];
}

/** Solo cuentan la Jefatura de Grupo, los educadores y los representantes juveniles. */
export interface Quorum {
  /** Integrantes que cuentan para el quórum. */
  members: number;
  /** Presentes que cuentan. */
  present: number;
  needed: number;
  reached: boolean;
  /** Presentes que no suman al quórum (equipos de apoyo y otros adultos); votan igual. */
  others: number;
}

export interface RollRow {
  key: string;
  adultId: string | null;
  memberId: string | null;
  name: string;
  detail: string;
  group: string;
  groupOrder: number;
  hasAccount: boolean;
  /** Si suma al quórum. */
  quorum: boolean;
  inRoll: boolean;
  present: boolean;
  via: 'qr' | 'mesa' | 'codigo' | null;
  presentAt: string | null;
  codePending: boolean;
  codeUsed: boolean;
  /** Consejos a los que vino en el último año, contando este si está presente. */
  attended: number;
}

export interface DeskData {
  minute: {
    id: string;
    number: number;
    year: number;
    date: string;
    kind: string;
    title: string;
    status: string;
    sessionStatus: 'abierta' | 'cerrada' | null;
    sessionCode: string | null;
    sessionOpenedAt: string | null;
    sessionClosedAt: string | null;
  };
  canManage: boolean;
  canEditMinute: boolean;
  /** Solo el superadmin: borrar el Consejo y cualquier votación (para limpiar pruebas). */
  canDelete: boolean;
  roll: RollRow[];
  quorum: Quorum;
  votes: CouncilVoteView[];
  serverNow: string;
}

export interface CouncilRow {
  id: string;
  number: number;
  year: number;
  date: string;
  kind: string;
  title: string;
  status: string;
  sessionStatus: 'abierta' | 'cerrada' | null;
  present: number;
  votes: number;
}

export interface RoomVote extends CouncilVoteView {
  voted: boolean;
  myChoice: string | null;
}
export interface RoomData {
  minute: { id: string; title: string; date: string; label: string };
  sessionStatus: 'abierta' | 'cerrada';
  signedIn: boolean;
  me: { name: string; inRoll: boolean; present: boolean; via: 'cuenta' | 'codigo' } | null;
  quorum?: Quorum;
  vote?: RoomVote | null;
  results?: RoomVote[];
  serverNow?: string;
}
