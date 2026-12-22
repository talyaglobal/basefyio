import { ArrowRight, Check, Minus } from "lucide-react";
import { docsUrl } from "@/lib/public-hosts";
import { getPublicApiUrl } from "@/lib/site-url";
import { CodeWindow } from "@/ui/code-window";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";

/** What the MCP docs state about access (content/docs/mcp.mdx, "How access is enforced" and "Migrations"). */
const RULES = [
  {
    title: "The token sets the limits",
    text: "Each tool needs a permission. A tool the token does not cover is not in the agent's list, and the permission is checked again on every call.",
  },
  {
    title: "Read-only means read-only",
    text: "Read queries run in a read-only transaction that is always rolled back, so a write hidden inside a function fails too.",
  },
  {
    title: "Risky migrations stop and ask",
    text: "A migration that can remove data is refused until the agent confirms it, and the refusal tells the agent to ask you first.",
  },
  {
    title: "Every call is on record",
    text: "The audit log keeps the token, the tool, the project and the outcome.",
  },
];

/** Tools from the MCP docs' tables, with what the "MCP (read-only)" preset does to each. */
const TOOLS: Array<{ tool: string; permission: string; does: string; readOnly: boolean }> = [
  { tool: "describe_table", permission: "schema:read", does: "Columns, types and keys", readOnly: true },
  { tool: "query_sql", permission: "sql:read", does: "One read-only statement", readOnly: true },
  { tool: "search_docs", permission: "projects:read", does: "Search the documentation", readOnly: true },
  { tool: "apply_migration", permission: "sql:run", does: "Run and record a migration", readOnly: false },
  { tool: "update_rows", permission: "data:write", does: "Change the rows that match", readOnly: false },
];

/**
 * Block 3: the MCP server. On the left what keeps an agent inside its limits; on the right the real
 * connect command (the docs' own, for two kinds of client) and which tools a read-only token shows.
 */
export async function Agents() {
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
          title="Let your coding agent work on the backend"
          lead="Connect Claude Code, Cursor or another MCP client. It can read your schema, run SQL, apply migrations and deploy functions, as far as you allow."
        />
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <dl className="flex flex-col divide-y divide-border border-y border-border">
              {RULES.map((r) => (
                <div key={r.title} className="flex flex-col gap-1 py-4">
                  <dt className="text-prose font-semibold text-foreground">{r.title}</dt>
                  <dd className="text-pretty text-body text-muted-foreground">{r.text}</dd>
                </div>
              ))}
            </dl>
            <Link href={docsUrl("/docs/mcp")} className="inline-flex items-center gap-1 self-start text-body">
              Connect an agent
              <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} />
            </Link>
          </div>

          <div className="flex min-w-0 flex-col gap-5 lg:col-span-7">
            <CodeWindow
              tone="terminal"
              label="MCP client"
              files={[
                { name: "Claude Code", code: claude, lang: "bash" },
                { name: ".mcp.json", code: json, lang: "json" },
              ]}
            />
            <div className="overflow-hidden rounded-lg border border-border bg-background shadow-soft-sm">
              <div className="flex items-baseline justify-between gap-4 border-b border-border bg-subtle px-4 py-2.5 text-body-sm">
                <h3 className="font-medium text-foreground">What a read-only token shows the agent</h3>
                <span className="hidden text-muted-foreground sm:inline">Some of the tools</span>
              </div>
              <ul className="divide-y divide-border">
                {TOOLS.map((t) => {
                  const Icon = t.readOnly ? Check : Minus;
                  return (
                    <li key={t.tool} className="flex items-center gap-3 px-4 py-2.5 text-body-sm">
                      <Icon aria-hidden="true" size={16} strokeWidth={1.75} className={t.readOnly ? "shrink-0 text-brand-text" : "shrink-0 text-faint"} />
                      <code className={t.readOnly ? "w-36 shrink-0 text-foreground" : "w-36 shrink-0 text-muted-foreground"}>{t.tool}</code>
                      <span className="hidden min-w-0 flex-1 truncate text-muted-foreground sm:block">{t.does}</span>
                      <span className="ml-auto shrink-0 text-right text-muted-foreground">
                        {t.readOnly ? "Available" : <>Hidden<span className="hidden md:inline">, needs {t.permission}</span></>}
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
