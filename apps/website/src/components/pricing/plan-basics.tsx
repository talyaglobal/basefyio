import { Heading } from "@/ui/heading";

/**
 * What holds on every plan, Free included. Each line is a fact of the platform: nightly backups of
 * active projects, 14 days (project-export.service.ts runDailyAutoBackups, docs/backups), Functions
 * on every plan (entitlement-key.ts FUNCTIONS_PLAN_NAMES, opened project by project), no card on
 * Free (billing-plan-rules.ts planMustKeepCard), flat price (docs/pricing-and-limits).
 */
const BASICS: Array<{ title: string; text: string }> = [
  { title: "The whole backend", text: "A SQL database, REST API, auth, file storage and realtime in every project." },
  { title: "Functions", text: "Your own server code, up to the plan's limits. Being opened project by project." },
  { title: "Daily backups", text: "Every active project is backed up each night. Backups are kept 14 days." },
  { title: "No overage charges", text: "Usage beyond a limit is never added to the bill. Free needs no credit card." },
];

export function PlanBasics() {
  return (
    <div className="flex flex-col gap-5 border-t border-border pt-8">
      <Heading level={2} size="title">
        What every plan includes
      </Heading>
      <dl className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
        {BASICS.map((b) => (
          <div key={b.title} className="flex flex-col gap-1">
            <dt className="text-prose font-semibold text-foreground">{b.title}</dt>
            <dd className="text-body text-muted-foreground">{b.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The education discount as the billing code grants it (student.discount). One line from lg, wrapped below. */
export function EducationLine({ className }: { className?: string }) {
  return (
    <p className={className}>
      Education discount: 90% off the Pro plan&apos;s monthly price once you verify an academic{" "}
      <span className="whitespace-nowrap">e-mail</span> address.
    </p>
  );
}
