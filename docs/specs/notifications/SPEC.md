# basefyio notifications — build spec

Design references:
- `Notifications Email.dc.html` — email system and 24 templates
- `Notifications Push.dc.html` — web push and the in-app center
- `Notifications Preferences.dc.html` — the notification preferences screen

All copy is English and is written to be localized: no strings sit in fixed-width boxes, and every string has room for Turkish, which runs about 30% longer.

## 1. Email tokens (hex — email clients can't use CSS variables)

The single machine-readable source is **`notifications-tokens.json`**: email, push and app tokens. All three design files mirror its values, so build pipelines should read the JSON, not the design files.
| token | light | dark |
|---|---|---|
| canvas | #f1f5f9 | #0b1120 |
| surface | #ffffff | #0f172a |
| border | #e2e8f0 | #1e293b |
| text | #0f172a | #f8fafc |
| body | #334155 | #cbd5e1 |
| subtle | #64748b | #94a3b8 |
| link | #1d4ed8 | #93c5fd |
| codeBg | #f8fafc | #1e293b |
| accent (platform) | #2563eb / fg #ffffff | #60a5fa / fg #0f172a |
| info bg / border / text | #eff6ff / #bfdbfe / #1e40af | #172554 / #1e40af / #bfdbfe |
| success | #f0fdf4 / #bbf7d0 / #166534 | #052e16 / #166534 / #bbf7d0 |
| warning | #fffbeb / #fde68a / #92400e | #451a03 / #92400e / #fde68a |
| danger | #fef2f2 / #fecaca / #991b1b | #450a0a / #991b1b / #fecaca |
| neutral | #f8fafc / #e2e8f0 / #334155 | #1e293b / #334155 / #e2e8f0 |

Every text/background pair meets WCAG AA (4.5:1).

**Type and spacing**
- Font stack: `Inter, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`. Mono stack: `'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace`.
- Sizes: h1 22/30 (20 on mobile), body 15/24, small 13/20, footer 12/18.
- Card: 12px radius. Padding 36×40 on desktop, 24×20 on mobile (≤480px).
- Buttons are at least 44px tall. On mobile they are full-width.

## 2. Email layout + block functions
```ts
type Brand = { mode: 'platform' | 'project'; name: string; logoUrl: string; accent: string; accentDark: string;
               supportEmail?: string; poweredBy?: boolean };               // poweredBy: "Powered by basefyio" line
type Block =
  | h1(text) | p(text) | small(text) | divider()
  | button(label, url, { variant: 'primary' | 'secondary' })              // VML v:roundrect fallback for Outlook
  | linkFallback(url)                                                      // after every primary button
  | otp(code, { label, expiresIn })                                        // mono 32px, 0.3em tracking, user-select:all
  | kv(rows: [label, value, mono?][])                                      // device / IP / location / time
  | callout(tone: 'info'|'success'|'warning'|'danger'|'neutral', title, text)  // glyph i ✓ ! ! – + title word
  | metrics(cells: [label, value, delta, tone][])                          // 4 across; 2×2 at ≤480px
  | code(text) | quote(author, text) | steps([title, text, code?, linkLabel?][]);

render(layout(brand, { preheader, footer: { unsubscribe: boolean } }), blocks)
  → { subject, preheader, html, text, headers }   // text = plain-text layout, auto-generated from blocks
```

