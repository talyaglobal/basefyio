# Billing API (`/api/billing`)

Plans, the team's subscription, usage against plan limits and invoices. These routes serve the
dashboard's Billing pages; everything here is scoped to a **team** (`teamId`), because plans
and subscriptions belong to teams, not projects. Payments go through Stripe when the operator
has configured it (`STRIPE_SECRET_KEY`); a self-hosted install without Stripe still has plans
and usage, but checkout, portal and payment-method routes fail.

## Authentication

A dashboard session (Keycloak JWT). `GET /api/billing/plans`, `GET /api/billing/rates` and `GET /api/billing/launch-pricing` are public. Management routes
under `/api/billing/management/*` and the Stripe webhook are operator-only and not part of the
customer contract.

## Routes

| Method | Path | Tier | Purpose |
|---|---|---|---|
| GET | `/api/billing/plans` | public | the plan catalogue with limits and prices |
| GET | `/api/billing/launch-pricing` | public | the launch pricing window the website pricing page shows (see Launch pricing below) |
| GET | `/api/billing/rates` | public | the standard usage rates: compute tiers per hour, storage per GB-month, egress per GB, API requests per million |
| GET | `/api/billing/subscription` | session | `?teamId=` — the team's current plan and subscription state |
| GET | `/api/billing/usage` | session | `?teamId=` — projects, database size, storage, API requests against the plan's limits |
| GET | `/api/billing/usage-history` | session, or a token with `billing:read` | `?teamId=` (or `all`) or `?projectId=`, `&range=7d\|30d\|90d\|12m` — usage per day or month (see Usage over time below) |
| GET | `/api/billing/plan-usage` | session, or a token with `billing:read` | `?teamId=` (or `all`) — what is used of each plan limit, per organization, and `resetsAt` |
| GET | `/api/billing/project-costs` | session | `?teamId=` — the cost report per project |
| GET | `/api/billing/invoices` | session | `?teamId=` — invoice list |
| GET | `/api/billing/invoices/:invoiceId/pdf` | session | `?teamId=&type=` — the invoice PDF |
| GET | `/api/billing/account` | session | `?teamId=` — billing contact and tax details |
| POST | `/api/billing/account` | session | update them (`teamId` plus the address fields) |
| GET | `/api/billing/card-gate` | session | `?teamId=` — `cardRequired`, `canAddCard` (any member; see Cards below) |
| GET | `/api/billing/payment-method` | session | `?teamId=` — the default card |
| GET | `/api/billing/payment-methods` | session | `?teamId=` — every saved card (`id`, `brand`, `last4`, `expMonth`, `expYear`, `isDefault`) plus `cardRequired`, `lastCardRemovable`, `lastCardReason` |
| POST | `/api/billing/payment-methods/:paymentMethodId/default` | session | `{ teamId }` — make a saved card the default |
| DELETE | `/api/billing/payment-methods/:paymentMethodId` | session | `?teamId=` — remove a saved card (see Cards below) |
| POST | `/api/billing/setup-intent` | session | `{ teamId }` — begin adding a card |
| POST | `/api/billing/attach-payment-method` | session | `{ teamId, paymentMethodId, makeDefault? }` — save the card; it becomes the default unless `makeDefault` is `false` and a default exists |
| POST | `/api/billing/checkout` | session | `{ teamId, planName, successUrl, cancelUrl }` — a checkout session for a paid plan |
| POST | `/api/billing/portal` | session | `{ teamId, returnUrl }` — the customer portal |
| POST | `/api/billing/change-plan` | session | `{ teamId, planName }` — a more expensive plan now; a cheaper paid plan at the end of the paid period (see Moving to a cheaper paid plan) |
| POST | `/api/billing/preview-plan-change` | session | `{ teamId, planName }` — the proration before changing; for a cheaper paid plan `kind: "scheduled"`, `effectiveAt`, `amountDueNow: 0`, `nextCharge` |
| POST | `/api/billing/downgrade-preview` | session | `{ teamId }` — the three steps of a move to Free, what is owed, and what is over the Free limits |
| POST | `/api/billing/downgrade` | session | `{ teamId }` — move to Free (see Moving to Free below) |
| POST | `/api/billing/cancel` | session | `{ teamId }` — the same as `downgrade` |
| POST | `/api/billing/resume` | session | `{ teamId }` — undo a scheduled move to Free or to a cheaper paid plan |
| POST | `/api/billing/retry-payment` | session | `{ teamId, paymentMethodId? }` |
| POST | `/api/billing/student-verification/request` | session | `{ email, teamId? }` — mail a code to a student address |
| POST | `/api/billing/student-verification/confirm` | session | `{ email, code, teamId? }` |

