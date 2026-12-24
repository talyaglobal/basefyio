// eslint-disable-next-line @typescript-eslint/no-var-requires
export const PLATFORM_VERSION: string = require('../../../package.json').version;

/**
 * What this process runs, for the deploy marks and the operator's views: the image tag, or the version
 * where the tag only says "latest" and so never changes from one release to the next. Null outside an image.
 */
export function runningTag(): string | null {
  const tag = (process.env.IMAGE_TAG || '').trim();
  if (!tag) return null;
  return tag === 'latest' ? `v${PLATFORM_VERSION}` : tag;
}
