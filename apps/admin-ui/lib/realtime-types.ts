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
export interface RealtimeProjectStatus {
  /** Open streams for this project on the API server that answered (each server counts its own). */
  connectionsOnThisServer: number;
  rlsFilter: 'all' | 'jwt' | 'off';
  heartbeatSeconds: number;
  replay: { windowSeconds: number; maxEvents: number };
  presence: { ttlSeconds: number; keyMaxLength: number; metaMaxBytes: number };
  broadcast: { maxBytes: number; ratePerMin: number; projectRatePerMin: number; requireJwt: boolean } | null;
  sources: { events: string[]; silent: string[] };
}
