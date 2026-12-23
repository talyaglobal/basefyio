import { ArrowRight, Check, Minus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { docsUrl } from "@/lib/public-hosts";
import { getPublicApiUrl } from "@/lib/site-url";
import { CodeWindow } from "@/ui/code-window";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";

/** What the MCP docs state about access (content/docs/mcp.mdx, "How access is enforced" and "Migrations"). */
/** The words of each rule are home.agents.rules.<id>. */
const RULES = ["token", "readOnly", "migrations", "audit"] as const;

/** Tools from the MCP docs' tables, with what the "MCP (read-only)" preset does to each. What a tool does: home.agents.tools. */
const TOOLS = [
  { tool: "describe_table", permission: "schema:read", readOnly: true },
  { tool: "query_sql", permission: "sql:read", readOnly: true },
  { tool: "search_docs", permission: "projects:read", readOnly: true },
  { tool: "apply_migration", permission: "sql:run", readOnly: false },
  { tool: "update_rows", permission: "data:write", readOnly: false },
] as const;

/**
 * Block 3: the MCP server. On the left what keeps an agent inside its limits; on the right the real
 * connect command (the docs' own, for two kinds of client) and which tools a read-only token shows.
 */
export async function Agents() {
  const t = await getTranslations("home.agents");
  const endpoint = `${getPublicApiUrl()}/api/mcp`;
  const claude = `claude mcp add --transport http basefyio \\
  ${endpoint} \\
  --header "Authorization: Bearer \${BASEFYIO_MCP_TOKEN}"`;
  const json = JSON.stringify(
    { mcpServers: { basefyio: { type: "http", url: endpoint, headers: { Authorization: "Bearer ${BASEFYIO_MCP_TOKEN}" } } } },
    null,
    2,
  );

  return (
    <Section id="agents" spacing="spacious" rule={false} aria-labelledby="agents-title" data-home-section="agents">
      <Container className="flex flex-col gap-10 md:gap-12">
        <SectionHeading
          id="agents-title"
          layout="split"
          title={t("title")}
          lead={t("lead")}
        />
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <dl className="flex flex-col divide-y divide-border border-y border-border">
              {RULES.map((id) => (
                <div key={id} className="flex flex-col gap-1 py-4">
                  <dt className="text-prose font-semibold text-foreground">{t(`rules.${id}.title`)}</dt>
                  <dd className="text-pretty text-body text-muted-foreground">{t(`rules.${id}.text`)}</dd>
                </div>
              ))}
            </dl>
            <Link href={docsUrl("/docs/mcp")} className="inline-flex items-center gap-1 self-start text-body">
              {t("connect")}
              <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
            </Link>
          </div>

          <div className="flex min-w-0 flex-col gap-5 lg:col-span-7">
            <CodeWindow
              tone="terminal"
              label={t("clientLabel")}
              files={[
                { name: "Claude Code", code: claude, lang: "bash" },
                { name: ".mcp.json", code: json, lang: "json" },
              ]}
            />
            <div className="overflow-hidden rounded-lg border border-border bg-background shadow-soft-sm">
              <div className="flex items-baseline justify-between gap-4 border-b border-border bg-subtle px-4 py-2.5 text-body-sm">
                <h3 className="font-medium text-foreground">{t("toolsTitle")}</h3>
                <span className="hidden text-muted-foreground sm:inline">{t("toolsSome")}</span>
              </div>
              <ul className="divide-y divide-border">
                {TOOLS.map(({ tool, permission, readOnly }) => {
                  const Icon = readOnly ? Check : Minus;
                  return (
                    <li key={tool} className="flex items-center gap-3 px-4 py-2.5 text-body-sm">
                      <Icon aria-hidden="true" size={16} strokeWidth={1.75} className={readOnly ? "shrink-0 text-brand-text" : "shrink-0 text-faint"} />
                      <code className={readOnly ? "w-36 shrink-0 text-foreground" : "w-36 shrink-0 text-muted-foreground"}>{tool}</code>
                      {/* One line between lg and xl, where the column is narrowest; wraps everywhere else. */}
                      <span className="hidden min-w-0 flex-1 text-muted-foreground sm:block lg:max-xl:truncate" title={t(`tools.${tool}`)}>
                        {t(`tools.${tool}`)}
                      </span>
                      <span className="ml-auto shrink-0 text-right text-muted-foreground">
                        {readOnly
                          ? t("available")
                          : t.rich("hidden", { permission, detail: (words) => <span className="hidden md:inline">{words}</span> })}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      </Container>
    </Section>
  );
}
