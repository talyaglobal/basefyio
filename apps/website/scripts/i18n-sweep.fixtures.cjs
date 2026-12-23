// The platform's public answers for scripts/i18n-sweep.mjs, loaded into the dev server with
// NODE_OPTIONS=--require. Every text a person wrote upstream stands in ⟦…⟧: the sweep takes it out, so
// a release title needs no allow-list entry, while a word of the site next to it is still seen.
const data = (s) => `⟦${s}⟧`;
const gb = (n) => n * 1024 ** 3;
const now = new Date().toISOString();
const today = now.slice(0, 10);
const month = today.slice(0, 7);

const day = (availabilityPct) => ({ day: today, availabilityPct, downMinutes: availabilityPct === null ? 0 : 3, totalMinutes: 1440 });
const component = (probe, state) => ({
  probe, label: data(probe), covers: [data('Reads and writes')], state, lastCheckedAt: now, latencyMs: 42, targetPct: 99.97,
  month: { availabilityPct: 99.99, downMinutes: 2, observedMinutes: 32000, budgetMinutes: 13, remainingMinutes: 11 },
  last30d: { availabilityPct: 99.99, downMinutes: 4 }, last90d: { availabilityPct: 99.98, downMinutes: 20 },
  days: [day(100), day(99.2), day(97.5), day(null)],
});
const incident = (id, status, impact, resolvedAt = null) => ({
  id, title: data('An incident'), status, impact, components: ['api'], startedAt: `${today}T00:05:00Z`, resolvedAt, auto: true, excludedFromSlo: false,
  postmortem: resolvedAt ? data('What went wrong.') : null,
  updates: ['INVESTIGATING', 'IDENTIFIED', 'MONITORING', 'RESOLVED'].map((s) => ({ ts: `${today}T00:06:00Z`, status: s, text: data('An update.') })),
});
const status = {
  generatedAt: now, domain: 'basefyio.com', overall: 'degraded', live: true, vantages: ['a', 'b'], months: [month],
  components: [component('api', 'operational'), component('database', 'degraded'), component('storage', 'down')],
  incidents: { open: [incident('i1', 'INVESTIGATING', 'CRITICAL'), incident('i2', 'IDENTIFIED', 'MAJOR'), incident('i3', 'MONITORING', 'MINOR')], recent: [] },
  maintenance: [incident('m1', 'IDENTIFIED', 'MINOR')],
  tracked: [{ id: 'mail', label: data('Mail'), covers: [data('Alerts')], state: 'operational' }],
};
const history = {
  month, from: '', to: '', closed: false, months: [month], prevMonth: '2026-01', nextMonth: null, incidents: [incident('r1', 'RESOLVED', 'MINOR', `${today}T00:40:00Z`)],
  components: ['api', 'database'].map((p, i) => ({ probe: p, label: data(p), targetPct: 99.97, availabilityPct: 99.9, downMinutes: 4, observedMinutes: 31000, p95LatencyMs: 120, met: i === 0, incidentCount: 1, days: [day(100)] })),
};

const functionLimits = { functionsPerProject: 10, callsPerMonth: 500000, wallClockSeconds: 30, memoryMb: 256, concurrency: 5, scheduleMinMinutes: 15 };
const plan = (id, name, displayName, priceMonthly, more) => ({
  id, name, displayName, priceMonthly, maxProjects: 2, maxStorageBytes: gb(1), maxDbSizeBytes: gb(1), maxTeamMembers: 3, maxApiRequests: 50000,
  maxBandwidthBytes: gb(5), maxMau: 10000, isPublic: true, functionLimits, embeddingsWithPlatformKey: false, features: {}, ...more,
});
// Plan names are not translated, but they are compared and joined into sentences, so they stay bare.
const plans = [
  plan('1', 'free', 'Free', 0),
  plan('2', 'pro', 'Pro', 2000, { maxProjects: null, maxMau: null, embeddingsWithPlatformKey: true, features: { prioritySupport: true } }),
];
const rates = { computeTiers: [{ name: data('Small'), vcpu: 1, memoryGb: 2, hourlyUsd: 0.0137, monthlyUsd: 10 }], diskUsdPerGbMonth: 0.125, egressUsdPerGb: 0.09, apiRequestsUsdPerMillion: 2 };

const releases = ['feature', 'bugfix', 'improvement', 'breaking'].map((kind, i) => ({
  slug: `i18n-sweep-${kind}`, date: today, title: data(`Release ${kind}`), version: `5.0.${9 - i}`, summary: data('What changed.'), kind,
}));
const release = (slug) => {
  const found = releases.find((r) => r.slug === slug);
  return found && { ...found, body: `## ${data('Heading')}\n\n${data('Text.')}\n\n| ${data('A')} | ${data('B')} |\n| --- | --- |\n| ${data('c')} | ${data('d')} |` };
};

const posting = (slug, more) => ({
  slug, title: data('A role'), team: data('A team'), location: data('A city'), workMode: 'HYBRID', employmentType: 'FULL_TIME', compensation: data('Pay'), summary: data('A summary.'),
  publishedAt: `${today}T00:00:00Z`, closesAt: '2099-01-01T00:00:00Z', about: data('Text.'), responsibilities: `- ${data('Item')}`, requirements: `- ${data('Item')}`, niceToHave: `- ${data('Item')}`, offer: data('Text.'), ...more,
});
const open = { openApplication: true, location: null, workMode: null, employmentType: null, compensation: null, closesAt: null };
const postings = [posting('i18n-sweep-role'), posting('i18n-sweep-remote', { workMode: 'REMOTE', employmentType: 'CONTRACT' })];

function answer({ host, pathname }) {
  if (host === 'registry.npmjs.org') return { version: '1.2.3' };
  if (pathname.endsWith('/platform-status/public')) return status;
  if (pathname.endsWith('/platform-status/history')) return history;
  if (pathname.endsWith('/billing/plans')) return plans;
  if (pathname.endsWith('/billing/rates')) return rates;
  if (pathname.endsWith('/billing/launch-pricing')) return { endsAt: '2099-01-01T00:00:00Z' };
  if (pathname.endsWith('/api/changelog')) return releases;
  if (pathname.includes('/api/changelog/')) return release(pathname.split('/').pop());
  if (pathname.endsWith('/careers/postings')) return { accepting: true, items: postings };
  if (pathname.endsWith('/careers/postings/open-application')) return posting('open-application', open);
  if (pathname.includes('/careers/postings/')) return postings.find((p) => p.slug === pathname.split('/').pop());
  return undefined;
}

// Nothing leaves the machine: an address without an answer here behaves like a host that is down.
globalThis.fetch = async (input) => {
  const found = answer(new URL(typeof input === 'string' ? input : (input.url ?? String(input))));
  if (found === undefined) throw new TypeError('fetch failed');
  return Response.json(found);
};
