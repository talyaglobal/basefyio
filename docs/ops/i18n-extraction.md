# Moving a dashboard file into the catalogs

How to take the text out of one file of `apps/admin-ui`, step by step. The rules behind it (keys, ICU, server errors, what is never translated) are in [i18n guards](i18n-guards.md), "Dashboard: writing text"; this page is the procedure, the patterns and the traps. The dashboard's shell was done this way: `components/header.tsx`, `components/project-shell.tsx` and `components/feedback-modal.tsx` are the examples to read.

The result is invisible: the same English, the same elements, the same behaviour. Move the text as it is. Fix only an outright typo, and list it in the commit.

## One file, from first read to commit

1. **Read the whole file and what it imports** from `lib`. List every text: JSX, `aria-label`, `title`, `placeholder`, `alt`, toasts, `confirmDialog`, tables of labels, default values of props, texts returned by helpers. The lint finds only a part: `node scripts/i18n-lint.mjs --list --path 'apps/admin-ui/components/x.tsx'`.
2. **Choose the namespace** (below) and write the keys into `messages/en/<namespace>.json`, one group per component. Sentences first: find the ones the code builds from pieces.
3. **Replace the text.** `useTranslations` at the top of the component, before any early `return`.
4. **Give the pages the namespace**: a layout or `onDemand` (below).
5. **Write notes** in `messages-notes/<namespace>.json` where the English does not say what a word is (verb or noun, what `{name}` holds, how much room there is).
6. **Add the file to `STRICT_PATHS`** in `scripts/i18n-lint.config.mjs` once it is at zero, and run `node scripts/i18n-lint.mjs --update-baseline`. Never edit the baseline by hand; no bucket may grow.
7. **Prove it** (last section) and commit: `feat(i18n): move the text of the billing page into the catalog`.

Do not touch what happens around the text: the 401 and refresh logic, Stripe keys, route addresses, `data-tour` anchors, request bodies.

## Where a text goes and how a page gets it

| Text | Namespace | Reaches the browser |
| --- | --- | --- |
| header, menus, bell, banners, tab titles | `shell` | every dashboard page (`app/dashboard/layout.tsx`) |
| the notifications the bell lists, by the `kind` the API stores | `notifications` | every page: the provider sits in the root layout |
| the frame of a project | `projectShell` | pages of a project (`app/dashboard/projects/[id]/layout.tsx`) |
| organization kinds, roles, the chooser | `organizations` | the pages that show them: a four-line `layout.tsx` beside each |
| `components/ui/*`, theme button, error and not-found screens | `common` | every page: keep it small |
| the AI assistant | `assistant` | every dashboard page, until the panel loads on demand |
| a page | its own: `billing`, `usage`, `projectTables` | that page |
| a dialog or a panel that opens later | its own: `feedbackComposer`, `pageGuide`, `contextHelp` | when it is first opened |
| operator pages (`/console`, `app/dashboard/admin`) | a name that starts with `console` | operators; a test keeps it off customer pages |

A new namespace is a file, an entry in `ENGLISH` in `lib/i18n/messages.ts`, and one of these two:

**A page**: a server `layout.tsx` beside it, like `app/dashboard/usage/layout.tsx`:

```tsx
import type { ReactNode } from 'react';
import { SegmentMessages } from '@/components/segment-messages';

export default function UsageLayout({ children }: { children: ReactNode }) {
  return <SegmentMessages namespaces={['organizations']}>{children}</SegmentMessages>;
}
```

A page that has a client `layout.tsx` already: `git mv` it to a component and write the server layout around it.

**A heavy component that opens later**: `onDemand` (`components/on-demand.tsx`) downloads the code and the texts together, at the first opening:

```tsx
const FeedbackModal = onDemand({
  load: () => import('@/components/feedback-modal').then((m) => m.FeedbackModal),
  messages: { feedbackComposer: (locale) => import(`../messages/${locale}/feedbackComposer.json`) },
});

<Button onPointerEnter={() => FeedbackModal.preload(locale)} onClick={() => setOpen(true)}>…</Button>
<FeedbackModal open={open} onOpenChange={setOpen} />
```

- With an `open` prop nothing is loaded before it is first true. Without one, the component loads when it is rendered.
- While it loads there is a spinner without a text, so no English in a Turkish interface. `loading` replaces it, for a panel that keeps its place (`page-guide-panel.tsx`).
- Keep the shape of the call and one `}` line at its end: the test reads it from the source.
- Nothing may import the component directly any more, or its code is back on every page. The test finds that too.

The create-project dialog and the AI panel are still in the page. Whoever extracts them wraps them like this, and takes `assistant` off `app/dashboard/layout.tsx`.

`lib/__tests__/i18n-segments.test.ts` follows the imports of every page. "reads X (in file)" means a page is missing a namespace; "provides X" means nobody reads it.

## Patterns

**Counts**: `{n} project{n === 1 ? '' : 's'}` is one plural.

```json
"counts": "{projects, plural, one {# project} other {# projects}} · {members, plural, one {# member} other {# members}}"
```

**Team or Organization**: the noun is never an argument. `useOrgNoun().org` is `'organization'` or `'team'`, and each branch is a whole sentence. (`noun`, `lower` and `lowers` are for files that are not extracted yet.)

