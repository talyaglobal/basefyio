/**
 * Writes the contract of the mobile API to apps/mobile/contract/platform-mobile.openapi.json.
 * Needs no database, Redis or Keycloak. `--check` writes nothing and fails when the committed file differs.
 *
 *   npm run openapi:mobile
 *   npm run openapi:mobile:check
 */
import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { mobileOpenApiJson } from '../src/modules/mobile/openapi';

const FILE = resolve(__dirname, '../../mobile/contract/platform-mobile.openapi.json');

async function main() {
  const json = await mobileOpenApiJson();
  if (process.argv.includes('--check')) {
    if (existsSync(FILE) && readFileSync(FILE, 'utf8') === json) {
      console.log('The mobile contract is current.');
      process.exit(0);
    }
    console.error(`${FILE} does not match the code. Run "npm run openapi:mobile" in apps/platform-api and commit the file.`);
    process.exit(1);
  }
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, json);
  console.log(`Wrote ${FILE}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
