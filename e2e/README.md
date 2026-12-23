# basefyio E2E tests

Playwright end-to-end tests for critical user journeys.

```bash
cd e2e
npm install
npm run install:browsers
# Local stack:
npm test
# Against a deployed environment:
BASE_URL=https://app.basefyio.com npm test
```

`tests/smoke.spec.ts` covers public entry points (login renders, dashboard
redirects when unauthenticated). Extend with an authenticated flow — login ->
create project -> run SQL -> read results — using dedicated test credentials
(never production data).

## Mobile sign-in probe

`scripts/mobile-signin-probe.mjs` plays the mobile app against a running installation: start, the browser steps, exchange,
the mobile routes, refresh, signing the device out. It prints one line per check and no token, and exits 1 on a failure.

```bash
APP_URL=http://localhost:3000 API_URL=http://localhost:4000/api \
E2E_EMAIL=… E2E_PASSWORD=… node scripts/mobile-signin-probe.mjs
```

Use a test account with a password and no authenticator. The probe signs in one device, signs it out again, and signs its
own browser out. `PLATFORM` (`ios`, `android`) and `APP_VERSION` set what the app says it is, `HEADED=1` shows the browser.
`EXPECT_OFF=1` checks instead that every mobile route answers 404, which needs no account: run it while
`MOBILE_API_ENABLED` is off.
