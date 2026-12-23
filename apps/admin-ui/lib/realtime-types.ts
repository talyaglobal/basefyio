export type RealtimeEntityType =
  | 'feedback'
  | 'feedback_comment'
  | 'team'
  | 'team_invite'
  | 'team_member'
  | 'project'
  | 'project_activity'
  | 'project_change'
  | 'team_change'
  | 'user_change'
  | 'project_folder'
  | 'project_tag'
  | 'billing'
  | 'job_application';

export interface RealtimeEventEnvelope {
  eventId: string;
  traceId: string;
  emittedAt: string;
  feature: 'realtime_phase1';
  entityType: RealtimeEntityType;
  action: string;
  entityId: string;
  actorUserId?: string;
  teamId?: string;
  projectId?: string;
  userIds?: string[];
  payload?: Record<string, unknown>;
}


/** `GET /projects/:id/realtime-bindings/status`: the limits in force for a project's realtime. */
export type RealtimeEventSource = 'api' | 'database_log';

/** Realtime from the database log. `available: false` means the capability is hidden for this project. */
export interface RealtimeDatabaseStatus {
  available: boolean;
  blockedBy: string | null;
  /** The source in effect now (`database_log` only while a stream is live). */
  source: RealtimeEventSource;
  /** The source the project asked for. */
  requested?: RealtimeEventSource;
  stream: { state: string; live: boolean; startedAt: string | null } | null;
  lastGap: { at: string; reason: string } | null;
  limits: {
    eventsPerSecond: number;
    burst: number;
    changesPerTransactionPerTable: number;
    maxEventBytes: number;
    maxStreams: number | null;
  } | null;
  delivery?: string;
}

export interface RealtimeProjectStatus {
  /** Absent on older servers. */
  database?: RealtimeDatabaseStatus;
  /** Open streams for this project on the API server that answered (each server counts its own). */
  connectionsOnThisServer: number;
  rlsFilter: 'all' | 'jwt' | 'off';
  heartbeatSeconds: number;
  replay: { windowSeconds: number; maxEvents: number };
  presence: { ttlSeconds: number; keyMaxLength: number; metaMaxBytes: number };
  broadcast: { maxBytes: number; ratePerMin: number; projectRatePerMin: number; requireJwt: boolean } | null;
  sources: { events: string[]; silent: string[] };
}

/** Who a channel access rule names (#437): the service key, a signed-in user, or the anon key alone. */
export type ChannelActor = 'service' | 'authenticated' | 'anon';
export type ChannelAction = 'join' | 'send' | 'presence';
export type ChannelAccess = Record<ChannelAction, ChannelActor[]>;
export interface ChannelRule extends ChannelAccess {
  pattern: string;
}

/** `GET/PUT /projects/:id/realtime-bindings/channel-access`. */
export interface ChannelAccessSettings {
  enabled: boolean;
  /** Stored default for channels no rule matches; null = the conservative default (`effectiveDefault`). */
  default: ChannelAccess | null;
  effectiveDefault: ChannelAccess;
  rules: ChannelRule[];
  limits: { maxRules: number; maxPatternLength: number; maxWildcards: number };
}

export interface ChannelAccessInput {
  enabled: boolean;
  default?: ChannelAccess | null;
  rules: ChannelRule[];
}
