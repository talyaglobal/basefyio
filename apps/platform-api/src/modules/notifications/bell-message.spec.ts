import { bellMessage, purgeWarningMessage } from './bell-message';

const bell = (entityType: string, action: string, payload: Record<string, unknown>) =>
  bellMessage({ entityType, action, entityId: 'e1', payload } as any)!;

describe('bellMessage: kind and params beside the English text', () => {
  it('stores names and codes, not sentences', () => {
    expect(bell('feedback', 'status_changed', { title: 'Button', from: 'OPEN', to: 'IN_PROGRESS', actorName: 'Ada' })).toMatchObject({
      title: 'Feedback status updated',
      message: 'Ada marked "Button" as in progress.',
      kind: 'FEEDBACK_STATUS_CHANGED',
      params: { actor: 'Ada', title: 'Button', status: 'IN_PROGRESS' },
    });
    expect(purgeWarningMessage('Shop', 5)).toMatchObject({ kind: 'PROJECT_PURGE_WARNING', params: { name: 'Shop', hours: 5 } });
  });

  it('leaves out what is not known', () => {
    expect(bell('project', 'updated', { actorName: null }).params).toEqual({});
  });

  it('a project a request opened: the members hear of it only when somebody had deactivated it', () => {
    const opened = { name: 'Shop', status: 'ACTIVE', byRequest: true };
    expect(bell('project', 'updated', opened)).toBeNull();
    expect(bell('project', 'updated', { ...opened, wasDeactivated: true, used: 3, max: 3 })).toMatchObject({
      kind: 'PROJECT_OPENED_BY_REQUEST',
      params: { name: 'Shop', used: 3, max: 3 },
      message: expect.stringContaining('3 of 3 projects'),
    });
    expect(bell('project', 'updated', { ...opened, wasDeactivated: true }).params).toEqual({ name: 'Shop' });
  });

  it('gives no kind to a reporter notice whose change is not known', () => {
    const row = bell('feedback', 'reporter_notified', { title: 'T', summary: 'Done.' });
    expect(row.message).toBe('"T": Done.');
    expect(row.kind).toBeUndefined();
    expect(row.params).toBeUndefined();
  });

  it('cuts half an emoji off a preview: the database would refuse the row', () => {
    const preview = 'ok 😀 😀'.slice(0, -1);
    const row = bell('feedback_comment', 'comment_added', { feedbackTitle: 'T', commentPreview: preview });
    expect(row.message).toBe('Someone on "T": ok 😀 ');
    expect(row.params).toEqual({ title: 'T', comment: 'ok 😀 ' });
  });

  it('never stores who applied for a job', () => {
    const row = bell('job_application', 'created', { postingTitle: 'Engineer', reference: 'APP-1', fullName: 'Grace', email: 'g@example.com' });
    expect(row.params).toEqual({ role: 'Engineer', reference: 'APP-1' });
  });
});
