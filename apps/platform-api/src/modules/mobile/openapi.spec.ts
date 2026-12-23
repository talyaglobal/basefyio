import { readFileSync } from 'fs';
import { resolve } from 'path';
import { mobileOpenApiJson } from './openapi';

const FILE = resolve(__dirname, '../../../../mobile/contract/platform-mobile.openapi.json');

describe('the mobile contract', () => {
  it('is the same on every run and equals the committed file (npm run openapi:mobile writes it)', async () => {
    const first = await mobileOpenApiJson();
    expect(await mobileOpenApiJson()).toBe(first);
    expect(readFileSync(FILE, 'utf8')).toBe(first);
  });

  it('describes the mobile surface only, with unique operation ids and an error answer on every operation', async () => {
    const doc = JSON.parse(await mobileOpenApiJson());
    const ids: string[] = [];
    for (const [path, item] of Object.entries<Record<string, any>>(doc.paths)) {
      expect(path).toMatch(/^\/api\/(mobile\/v1|auth\/mobile)\//);
      for (const op of Object.values(item)) {
        ids.push(op.operationId);
        expect(op.responses.default.content['application/json'].schema.$ref).toBe('#/components/schemas/MobileErrorDto');
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});
