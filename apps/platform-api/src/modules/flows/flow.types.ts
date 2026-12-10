/** Automation flow definition (re-implemented from the askin flow concept). */

export type FlowTriggerType = 'manual' | 'webhook' | 'schedule';

export interface FlowTrigger {
  type: FlowTriggerType;
  /** webhook: the path segment that fires this flow. */
  webhookPath?: string;
  /** schedule: a cron expression (reserved; scheduling wired in a later phase). */
  cron?: string;
}

export type FlowActionType = 'log' | 'http.request' | 'sql.read';

export interface FlowAction {
  type: FlowActionType;
  /** log: */
  message?: string;
  /** http.request: */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
  /**
   * http.request: the longest the whole call may take, 1000 to 30000 ms. Without it the call keeps
   * the default 10 s inactivity timeout (a response that keeps streaming is not cut).
   */
  timeoutMs?: number;
  /**
   * sql.read: one SELECT / WITH / VALUES / TABLE / EXPLAIN statement, run against the
   * project's own database in a READ ONLY transaction that is rolled back, through the
   * same guard as the SQL editor (#165). At most 100 rows are reported.
   */
  query?: string;
  /** continue the flow even if this action fails. */
  continueOnError?: boolean;
}

export interface FlowDefinitionInput {
  name: string;
  trigger: FlowTrigger;
  actions: FlowAction[];
  enabled?: boolean;
}

export interface FlowStepResult {
  type: FlowActionType;
  ok: boolean;
  status?: number;
  detail?: string;
  /** http.request: the first 2000 characters of the response, secret header values masked. */
  responseBody?: string;
  /** How long the step took. */
  durationMs?: number;
}
