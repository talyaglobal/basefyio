# Handoff: basefyio notification system

## Overview
This package covers four parts:
- **Transactional email:** 28 templates in two brand modes (platform and white-label project), plus the project email branding settings.
- **Web push for the PWA:** iOS, Android and desktop, three severity levels, grouping, quiet hours, a daily summary, the permission flow and the in-app notification center.
- **Notification preferences:** a categories × channels matrix, per-project overrides, quiet hours, digest and test sends.
- **In-product bell:** a popover, added to `basefyio UI v2.dc.html` in the v2 handoff.

## About the design files
The `.dc.html` files in `prototype/` are **design references built in HTML**. They are interactive prototypes, not production code. Rebuild them in the codebase:
- the email package as template functions,
- push through the service worker,
- preferences as a Next.js + shadcn page.

Exception: **Email › View › Source** produces production-grade HTML for each template (table layout, inline CSS, VML buttons, dark mode and mobile media queries). It is a reliable starting point for the template functions.

Open the files in a browser. Each one has a control bar at the top (theme, width, client, locale, state…).

## Fidelity
**High-fidelity.** Final colors, type, copy, states and interactions.

## Files
| Path | What |
|---|---|
| `SPEC.md` | **Start here.** Tokens, block API, template registry, push payload, preferences model, branding model, bell |
| `notifications-tokens.json` | Single source for every token value (email hex, push rules, app colors) |
| `push-icons/` | `icon-192.png`, `icon-warning-192.png`, `icon-critical-192.png`, `icon-512.png`, `badge-96.png` (mono), generated from `app/icon.svg` |
| `prototype/Notifications Email.dc.html` | Template browser. Controls: Light/Dark/Gmail inversion · 600/375 · HTML/Plain/Source · Apple-Gmail/Outlook · EN/Pseudo +30% · brand compare. Right panel: subject/preheader counts, unsubscribe rule, function signature, computed contrast |
| `prototype/Notifications Push.dc.html` | Anatomy, severity payloads, iOS/Android lock screens, desktop, held delivery, interactive permission flow, in-app center (swipe, filters, group by project) |
| `prototype/Notifications Preferences.dc.html` | Web and mobile preferences. States: Normal / Loading / Email unverified / Push not set up / Save fails |
| `prototype/Notifications Branding.dc.html` | Project email branding with live preview and contrast auto-fix |
| `screenshots/` | 01–05 push (severity, lock screens, desktop, permission, center) · 01–05 email (backup failed light/dark, magic link default vs custom, weekly digest 375, component library) · 01–03 prefs (light, dark, email unverified) · 01–02 branding (light/dark preview) |

## Key rules
- **Every message answers three questions:** what happened, which project, and what to do next. Each has **one primary CTA**.
- **Severity is shown in several ways at once:** a glyph or icon badge, the first words of the title, the delivery flags, and color. Color is never the only signal.
- **Email:**
  - Subjects are 60 characters or fewer, preheaders 90 or fewer, and subjects never contain emoji.
  - Required and Critical emails have no unsubscribe link. Optional emails carry one-click `List-Unsubscribe`.
- **Push:**
  - Titles are 40 characters or fewer, bodies 100 or fewer.
  - Critical bypasses quiet hours. Warning is held until quiet hours end. Info is folded into the daily summary.
  - Three or more non-critical items from one project within 10 minutes collapse into one notification.
  - Permission is never asked on page load, only after a valuable moment. On iOS Safari, the user must Add to Home Screen first.
- **Localization:** copy is written so Turkish (about 30% longer) fits. Use **Pseudo +30%** to check.

## Known prototype limits
- The Branding preview header shows the brand initial, not the uploaded logo. In production, render `brand.logoUrl` there.
- Token values are copied into each design file; `notifications-tokens.json` is the source of truth.

## Placeholders to fill
- `{{company_address}}`: the email footer address.
- `{{assets.logoUrl}}`: a hosted 64px PNG of the logo.