`teamId` defaults to the caller's active team when omitted on the `GET` routes and on
`DELETE /api/billing/payment-methods/:paymentMethodId`. Platform API tokens with `billing:read`
reach the `GET` routes; every change needs a dashboard session.

## Cards

A team can save several cards; one is the default and is charged for plan changes and
renewals.

- **Every plan except Free**, legacy and grandfathered ones included, keeps at least one card:
  removing the last card is refused with `400` and `code: "last_card_required"`.
- With `CARD_REQUIRED_GATE=true` (off by default), while such an organization has no card the
  dashboard keeps its members on its billing page
  (account, feedback and other organizations stay open). APIs, SDKs, the CLI and running
  projects are not affected. `GET /api/billing/card-gate` answers `cardRequired` and
  `canAddCard` to any member; `cardRequired` is never `true` when the payment provider cannot
  be asked.
- **Free plan**: the last card may be removed, except while the team owes money (an unpaid
  invoice, a failed renewal or a failed upgrade still being retried).
- Removing the default card makes another saved card the default first.
- The card list answers `unavailable: true` only when the payment provider cannot be reached.
  A team whose stored customer id the provider does not know has no cards: the list is
  empty, and adding a card creates a fresh customer.
- A card saved on another customer answers `404`. Two card removals for one team at once:
  the second answers `409`.
- Choosing a paid plan (`change-plan`, `preview-plan-change`, `checkout`) needs a saved
  default card: otherwise `400` with `code: "card_required"`.

## Renewals, failed payments and sign-up

- Every new account starts on the **Free** plan, whatever plan the sign-up link named. A paid
  plan starts only after it is paid (`checkout`, or `change-plan` with a saved card); the
  sign-up response still returns `selectedPlan` so the dashboard can open Billing on it.
- `POST /api/billing/checkout` answers `409` with `code: "already_subscribed"` when the
  team already pays for a paid plan (prepaid or through the payment provider). A completed
  checkout hands renewals to the provider and clears any earlier failure state.
- Renewals run daily. A billing day of 29, 30 or 31 renews on the last day of a shorter
  month. A renewal missed because the job was down is caught up within 7 days, and every
  charge carries an idempotency key, so a retried job never charges twice.
- A paid invoice (`invoice.paid`) clears the failure counters and lifts a suspension. Provider
  statuses `unpaid` and `paused` count as `PAST_DUE`, `incomplete_expired` as `CANCELED`.
- A declined upgrade on a team that already pays keeps the current plan active; it does not
  start the suspension clock.
- The organization's owners are mailed after each failed renewal attempt (with a link to
  Billing; when the bank asks for confirmation the mail says action is needed) and when the
  account is suspended.

## Suspended accounts

A failed first upgrade of an organization on the Free plan never suspends it: the card is retried for three
days, then the upgrade is dropped and the organization stays on Free.

An account whose renewal payment failed past its grace period is suspended (`accountStatus:
"FROZEN"` on `GET /billing/subscription`). The dashboard then opens only the organization's
Billing page (to add a card or pay the open invoice), Account (profile, sign out) and
Feedback (support); any other page goes to Billing. Paying lifts the suspension.

## Paying with Payfyio

An optional second way to pay, offered only when the platform has Payfyio configured
(`GET /api/billing/payfyio/config` answers `{ enabled }`). Cards stay the method for
renewals, saved cards and plan changes.

| Method | Route | Auth | Body |
| --- | --- | --- | --- |
| POST | `/api/billing/invoices/:invoiceId/payfyio-session` | session | `{ teamId }` — checkout session for an unpaid invoice |
| GET | `/api/billing/payfyio/debt` | session | a failed renewal or upgrade that can be paid, and its amount |
| POST | `/api/billing/payfyio/debt-session` | session | `{ teamId }` — checkout session for that amount |
| POST | `/api/billing/payfyio/webhook` | signature | called by Payfyio; the only thing that marks a payment as received |

Amounts are computed by the server. While a Payfyio payment for a balance is processing,
a card charge for the same balance is refused with `code: "payfyio_payment_pending"`.

## Moving to Free

`POST /api/billing/downgrade` runs three steps in this order and stops at the first that fails;
nothing is ever deleted for you.

1. **Pay what is owed** with the default card: unpaid invoices, and a failed renewal (charged
   in full). A failed upgrade that is still being retried is dropped, not charged. A refused
   payment answers `400` with `code: "payment_failed"` and changes nothing.
2. **Fit the Free plan limits**: projects, members, file storage and database size above the
   Free limits answer `400` with `code: "over_free_limits"` and a `blockers` list (current,
   limit, what to reduce). This month's API requests, bandwidth and active users are only
   warnings in the preview.
