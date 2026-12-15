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

export type RealtimeAction =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'status_changed'
  | 'reporter_notified'
  | 'comment_added'
  | 'comment_updated'
  | 'comment_deleted'
  | 'invite_sent'
  | 'invite_accepted'
  | 'invite_declined'
  | 'member_removed'
  | 'moved'
  | 'restored'
  | 'activity_appended'
  | 'plan_changed'
  | 'subscription_canceled'
  | 'subscription_resumed';

export interface RealtimeEventEnvelope {
  eventId: string;
  traceId: string;
  emittedAt: string;
  feature: 'realtime_phase1';
  entityType: RealtimeEntityType;
  action: RealtimeAction;
  entityId: string;
  actorUserId?: string;
  teamId?: string;
  projectId?: string;
  userIds?: string[];
  payload?: Record<string, unknown>;
}
