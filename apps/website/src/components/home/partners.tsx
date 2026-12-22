import { Container } from "@/ui/container";
import styles from "./partners.module.css";

/** Sister products. Wordmarks are set in type until their own logo files are supplied. */
const PARTNERS = [
  { name: "buildfyio", host: "buildfyio.com", blurb: "Ship any repo to production" },
  { name: "nfyio", host: "nfyio.com", blurb: "Developer cloud for SaaS" },
  { name: "payfyio", host: "payfyio.com", blurb: "Unified payments API" },
  { name: "authfyio", host: "authfyio.com", blurb: "Auth with passkeys and MFA" },
  { name: "envfyio", host: "envfyio.com", blurb: "Self-hosted secrets manager" },
  { name: "gitfyio", host: "gitfyio.com", blurb: "Git hosting for teams" },
  { name: "codefyio", host: "codefyio.com", blurb: "AI-native code editor" },
  { name: "sharefyio", host: "sharefyio.com", blurb: "Databases as APIs and MCP" },
  { name: "excelfyio", host: "excelfyio.com", blurb: "Excel to dashboards and apps" },
  { name: "mcpfyio", host: "mcpfyio.com", blurb: "MCP servers from any repo" },
] as const;

function Group({ hidden }: { hidden?: boolean }) {
  return (
    <ul className={styles.group} aria-hidden={hidden ? true : undefined}>
      {PARTNERS.map((p) => (
        <li key={p.host} className="shrink-0">
          <a
            href={`https://${p.host}`}
            target="_blank"
            rel="noopener noreferrer"
            tabIndex={hidden ? -1 : undefined}
            aria-label={`${p.name} (${p.host})`}
            className="flex w-72 flex-col items-start gap-0.5 px-8 py-1 text-muted-foreground transition-colors duration-fast ease-site hover:text-foreground md:px-10"
          >
            <span className="text-title-sm font-semibold">{p.name}</span>
            <span className="whitespace-nowrap text-body-sm">{p.blurb}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** A quiet grey strip of the other products, between the hero text and the product window. */
export function Partners() {
  return (
    <Container className="mt-10 md:mt-14">
      <section aria-labelledby="partners-title" className="border-y border-border py-5">
        <h2 id="partners-title" className="mb-3 text-body-sm font-medium text-muted-foreground">
          Our partners
        </h2>
        <div className={styles.viewport}>
          <div className={styles.track}>
            <Group />
            <Group hidden />
          </div>
        </div>
      </section>
    </Container>
  );
}
