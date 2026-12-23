import { useTranslations } from "next-intl";
import { Container } from "@/ui/container";
import styles from "./partners.module.css";

/** Sister products. Wordmarks are set in type until their own logo files are supplied. */
const PARTNERS = [
  { name: "buildfyio", host: "buildfyio.com" },
  { name: "nfyio", host: "nfyio.com" },
  { name: "payfyio", host: "payfyio.com" },
  { name: "authfyio", host: "authfyio.com" },
  { name: "envfyio", host: "envfyio.com" },
  { name: "gitfyio", host: "gitfyio.com" },
  { name: "codefyio", host: "codefyio.com" },
  { name: "sharefyio", host: "sharefyio.com" },
  { name: "excelfyio", host: "excelfyio.com" },
  { name: "mcpfyio", host: "mcpfyio.com" },
] as const;

function Group({ hidden }: { hidden?: boolean }) {
  const t = useTranslations("home.partners.blurbs");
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
            <span className="whitespace-nowrap text-body-sm">{t(p.name)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** A quiet grey strip of the other products, under the product window. */
export function Partners() {
  const t = useTranslations("home.partners");
  return (
    <Container className="mt-10 md:mt-14">
      <section aria-labelledby="partners-title" className="border-y border-border py-5">
        <h2 id="partners-title" className="mb-3 text-body-sm font-medium text-muted-foreground">
          {t("title")}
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
