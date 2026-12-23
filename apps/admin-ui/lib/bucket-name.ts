/** The bucket name that will be created from what was typed: the API takes 1-63 of these characters, no separator at the ends. */
export function newBucketName(typed: string): string {
  return typed
    .toLowerCase()
    .replace(/[^a-z0-9_. -]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[_. -]+/, '')
    .slice(0, 63)
    .replace(/[_. -]+$/, '');
}
