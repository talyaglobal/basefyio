import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCOPE_GROUPS } from './api-tokens.constants';

/** The dashboard has the words of the permission list in its own catalog, by resource and scope. */
describe('permission list in the dashboard catalog', () => {
  const { category, group }: { category: Record<string, string>; group: Record<string, Record<string, string>> } = JSON.parse(
    readFileSync(join(__dirname, '../../../../admin-ui/messages/en/apiTokens.json'), 'utf8'),
  ).permissions;

  it('has the text of every group and scope, and no other', () => {
    const expected = Object.fromEntries(
      SCOPE_GROUPS.map((g) => [
        g.resource,
        { label: g.label, description: g.description, ...Object.fromEntries(g.scopes.map((s) => [s.scope.split(':')[1], s.description])) },
      ]),
    );
    expect(group).toEqual(expected);
  });

  it('names every section', () => {
    expect(new Set(Object.values(category))).toEqual(new Set(SCOPE_GROUPS.map((g) => g.category)));
  });

  it('keys a scope by the resource of its group', () => {
    expect(SCOPE_GROUPS.flatMap((g) => g.scopes.filter((s) => s.scope.split(':')[0] !== g.resource))).toEqual([]);
  });
});
