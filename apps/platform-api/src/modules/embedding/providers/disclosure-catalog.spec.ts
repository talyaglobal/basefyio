import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDisclosure } from './disclosure';
import { PROVIDER_CATALOGUE } from './provider-registry';

/** The dashboard shows the disclosure from its own catalog, by provider: its English is the wording kept here. */
describe('embedding disclosure in the dashboard catalog', () => {
  const { retention, engine, providerName } = JSON.parse(
    readFileSync(join(__dirname, '../../../../../admin-ui/messages/en/embeddings.json'), 'utf8'),
  ).disclosure as Record<string, Record<string, string>>;
  const providers = Object.values(PROVIDER_CATALOGUE);

  it('says what every provider does with the text in the words of the registry', () => {
    expect(retention).toEqual(Object.fromEntries(providers.map((p) => [p.id, p.disclosure.retention])));
  });

  it('names a provider as the registry does', () => {
    for (const [id, name] of Object.entries(providerName)) {
      expect(providers.find((p) => p.id === id)?.name).toBe(name);
    }
  });

  it('marks whose server a self-hosted provider runs on', () => {
    const build = (scope: 'project' | 'platform', endpointIsPlatformHost: boolean) =>
      buildDisclosure({
        scope, configSource: 'project', config: { provider: 'ollama', baseUrl: 'https://ai.example.com' }, keySource: 'none',
        fallback: null, dimensions: null, storedDimensions: null, hostRegion: '', endpointIsPlatformHost,
      });
    expect(build('project', true).dataRegion).toEqual({ code: null, label: 'Self-hosted on this server (not specified)', site: 'platform' });
    expect(build('project', false).dataRegion).toEqual({ code: null, label: 'Self-hosted at ai.example.com (customer endpoint)', site: 'customer' });
    expect({ project: build('project', true).storage.engine, platform: build('platform', true).storage.engine }).toEqual(engine);
  });
});
