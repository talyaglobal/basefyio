import {
  canTransition,
  completedState,
  failedState,
  initialProvisioningState,
  isProvisioningStuck,
  isSetupStatus,
  parseProvisioningState,
  provisioningErrorMessage,
  publicProvisioning,
  withStep,
  PROVISIONING_STUCK_AFTER_MS,
} from './project-provisioning-state';

const T0 = new Date('2026-12-07T10:00:00.000Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

describe('provisioning state machine', () => {
  it('starts with every step pending', () => {
    const doc = initialProvisioningState(T0, { replica: 'api-1', input: { starter: 'CRM' } });
    expect(doc).toMatchObject({ version: 1, startedAt: T0.toISOString(), replica: 'api-1', attempt: 1, input: { starter: 'CRM' } });
    expect(Object.values(doc.steps).map((s) => s.state)).toEqual(['pending', 'pending', 'pending']);
  });

  it('moves a step pending → running → done and stamps the times', () => {
    let doc = initialProvisioningState(T0);
    doc = withStep(doc, 'database', 'running', at(1));
    doc = withStep(doc, 'database', 'done', at(5));
    expect(doc.steps.database).toEqual({ state: 'done', startedAt: at(1).toISOString(), finishedAt: at(5).toISOString() });
  });

  it('never changes a finished step', () => {
    expect(canTransition('done', 'running')).toBe(false);
    expect(canTransition('failed', 'done')).toBe(false);
    expect(canTransition('running', 'pending')).toBe(false);
    const doc = withStep(initialProvisioningState(T0), 'authentication', 'failed', at(2));
    expect(withStep(doc, 'authentication', 'done', at(3))).toBe(doc);
  });

  it('completes every step and clears the error', () => {
    const doc = completedState(withStep(initialProvisioningState(T0), 'database', 'running', at(1)), at(9));
    expect(Object.values(doc.steps).every((s) => s.state === 'done')).toBe(true);
    expect(doc.finishedAt).toBe(at(9).toISOString());
    expect(doc.error).toBeUndefined();
  });

  it('fails the running steps and leaves untouched ones pending', () => {
    let doc = initialProvisioningState(T0);
    doc = withStep(doc, 'database', 'running', at(1));
    doc = withStep(doc, 'authentication', 'running', at(1));
    doc = withStep(doc, 'authentication', 'done', at(2));
    doc = failedState(doc, 'Project setup failed: disk full', at(3));
    expect(doc.steps.database.state).toBe('failed');
    expect(doc.steps.authentication.state).toBe('done');
    expect(doc.steps.api.state).toBe('pending');
    expect(doc.error).toBe('Project setup failed: disk full');
  });

  it('parses only its own documents', () => {
    expect(parseProvisioningState(null)).toBeNull();
    expect(parseProvisioningState({ version: 2 })).toBeNull();
    expect(parseProvisioningState('x')).toBeNull();
    const doc = JSON.parse(JSON.stringify(initialProvisioningState(T0)));
    expect(parseProvisioningState(doc)).toEqual(doc);
  });
});

describe('isProvisioningStuck', () => {
  const doc = initialProvisioningState(T0);
  it('is stuck only after ten minutes of PROVISIONING', () => {
    const row = { status: 'PROVISIONING', updatedAt: T0, provisioningState: doc };
    expect(isProvisioningStuck(row, new Date(T0.getTime() + PROVISIONING_STUCK_AFTER_MS))).toBe(false);
    expect(isProvisioningStuck(row, new Date(T0.getTime() + PROVISIONING_STUCK_AFTER_MS + 1))).toBe(true);
  });
  it('ignores every other status', () => {
    for (const status of ['ACTIVE', 'FAILED', 'PAUSED', 'DELETED']) {
      expect(isProvisioningStuck({ status, updatedAt: T0, provisioningState: doc }, at(3600))).toBe(false);
    }
  });
  it('falls back to updatedAt without a readable document', () => {
    expect(isProvisioningStuck({ status: 'PROVISIONING', updatedAt: T0, provisioningState: null }, at(601))).toBe(true);
    expect(isProvisioningStuck({ status: 'PROVISIONING', updatedAt: T0, provisioningState: null }, at(30))).toBe(false);
  });
});

describe('provisioningErrorMessage', () => {
  it('keeps the first line and hides connection strings and passwords', () => {
    expect(provisioningErrorMessage(new Error('connect to postgresql://admin:s3cret@db:5432/x failed\nstack'))).toBe(
      'Project setup failed: connect to [connection] failed',
    );
    expect(provisioningErrorMessage(new Error('auth failed password=hunter2'))).toBe(
      'Project setup failed: auth failed password=[hidden]',
    );
  });
  it('reads Nest exception responses and caps the length', () => {
    expect(provisioningErrorMessage({ response: { message: ['a', 'b'] } })).toBe('Project setup failed: a; b');
    expect(provisioningErrorMessage(new Error('x'.repeat(1000))).length).toBe(300);
    expect(provisioningErrorMessage(undefined)).toBe('Project setup failed: unknown error');
  });
});

describe('publicProvisioning', () => {
  it('reports the recorded steps while PROVISIONING', () => {
    const doc = withStep(initialProvisioningState(T0), 'database', 'running', at(1));
    const out = publicProvisioning({ status: 'PROVISIONING', provisioningState: doc });
    expect(out.steps).toEqual([
      { key: 'database', label: 'Database', state: 'running' },
      { key: 'authentication', label: 'Authentication', state: 'pending' },
      { key: 'api', label: 'API', state: 'pending' },
    ]);
    expect(out.error).toBeNull();
  });
  it('reports the reason when FAILED', () => {
    expect(publicProvisioning({ status: 'FAILED', provisioningError: 'Project setup failed: x' }).error).toBe(
      'Project setup failed: x',
    );
  });
  it('reports every step done for a ready project', () => {
    expect(publicProvisioning({ status: 'ACTIVE' }).steps.every((s) => s.state === 'done')).toBe(true);
  });
  it('knows which statuses are setup statuses', () => {
    expect(isSetupStatus('PROVISIONING')).toBe(true);
    expect(isSetupStatus('FAILED')).toBe(true);
    expect(isSetupStatus('ACTIVE')).toBe(false);
    expect(isSetupStatus(undefined)).toBe(false);
  });
});
