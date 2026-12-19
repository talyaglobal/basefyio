// Configuration of scripts/design-lint.mjs. Paths are repository-relative with forward slashes.
// Plan reference: section 3.10 (the "never" list) and step 0.7.

/**
 * STRICT PATHS: zero tolerance. Any violation here fails the run, with no baseline.
 * Later phases move whole directories from the ratchet into this list: add the glob here and
 * run `node scripts/design-lint.mjs --update-baseline` (the ratchet counts only go down).
 * Globs: `**` matches any number of directories, `*` matches within one path segment.
 */
export const STRICT_PATHS = [
  'apps/website/src/ui/**',
  'apps/website/src/app/design/**',
  'apps/website/src/app/docs/**',
  'apps/website/src/components/docs/**',
  'apps/website/content/docs/**',
  'packages/ui/**',
];

/** Apps: the name used in the baseline and the output, and the folders that belong to it. */
export const APPS = {
  website: ['apps/website/'],
  'admin-ui': ['apps/admin-ui/'],
  ui: ['packages/ui/'],
};

/** File types that are scanned. */
export const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.css', '.mdx'];

/**
 * Directories never entered, at any depth. Only names that are never source: a folder called
 * build, out, dist or coverage inside a strict path is scanned like any other.
 */
export const SKIP_DIRS = ['node_modules', '.next', '.turbo'];

/** Test and declaration files by file name: never scanned. */
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;

/** Test helper folders: skipped everywhere except inside strict paths. */
export const TEST_DIRS = /\/(?:__tests__|__mocks__|fixtures)\//;

/** Generated token files: never scanned (they are the one place raw colour values live). */
export const GENERATED_FILES = [
  'packages/ui/tokens.json',
  'packages/ui/tokens.css',
  'packages/ui/tokens-scoped.css',
  'packages/ui/tokens.cjs',
  'packages/ui/tokens.d.ts',
];

/** Primitive folders: the only places a literal <button>, <table> or <select> may appear. */
export const PRIMITIVE_DIRS = [
  'apps/website/src/ui/',
  'apps/website/src/components/ui/',
  'apps/admin-ui/components/ui/',
];

/** Where font-bf-mono is expected: the primitives (a `mono` prop) and the design reference page (type specimens). */
export const MONO_EXEMPT_DIRS = [...PRIMITIVE_DIRS, 'apps/website/src/app/design/'];

/**
 * Code components: files where font-mono is expected (editors, code blocks, terminals, result
 * grids of code). A path matches when any segment or dash-separated word of its file name is one
 * of these words. Everything else using font-mono counts under `mono-outside-code`.
 */
export const CODE_COMPONENT_WORDS = [
  'code', 'sql', 'query', 'editor', 'terminal', 'snippet', 'snippets', 'json', 'log', 'logs',
  'diff', 'shell', 'curl', 'cli', 'mdx', 'pre',
];

/**
 * Rules that never fail a strict path on their own: they only feed the ratchet. `rounded-full` is
 * allowed on avatars, switches, radios and spinners (a linter cannot tell), and `mono-outside-code`
 * is a path heuristic. Both are still counted against the baseline everywhere.
 */
export const RATCHET_ONLY_RULES = ['rounded-full', 'mono-outside-code'];

/**
 * Rules with zero tolerance in every scanned file, not only in strict paths and without a baseline:
 * `native-select` is a literal <select> outside the primitive folders. Use FormSelect
 * (apps/admin-ui/components/ui/form-select.tsx) or the Radix Select instead.
 */
export const ZERO_TOLERANCE_RULES = ['native-select'];

/** Phrases that must not appear in apps/website text (case-insensitive). */
export const BANNED_COPY = [
  'next-gen',
  'next generation',
  'blazing',
  'seamless',
  'built for developers',
  'in minutes',
  'alternative to',
];

/** Other products' names for the "<Name>-style" rule. */
export const COMPETITOR_NAMES = [
  'supabase', 'firebase', 'vercel', 'neon', 'appwrite', 'planetscale', 'pocketbase', 'hasura',
  'nhost', 'convex', 'clerk', 'auth0', 'heroku', 'netlify', 'railway', 'render', 'cockroach',
];

export const BASELINE_FILE = 'scripts/design-lint.baseline.json';
