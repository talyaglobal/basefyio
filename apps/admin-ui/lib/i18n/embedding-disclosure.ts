import type { DataRegion, EmbeddingDisclosure } from '@/lib/embeddings';
import { uiLocale } from '@/lib/format';
import { known } from '@/lib/i18n/known-text';
import type { Translator } from '@/lib/i18n/translator';

type EmbeddingsTranslator = Translator<'embeddings'>;

/** The name of a country in the language of the interface; the API's English for a code the browser does not know. */
function countryName({ code, label }: DataRegion): string {
  if (!code || !/^[A-Z]{2}$/.test(code)) return label;
  const name = new Intl.DisplayNames([uiLocale()], { type: 'region' }).of(code);
  return name && name !== code ? name : label;
}

/** The catalog adds words to a name only where the API does ("Ollama (self-hosted)"). */
export function providerLabel(id: string, english: string, t: EmbeddingsTranslator): string {
  return known(t, 'disclosure.providerName', id, english);
}

/** Where a provider processes text. `host` is the server of a self-hosted provider that belongs to the customer. */
export function providerRegion(provider: { id: string; endpointHost?: string }, region: DataRegion, t: EmbeddingsTranslator): string {
  const place = region.code ? countryName(region) : t('disclosure.region.unspecified');
  if (region.site === 'platform') return t('disclosure.region.platform', { region: place });
  if (region.site === 'customer' && provider.endpointHost) return t('disclosure.region.customer', { host: provider.endpointHost });
  // A region without a code that is not "not specified" is a sentence of an API that sends no site yet.
  if (!region.code) return region.label === 'not specified' ? place : region.label;
  return known(t, 'disclosure.region', provider.id, place, { region: place });
}

/** "· region Germany", or that it is not specified. */
export function storageRegion(region: DataRegion, t: EmbeddingsTranslator): string {
  return region.code ? t('data.storageRegion', { region: countryName(region) }) : `· ${t('disclosure.region.unspecified')}`;
}

/** What the provider does with the text; the wording is the one the API holds for each provider. */
export function retentionText({ provider, processing }: EmbeddingDisclosure, t: EmbeddingsTranslator): string {
  return known(t, 'disclosure.retention', provider.id, processing.retention);
}

export function storageEngine({ scope, storage }: EmbeddingDisclosure, t: EmbeddingsTranslator): string {
  return known(t, 'disclosure.engine', scope, storage.engine);
}
