/* eslint-disable no-console */
/**
 * Lists ACTIVE paid subscriptions that nothing charges: no billing day and no
 * processor subscription (created by sign-up with a paid plan before the fix).
 * Read-only: it runs one SELECT and prints the rows. What to do with each row
 * (move to Free, charge, keep as a gift) is the owner's decision.
 *
 * Usage (from apps/platform-api, with the API's DATABASE_URL):
 *   npx ts-node --transpile-only scripts/list-unbacked-paid-subscriptions.ts
 *   npx ts-node --transpile-only scripts/list-unbacked-paid-subscriptions.ts --json
 */
import { PrismaClient } from '@prisma/client';
import { listUnbackedPaidSubscriptions } from '../src/modules/billing/billing-audit';

async function main() {
  const prisma = new PrismaClient();
  try {
    const rows = await listUnbackedPaidSubscriptions(prisma);
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    for (const r of rows) {
      console.log(
        `${r.subscriptionId}  team=${r.teamId} (${r.teamName ?? '-'})  plan=${r.planName} $${(r.priceMonthly / 100).toFixed(2)}/mo  since ${r.createdAt.toISOString().slice(0, 10)}`,
      );
    }
    console.log(`${rows.length} unbacked paid subscription(s)`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