3. **Switch**: at the end of a paid period that is still running (no refund for the remaining
   days), otherwise at once. `resume` undoes a scheduled move.

`POST /api/billing/downgrade-preview` returns the same checks without charging anything:
`steps` (`pay`, `limits`, `switch` with `done`/`pending`/`blocked`; `detail` is an English sentence, `detailCode`
and `params` say the same for a client that writes its own), `outstanding`, `limits`
(`blockers`, `warnings`), `effectiveAt` and `canProceed`.

## Moving to a cheaper paid plan

`POST /api/billing/change-plan` with a paid plan cheaper than the current one (for example from the retired Business plan to Pro):

1. **Pay what is owed** first: an unpaid balance answers `400` with `code: "outstanding_balance"`.
2. **Fit the new plan's limits**: usage above them answers `400` with `code: "over_plan_limits"`
   and a `blockers` list.
3. **Schedule**: the team keeps the plan it paid for until the paid period ends; nothing is
   charged or refunded now. The renewal then switches to the cheaper plan and charges its price.
   The answer is `{ scheduled: true, effectiveAt, planName }`, and `GET /api/billing/subscription`
   reports it as `scheduledPlanChange: { planName, at }`.

With no paid period running, the cheaper plan is bought at once like any other plan change.
Choosing another paid plan, moving to Free or `resume` replaces or undoes the scheduled change.

## Usage and project costs agree

`usage` and `project-costs` read the same figures. File storage and database size on `usage` are
the sum of the billable (`ACTIVE` or `PAUSED`) projects that `project-costs` lists: a sleeping or
deactivated project still holds its database and files, so they keep counting. A project moved
to the trash stops counting toward them at once; the upload quota uses the same
sum, and every stored upload is added to it straight away (the six-hourly measurement then
replaces it with the measured total). API requests and traffic are counted per organization:
`project-costs` returns `reconciliation` with the `usage` figures (`team`), the listed projects
(`rows`), projects in the trash or in the legacy status `DEACTIVATED` (`inactive`) and the rest (`other`: projects
permanently deleted or moved to another organization), so `rows + inactive + other = team`.

## Usage over time

`GET /api/billing/usage-history` serves the usage chart of the dashboard's Overview and of a project.

- `teamId` is one organization or `all` for every one of the caller's; `projectId` instead asks for one project.
  Without a `range` the API answers with `30d` when there are at least seven days of daily figures (or no closed
  month), else with `12m`.
- `periods` are the first days of each period (`YYYY-MM-DD`, UTC), oldest first; the last one is still running and
  includes what is counted but not written to the database yet. `unit` is `day` or `month`.
- `metrics` holds `requests`, `traffic` (bytes), `database`, `storage` (bytes) and `functions` (calls). Each has
  `values` (one per period, `null` where nothing is known, never an estimate), `total` (the sum; for a size its latest
  value), `month` (the running calendar month), `change` against the period before (`null` unless that period has figures
  for every day; whole days only), and, for organizations, `projects` (the top five with their own `values`) and
  `other` (all the rest).
- `dailySince` is the first day with daily figures. Days before it are `null`. `12m` reads the monthly records of
  billing, plus the running month.
- A role without `canViewBilling` gets `403`; for `all` such organizations are left out and counted in
  `hiddenOrganizations`. A project the caller is no member of answers `404`.

The daily figures are rows of `project_usage_days` (one per project and UTC day, kept 13 months). Requests and traffic are
written in the same transaction that adds them to the month's counters, so the days of a month add up to the project's
month and a failed write is repeated, never lost or doubled. Sizes are copied every hour from the values billing holds.
When a project moves, its earlier days stay with the organization it was in, and the day of the
move counts for the new one. Purging a project deletes its rows.

The Overview's other lists are `GET /api/overview/attention?teamId=` (token scopes `projects:read`, `backups:read` and `schema:read`: last backups, imports and
set-ups that failed, errors of the last advisor scan, projects in the trash with the time they are deleted) and
`GET /api/overview/activity?teamId=&limit=` (token scope `logs:read`: the newest changes across the projects). Both take an
organization or `all`.

## What counts in each project state

A project a team member deactivated is `PAUSED` with `deactivatedAt` set; one the idle sweep put to
sleep is `PAUSED` without it. `DEACTIVATED` is a status from before that, no longer given.