**Rules**
- **One primary CTA** per email.
- **Subjects:** 60 characters or fewer, no emoji. **Preheaders:** 90 characters or fewer.
- **Answer three questions:** every email says what happened, which project, and what to do next.
- **Unsubscribe:**
  - *Required* emails (security, account) and *Critical* emails have no unsubscribe link.
  - *Optional* emails carry `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- **Dark mode:** set `<meta name="color-scheme" content="light dark">` and use `@media (prefers-color-scheme: dark)`, with `[data-ogsc]` overrides for Outlook.com. Logos sit on an opaque tile so they survive Gmail's forced inversion.

## 3. Template registry
| id | group | tag | function |
|---|---|---|---|
| verify_email · welcome · new_signin · password_reset · team_invite · api_token · confirm_identity | account | Required / Optional | `emails.*` |
| eu_verify · eu_magic · eu_reset · eu_email_change · eu_reauth · eu_invite · eu_welcome | project (white-label) | Required / Optional | `project.emails.*` |
| backup_failed · backup_restored · usage_80 · usage_100 · pause_soon · paused · payment_failed · invoice_paid · weekly_digest · feedback_received · feedback_comment · feedback | ops | Critical / Optional | `emails.*` |

The subject, preheader, trigger and exact call signature for each template are shown in the email reference's right panel. Its **View › Source** option generates the full production HTML for the selected template, with the VML button, the `@media` (mobile and dark mode) and `[data-ogsc]` rules, the hidden preheader and the List-Unsubscribe header note. The **Client › Outlook Win** option previews square corners, the system font and blocked images. The **Locale › Pseudo +30%** option checks that every string fits at Turkish length.

## 4. Push payload
```ts
type PushPayload = {
  title: string;              // ≤ 40 chars: "{State} · {project}"
  body: string;               // ≤ 100 chars: cause, then next step / deadline
  icon: '/push/icon-192.png' | '/push/icon-warning-192.png' | '/push/icon-critical-192.png';
  badge: '/push/badge-96.png';
  actions?: { action: string; title: string }[];   // 0–2, verb-first
  tag: `${project}:${event}`;  // replaces the previous notification with the same tag
  url: string;                // data.url deep link; opening it marks the in-app item read
  image?: string;             // optional 2:1 PNG, Android/desktop only — the body must make sense without it
  severity: 'critical' | 'warning' | 'info';
};
```

| severity | flags | quiet hours | grouping |
|---|---|---|---|
| critical | `requireInteraction`, `renotify`, `Urgency: high` | bypasses quiet hours | never grouped |
| warning | `Urgency: normal` | held, sent at the end of quiet hours | per project |
| info | `silent`, `Urgency: low` | goes into the daily summary | “N updates in {project}” when 3 or more arrive within 10 minutes |

Permission is never requested on page load. The flow:
1. **Pre-permission sheet**, shown only after a valuable moment (the first verified backup, or the first project created).
2. **System prompt.**
3. **Denied state**: shows how to re-enable notifications and says that email remains the fallback.
4. **iOS**: shows "Add to Home Screen" before asking, because iOS only allows push in an installed web app (16.4 and later).

## 5. Preferences model
```ts
type Channel = 'email' | 'push' | 'inapp';
type Category = 'security' | 'billing' | 'usage' | 'backups' | 'activity' | 'team' | 'feedback' | 'product';
type Prefs = {
  matrix: Record<Category, Record<Channel, boolean>>;        // security.email and billing.email are locked on
  projects: Record<string, 'default' | 'all' | 'critical' | 'muted'>;   // muted = critical email only
  quietHours: { on: boolean; from: 'HH:mm'; to: 'HH:mm'; tz: string; days: boolean[7] };
  digest: { frequency: 'off' | 'daily' | 'weekly'; day?: string; time: 'HH:mm' };
};
```

The save bar appears only when the current settings differ from the saved state. "Send test notification" sends a test to one channel at a time.

## 6. Project email branding (white-label)
`Notifications Branding.dc.html` is the settings screen behind `Brand`:
- **Product name:** fills `{brand}`, up to 40 characters.
- **Logo:** a 128px or larger square PNG, rendered at 32px on an opaque tile.
- **Accent:** a preset or hex value, with live contrast checks. When the accent fails AA, the email uses an automatically darkened or lightened button and link color. The UI says so, and the stored accent stays unchanged.
- **Sender:** From name and From address. A custom domain needs SPF, DKIM and DMARC records to verify; until then mail is sent from `<project>.basefyio.app`.
- **Support / reply-to address** and the **"Powered by" switch** (required on the Free plan).

```ts
type Brand = { name: string; logoUrl?: string; accent: string; accentEmail: { button: string; buttonFg: string; linkLight: string; linkDark: string };
               fromName: string; fromAddress: string; domainVerified: boolean; supportEmail: string; poweredBy: boolean };
```

## 7. In-product bell
The UI v2 header bell opens a 380px popover:
- Shows the latest 4 items, each with an unread dot, a tone icon, the project, and the time.
- **Mark all as read**, a link to settings, and **View all** (opens the notification center).
- The badge counts unread critical and warning items only.

## Placeholders still to fill
`{{company_address}}` (footer) and `{{assets.logoUrl}}` (the hosted 64px PNG of `assets/push/icon-192.png`).
