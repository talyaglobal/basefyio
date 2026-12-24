import { hasDashboardCode } from '../../common/errors/coded';
import { SOURCE_CONNECT_FAILED } from './net/connect-failure';
import { migrationRefusal } from './migration-error-codes';

describe('migrationRefusal', () => {
  it('finds the code of the text the sources share', () => {
    const refusal = migrationRefusal(SOURCE_CONNECT_FAILED);
    expect(refusal).toMatchObject({ code: 'SOURCE_CONNECT_FAILED', message: SOURCE_CONNECT_FAILED });
    expect(hasDashboardCode(refusal)).toBe(true);
  });

  it('passes any other text on as it is', () => {
    expect(migrationRefusal('Table "a" has no primary key')).toBe('Table "a" has no primary key');
  });
});
