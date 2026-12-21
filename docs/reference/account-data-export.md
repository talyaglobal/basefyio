# Download my data (`/api/auth/me/export`)

A copy of the personal data basefyio keeps about your account, as one ZIP of JSON files
(GDPR Art. 15 and 20, KVKK Art. 11). In the dashboard: **Account → Download my data**.

## Authentication

A dashboard session only. Personal API tokens (`bf_pat_…`) are refused with 403. Starting an
export asks you to confirm who you are again:

- Accounts with a basefyio password: the password, plus the authenticator code when two-factor
  authentication is on.
- Accounts that sign in with Google or GitHub: a 6-digit code mailed to the account address
  (`POST /api/auth/me/export/email-code`), valid 10 minutes, usable once.

A wrong password or code answers `400` with `code: "REAUTH_FAILED"`; ten attempts per 15 minutes.

## Routes

| Route | What it does |
|---|---|
| `GET /api/auth/me/export` | How to confirm (`reauth`: `password` or `email_code`, `twoFactor`), when the next export is allowed (`nextAllowedAt`), and the latest export (`latest`). |
| `POST /api/auth/me/export` | Starts an export. Body: `{ "password": "…", "code": "123456" }` or `{ "emailCode": "123456" }`. `202` with `{ id, state: "queued", requestedAt }`. |
| `POST /api/auth/me/export/email-code` | Mails the confirmation code (accounts without a password; 3 per 10 minutes). |
| `GET /api/auth/me/export/:id` | Status: `queued`, `running`, `ready` (with `readyAt`, `expiresAt`, `size`), `failed` or `expired`. |
| `GET /api/auth/me/export/:id/download` | The ZIP (`application/zip`). `410` once expired. |

An export id belongs to the account that started it; any other account gets `404`.

## Limits

- One export per 24 hours: another request answers `429` with `code: "EXPORT_RATE_LIMITED"` and
  `details.nextAllowedAt`. An export that fails lifts the limit.
- The archive is kept for 7 days, then deleted. You get an e-mail with a link to the Account page
  when it is ready; the file is never attached to the mail.
- Requesting and downloading an export are recorded in the audit log.

## What is in the archive

| File | Contents |
|---|---|
| `README.txt` | What each file holds and what is left out. |
| `profile.json` | Id, e-mail, name, role, sign-up and last sign-in time, two-factor status, notification and product news preferences, guided tours. |
| `consent.json` | Terms of service and privacy notice acceptance (time and versions), marketing consent (time, source) and withdrawal, account disabled time, migration consents. |
| `memberships.json` | Your organizations and your role in each. |
| `billing.json` | For organizations you own: subscription, invoice amounts and periods; billing details of your personal organization. |
| `api-tokens.json` | Token name, prefix, scopes, status, created, last used, expiry. |
| `audit-log.json` | Actions with you as the actor (newest 50,000): time, action, resource, result, request method, path, status, IP address and browser. |
| `feedback.json` | Feedback tickets and comments you wrote. |

Never included: passwords, authenticator secrets, token values or hashes, service keys, card data,
other people's personal data (other members of your organizations), and project data. Project data
has its own export: the project's **Backup & Export** page.
