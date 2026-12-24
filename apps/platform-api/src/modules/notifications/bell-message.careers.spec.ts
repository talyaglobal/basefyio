import { bellMessage } from './bell-message';

describe('bell: new job application', () => {
  it('names the role and the reference, links the console, never the applicant', () => {
    const msg = bellMessage({
      eventId: 'e', traceId: 't', emittedAt: '', feature: 'realtime_phase1',
      entityType: 'job_application', action: 'created', entityId: 'a1',
      payload: { reference: 'BF-ABC123', postingTitle: 'Backend Engineer' },
    });
    expect(msg).toEqual({
      type: 'job_application',
      kind: 'JOB_APPLICATION_CREATED',
      params: { role: 'Backend Engineer', reference: 'BF-ABC123' },
      title: 'New job application',
      message: 'A new application for "Backend Engineer" arrived (BF-ABC123).',
      href: '/console/careers?application=a1',
    });
  });
});