```json
"title": "{org, select, organization {Choose an organization} other {Choose a team}}"
```

**Emphasis and links** inside a sentence are tags; the element and its classes stay in the code:

```tsx
// "<plan>{planName}</plan> plan: Payment failed. Please update your payment method to avoid service interruption."
t.rich('billingBanner.pastDue', { planName, plan: (name) => <strong>{name}</strong> })
```

**An optional part** (`` `is required${name ? ` for ${name}` : ''}` ``) is two messages: `title` and `titleFor`.

**Toasts and attributes**: `toast.success(t('issue.sent'))`, `aria-label={t('removeFile', { name })}`, `title={t('hide')}`. A failed request: `toast.error(errorText(err, tErrors, { fallback: t('failed') }))`.

**State** holds which message, not the message: the billing bar stores `kind: 'pastDue'`. A stored text keeps the old language after a change of language.

**Tables of labels** hold keys. `as const` keeps them checked:

```tsx
const baseNavItems = [{ label: 'sqlEditor', href: '/sql', icon: Terminal }, …] as const;
t(`nav.${item.label}`)
```

**Default texts of props** (`placeholder = 'Search...'`) move into the body: `placeholder ?? t('search')`.

**Lists whose length belongs to the text** (steps, tips) are groups with the keys `"1"`, `"2"`, …, read with `messageList(t, 'pages.sql.tips')` (`lib/i18n/message-list.ts`).

**Text in `lib/*.ts`**, outside React. A helper has three ways, in this order:

1. return a key and its arguments: `feedbackFileProblem(file)` gives `{ key: 'imageTooLarge', name }`, the caller writes `t(problem.key, { name: problem.name })`;
2. take the translator: `tabTitle(pathname, names, t: Translator<'shell.tab'>)`;
3. for an error, throw a class with the parts (`FeedbackUploadError`) and build the sentence where it is shown (`lib/feedback-error-text.ts`).

A helper never calls `useTranslations` and never imports a catalog. Its test reads the English catalog with `createTranslator` (`lib/section-title.test.ts`).

**How long ago**: `elapsed(format, date, now)` (`lib/i18n/elapsed.ts`), with `format = useFormatter()`: "5m ago", or "5 minutes ago" with `{ style: 'long' }`. Do not call `format.relativeTime` for this: it rounds up. **Dates and numbers**: `lib/format.ts` in the browser, `useFormatter()` in text the server draws; never `toLocaleString('en-US')`.

## Traps

- **`t` in a dependency list.** `t` is a new function after a change of language and once right after loading, when the time zone becomes known. In an effect or `useCallback` that loads data it loads twice. Keep it in a ref (`text` in `components/project-shell.tsx`).
- **`t` is taken.** `teams.find((t) => …)`, `const t = setTimeout(…)`: rename the inner one, or `t('…')` calls a team.
- **Braces in a text.** `i18n-verify` refuses `'{'`. Pass code with braces as an argument: `Use {inputPlaceholder} style placeholders`. An angle bracket may be quoted: `/rpc/'<name>'`.
- **`#` adds a separator** from 1,000 on. Fine for counts; for a year or an id use `{id}`.
- **Text that is compared or sent.** `toLowerCase()` on a label, a label used as React `key` or in a request: use the key.
- **Two text nodes become one** (`Theme: {name}`). That is fine; an added or removed element is not.
- **A provider is missing** above `app/global-error.tsx` only: it carries its own small file. `app/error.tsx` has one.
- **Non-English letters** in `app`, `components` or `lib` stop the build (`check:english-ui`), tests included: use German or Russian words without ç, ğ, ı, ö, ş, ü in a test.
- **Tests and tours** name files by path: after a `git mv` search for the old path in `lib/__tests__` and `scripts`.
- **Imports from outside the app.** No file under `apps/admin-ui`, tests included, imports `scripts/` or another app by a relative path: the image is built from this app (and `packages/ui`, `packages/i18n`, `vendor`) alone, and its type check fails while CI is green. A test reads such a file at run time, or the shared piece moves to `packages/i18n`.
- **A class copied into a new file** raises a count in `design-lint`. Share the element instead.

## Proving it

```
node scripts/i18n-lint.mjs && node scripts/i18n-verify.mjs --structure-only && node scripts/design-lint.mjs
cd apps/admin-ui && npx tsc --noEmit && npm test && npm run build
```

Without `--structure-only`, `i18n-verify` reports new keys as missing until they are translated: that is `/i18n-sync`, not this work.

1. **English before and after.** Build the commit you started from in a second folder, run both builds with `next start`, and compare text, `aria-label`, `title`, `placeholder` and the markup of every state you touched, at 1440 and 390 px: menus open, dialogs, errors, empty, busy. States that need other data: answer `/api/proxy/*` in Playwright (`page.route`). Never write to a real account. A difference must have a reason you can name.
2. **`en-XA`.** `npm run i18n:pseudo`, then `I18N_APP_LOCALES=en,tr,ar,en-XA npm run dev` and choose it in the language menu. Text without brackets was missed, unless it comes from the server or from a file that is not extracted yet. Delete `messages/en-XA` before `next build`, and do not commit an `AGENTS.md` that `next dev` wrote.
3. **Only English** (no `I18N_*` variable): no language menu, `<html lang="en">`.
