// What scripts/i18n-sweep.mjs accepts in plain English on a page in the pseudo-locale. Every entry is a
// decision, with its reason. Before adding one: a word of the interface belongs in a catalog, the text
// of an article or a record belongs inside lang="en" (bodyLanguage, recordLanguage), code in a code element.

/** Names that are the same in every language, besides the glossary and the lint's NEUTRAL_WORDS. */
export const NAMES = [
  '[Pseudo]', // the pseudo-locale's own name in the language menu
  'npm install basefyio-js', // a command, quoted in a sentence and read out in a button's label
  'npm install -g basefyio-cli', // the same
  'todo-app', 'todos', // the demo project and its table, in the captures and samples of the home page
  'zzzzzz', // what this script types into the docs search to see the "nothing found" text
  // Formats, terms and one law.
  'RSS', 'TSX', 'MIT', 'vCPU', 'KVKK',
  // Companies, registries and products of others.
  'Talya Smart', 'npm', 'Maven Central', 'Claude Code',
  // The other products in the footer.
  'buildfyio', 'nfyio', 'payfyio', 'authfyio', 'envfyio', 'gitfyio', 'codefyio', 'sharefyio', 'excelfyio', 'mcpfyio',
  // Programming languages and frameworks.
  'Python', 'Go', 'Dart', 'Flutter', 'Swift', 'Kotlin', 'React', 'React Native', 'Vue', 'SvelteKit', 'Astro', 'Remix', 'Nuxt', 'Angular', 'SolidJS', 'Express',
  // The products of the comparison pages that the glossary does not list.
  'Neon', 'Appwrite', 'PocketBase', 'Nhost', 'Render', 'AWS Amplify', 'Convex', 'Hasura', 'Directus', 'Strapi', 'Xata',
];

/** Single texts: `text` (string or RegExp, the whole text), optionally only under `selector`. */
export const TEXTS = [
  { text: /^(?:Free|Pro|Enterprise)$/, selector: 'h3, th' }, // the plans' names, as the API delivers them
  { text: /^(?:title|done)$/, selector: 'table' }, // column names of the sample table on the home page
  { text: /^(?:Write the welcome e-mail|Resize avatars on upload|Invite the design team)$/, selector: 'table' }, // its rows
  { text: /^(?:JD|AK|MS)$/, selector: '[role=img]' }, // initials in the picture of people online
  { text: 'ok', selector: 'li' }, // the result of a tool call, as the tool prints it
  { text: 'Fax', selector: 'form' }, // the hidden trap field for bots; no reader meets it
  { text: /^\d+ min$/, selector: 'td' }, // a unit after a figure, like GB and ms: it stays as it is
  // "A complete backend for your {kind}: …" at the foot of a use case takes the English label of the page
  // into a translated sentence. Another wording is the owner's decision; until then it stays.
  { text: /^\[Å çöɱþļéţé ƀåçķéñð ƒöŕ ýöûŕ /, selector: 'section > p' },
];
