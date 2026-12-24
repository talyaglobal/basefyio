import { foreignKeysUnreadWarning } from './progress';

describe('foreignKeysUnreadWarning', () => {
  it('says nothing when every foreign key was read', () => {
    expect(foreignKeysUnreadWarning([])).toBeNull();
    expect(foreignKeysUnreadWarning(undefined)).toBeNull();
  });

  it('names the tables, at most ten of them', () => {
    expect(foreignKeysUnreadWarning(['orders'])).toContain('1 table(s), so none were created for them: orders. Add');
    const many = foreignKeysUnreadWarning(Array.from({ length: 12 }, (_, i) => `t${i}`))!;
    expect(many).toContain('12 table(s)');
    expect(many).toContain('t9, …');
    expect(many).not.toContain('t10');
  });
});