| Counted | `ACTIVE` | Sleeping | Deactivated by a person | Legacy `DEACTIVATED` | Trash (`DELETED`) |
|---|---|---|---|---|---|
| Plan slot, `team_usage.projectCount` | yes | yes | no | no | no |
| Database size and file storage | yes | yes | yes (the data is kept) | no | no |
| API requests and egress | every keyed request | the request that wakes it, and those after | the request that opens it, and those after; a refused request is not counted | none is answered | none is answered |
| Monthly active users | users seen this month | the same | the same: closing removes nobody from the month | the same | no |
| Function calls | yes | yes, the call that wakes it too | yes, the call that opens it too; schedules are skipped | no | no |
| Compute hours in `project-costs` | yes | only the hours it was open | only the hours it was open | not listed | not listed |

- Preview branches never take a plan slot. Their requests, storage and database size count for the
  organization like those of any project.
- `project-costs` is an estimate and is never charged. Closed hours are read from the project's
  activity log, so opening and closing a project several times in a period counts only the open time.
- What the payment provider charges is the plan price. It does not depend on how many projects are
  open, so neither deactivating nor opening a project changes an invoice or is prorated.
- A dedicated instance is kept while a project is deactivated and hibernated only in the trash.

When a request opens a deactivated project, the slot is taken in the same transaction as the status
change, under a lock per organization, so two projects opening at once cannot pass the limit. The
usage row is recalculated right after, once per opening, by the call `reactivate` makes. If that
fails it is repeated after 2, 15 and 60 seconds and at the latest by the six-hourly measurement;
the request is answered either way. The organization sees it as an activity entry, a bell
notification with the project count, and a team event that reloads open Projects and Billing pages.

An organization over its request or egress limit in `enforce` mode gets `429` before a project is
opened. A `PAST_DUE` invoice does not keep a project closed; a suspended organization does
(`423`, `details.reason` `organization_suspended`). While a move to a cheaper plan is scheduled, no
request opens a deactivated project (`423`, `details.reason` `downgrade_scheduled`), so the projects
closed to fit that plan stay closed. A team member can still activate one, within the limit of the
current plan, which applies until the change takes effect.

## Launch pricing

`GET /api/billing/launch-pricing` needs no session or key and answers `Cache-Control: public, max-age=60`:

```json
{
  "endsAt": "2027-06-30T23:59:59.000Z",
  "active": true,
  "proRegularUsd": 45,
  "enterpriseLaunchFromUsd": 450,
  "enterpriseRegularFromUsd": 600
}
```

`endsAt` is the end of the launch prices (UTC) or `null` for no end date; `active` is `true` while
`endsAt` is in the future at the time of the request. While it is active, the pricing page shows
the launch prices with the regular price next to them; after it, the regular prices. The Pro price
a customer is charged is the `pro` plan's `priceMonthly` in `GET /api/billing/plans`, not a field
here. The values above are the defaults while ROOT has not saved the setting (the
`SystemSetting` row `pricing.launch`); a stored field that is malformed falls back to its default.
A change is seen by every API replica within 60 seconds.

ROOT edits it in the console (Plans tab, Launch pricing card) through
`GET` / `PUT /api/admin/console/launch-pricing` (session of a ROOT user; anyone else gets `403`).
`GET` answers the same JSON as above. `PUT` takes all four fields and nothing else:

```json
{ "endsAt": "2027-06-30T23:59:59Z", "proRegularUsd": 45, "enterpriseLaunchFromUsd": 450, "enterpriseRegularFromUsd": 600 }
```

`endsAt` is `null` or an ISO 8601 date and time with a zone, in the future; each price is a whole
number of USD from 1 to 100000. Anything else is refused with `400` `validation_failed`, whose
`details` maps each field (an unknown field included) to a sentence. A successful `PUT` answers the
new value like `GET` and writes one root audit entry (`LAUNCH_PRICING_UPDATED`) with the old and new values.

## Example

```bash
curl -s https://api.basefyio.com/api/billing/plans
curl -s https://api.basefyio.com/api/billing/launch-pricing
curl -s "https://api.basefyio.com/api/billing/usage?teamId=$TEAM_ID" -H "Authorization: Bearer $SESSION_JWT"
```

## Errors

| Status | When |
|---|---|
| 401 | no session |
| 403 | the caller is not a member of `teamId` |
| 400 | unknown `planName`, a payment the processor refused (the message is the processor's), `card_required`, `last_card_required`, `payment_failed`, `over_free_limits`, `outstanding_balance`, `over_plan_limits` |
| 404 | a card that is not saved on this team |
| 409 | another card change for the team is in progress |
| 500 | Stripe is not configured on this installation (`STRIPE_SECRET_KEY` unset); the payment routes need it |

Source: `apps/platform-api/src/modules/billing/billing.controller.ts`, `billing.service.ts`, `usage-history.service.ts`, `usage-days.ts`,
`usage.service.ts`, `project-costs.service.ts`, `launch-pricing.controller.ts`, `launch-pricing.service.ts`.
