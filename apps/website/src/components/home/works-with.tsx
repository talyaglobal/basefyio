import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { LocaleLink } from "@/ui/locale-link";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { CodeWindow, type CodeFile } from "@/ui/code-window";
import { Container } from "@/ui/container";
import { InlineCode } from "@/ui/inline-code";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";

/** The guides whose own example is shown as a tab, and the language it is written in. */
const SHOWN: Array<{ slug: string; lang: CodeFile["lang"] }> = [
  { slug: "nextjs", lang: "tsx" },
  { slug: "react", lang: "tsx" },
  { slug: "vue", lang: "typescript" },
  { slug: "sveltekit", lang: "typescript" },
  { slug: "nodejs", lang: "typescript" },
];

function shownFiles(): [CodeFile, ...CodeFile[]] {
  const [first, ...rest] = SHOWN.map(({ slug, lang }) => {
    const guide = INTEGRATIONS.find((i) => i.slug === slug);
    if (!guide) throw new Error(`No integration guide named ${slug}`);
    return { name: guide.name, code: guide.usage, lang };
  });
  if (!first) throw new Error("No integration guide to show");
  return [first, ...rest];
}

/**
 * Block 4: reading a table from the reader's own framework. The code is each integration guide's
 * example (the registry behind /integrations/[slug]), so the home page and the guide never differ.
 * Names only: no third-party logos.
 */
export function WorksWith() {
  const t = useTranslations("home.worksWith");
  return (
    <Section spacing="spacious" className="bg-subtle" aria-labelledby="works-with-title" data-home-section="works-with">
      <Container className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
        <div className="flex flex-col gap-6 lg:col-span-5">
          <div className="flex flex-col gap-4">
            <h2 id="works-with-title" className="text-balance text-site-h2 font-semibold text-foreground md:text-site-h2-lg">
              {t("title")}
            </h2>
            <p className="text-pretty text-prose-lg text-muted-foreground">
              {t.rich("lead", {
                name: "basefyio-js",
                package: (words) => <InlineCode className="whitespace-nowrap">{words}</InlineCode>,
              })}
            </p>
          </div>
          <ul className="flex flex-wrap gap-2" aria-label={t("guidesLabel")}>
            {INTEGRATIONS.map((i) => (
              <li key={i.slug}>
                <LocaleLink
                  href={`/integrations/${i.slug}`}
                  className="inline-flex h-9 items-center rounded-[10px] border border-border bg-background px-3 text-body font-medium text-foreground transition-colors duration-fast ease-site hover:border-border-strong hover:bg-hover"
                >
                  {i.name}
                </LocaleLink>
              </li>
            ))}
          </ul>
          <Link href="/integrations" className="inline-flex items-center gap-1 self-start text-body">
            {t("allGuides")}
            <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
          </Link>
        </div>
        <div className="min-w-0 lg:col-span-7">
          <CodeWindow label={t("codeLabel")} files={shownFiles()} className="lg:min-h-[21rem]" />
        </div>
      </Container>
    </Section>
  );
}
