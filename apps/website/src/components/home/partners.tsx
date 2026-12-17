import { Container } from "@/ui/container";
import styles from "./partners.module.css";

/** Sister products. Wordmarks are set in type until their own logo files are supplied. */
const PARTNERS = [
  { name: "buildfyio", host: "buildfyio.com", blurb: "Connect a GitHub repo and deploy it to production with auto SSL and scaling." },
  { name: "nfyio", host: "nfyio.com", blurb: "The developer cloud for launching SaaS: Postgres, auth, storage and AI." },
  { name: "payfyio", host: "payfyio.com", blurb: "One typed Node.js API for 23 payment providers." },
  { name: "authfyio", host: "authfyio.com", blurb: "Developer-first auth: sessions, OAuth, magic links, passkeys and MFA." },
  { name: "envfyio", host: "envfyio.com", blurb: "Self-hosted secrets and environments, with no plaintext secrets." },
  { name: "gitfyio", host: "gitfyio.com", blurb: "Git hosting for your team's code." },
  { name: "codefyio", host: "codefyio.com", blurb: "An AI-native code editor that turns chat into code, with any model." },
  { name: "sharefyio", host: "sharefyio.com", blurb: "Turns any database into a studio, APIs, automations and MCP tools." },
  { name: "excelfyio", host: "excelfyio.com", blurb: "Turns Excel workbooks into insights, dashboards and web apps." },
  { name: "mcpfyio", host: "mcpfyio.com", blurb: "Generates production-ready MCP servers from any code repository." },
] as const;

function Group({ hidden }: { hidden?: boolean }) {
  return (
    <ul className={styles.group} aria-hidden={hidden ? true : undefined}>
      {PARTNERS.map((p) => (
        <li key={p.host} className="shrink-0">
          <a
            href={`https://${p.host}`}
            target="_blank"
            rel="noopener"
            tabIndex={hidden ? -1 : undefined}
            aria-label={`${p.name} (${p.host})`}
            className="flex w-72 flex-col items-start gap-0.5 px-8 py-1 text-muted-foreground transition-colors duration-fast ease-site hover:text-foreground md:px-10"
          >
            <span className="text-title-sm font-semibold">{p.name}</span>
            <span className="text-body-sm">{p.blurb}</span>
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
