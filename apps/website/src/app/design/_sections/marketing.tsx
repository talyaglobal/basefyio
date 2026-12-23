import { ArrowRight } from "lucide-react";
import { ClientMessages } from "@/components/i18n/client-messages";
import { getPublicApiUrl } from "@/lib/site-url";
import { Accordion } from "@/ui/accordion";
import { Badge } from "@/ui/badge";
import { Button, type ButtonSize, type ButtonVariant } from "@/ui/button";
import { CodeBlock } from "@/ui/code-block";
import { CodeWindow } from "@/ui/code-window";
import { CommandPill } from "@/ui/command-pill";
import { DataGrid } from "@/ui/data-grid";
import { Glyph } from "@/ui/glyph";
import { Heading } from "@/ui/heading";
import { SectionHeading } from "@/ui/section-heading";
import { Stage } from "@/ui/stage";
import { StatusPill, type ServiceState } from "@/ui/status-pill";
import { Tabs } from "@/ui/tabs";
import { Window } from "@/ui/window";
import { CareersFieldsDemo, FileDropStates } from "../_components/form-demo";
import type { Theme } from "../_components/theme-pair";
import { WideSpecimen } from "../_components/theme-stack";
import { SAMPLE_SOURCE, SAMPLE_WRITTEN } from "../_lib/sample";
import { JS_EXAMPLE, SQL_EXAMPLE, TODO_COLUMNS, TODO_ROWS, curlExample } from "../_lib/todos";

function Sub({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Heading level={3} size="title-sm">
          {title}
        </Heading>
        {note ? <p className="max-w-[48rem] text-body-sm text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** The table editor as a window: the hero's first tab. */
function TableEditor({ rows = TODO_ROWS.length }: { rows?: number }) {
  return (
    <Window
      title={
        <span className="flex items-center gap-2">
          <Glyph name="database" size={16} className="text-brand-text" />
          <span className="text-foreground">todos</span>
          <span className="text-faint">Table editor</span>
        </span>
      }
      toolbar={
        <Badge tone="brand" shape="pill" className="mr-1">
          Row level security on
        </Badge>
      }
    >
      <DataGrid label="todos, sample rows" columns={TODO_COLUMNS} rows={TODO_ROWS.slice(0, rows)} selected={{ row: 2, column: 1 }} />
      <div className="flex h-9 items-center justify-between border-t border-border bg-subtle px-4 text-body-sm text-muted-foreground">
        <span className="tabular-nums">{rows} rows</span>
        <span>Sample data</span>
      </div>
    </Window>
  );
}

export function StageSection() {
  const apiUrl = getPublicApiUrl();
  const items = [
    { id: "table", label: "Table editor", content: <TableEditor /> },
    { id: "sql", label: "SQL editor", content: <CodeWindow files={[{ name: "open-todos.sql", code: SQL_EXAMPLE, lang: "sql" }]} /> },
    {
      id: "rest",
      label: "REST API",
      content: (
        <CodeWindow
          label="Clients"
          files={[
            { name: "basefyio-js", code: JS_EXAMPLE, lang: "javascript" },
            { name: "curl", code: curlExample(apiUrl), lang: "bash" },
          ]}
        />
      ),
    },
  ];
  return (
    <WideSpecimen
      id="stage"
      title="Stage, windows and pill tabs"
      intro={
        <p>
          The stage is the one saturated cobalt panel of a page: the hero visual and the closing band. Its 24px grid is an
          inline SVG pattern. A product window sits on it, 40px in, cropped by the stage&apos;s bottom edge. The pill tabs
          advance every six seconds with a progress line; pointing at them or focusing inside pauses them, choosing a tab
          stops them, and under reduced motion they stay still.
        </p>
      }
    >
      {(theme: Theme) => (
        <>
          <Sub title="Hero stage" note="Pill tabs on the stage, then the project window, cropped by the stage. The gold ring is the one live mark of the view.">
            <Stage className="h-[25rem] px-5 pt-6 md:h-[26rem] md:px-10 md:pt-8">
              <Tabs label={`Product views (${theme})`} items={items} variant="pill" tone="stage" autoAdvance={6000} listClassName="mx-auto" />
            </Stage>
          </Sub>
          <Sub title="Closing band" note="The other stage of a page: h2, one line, the inverse buttons at 48px and the command pill.">
            <Stage as="section" aria-label="Start with one project" className="flex flex-col items-start gap-6 px-6 py-14 md:px-14">
              <h2 className="max-w-[36rem] text-balance text-site-h2 font-semibold md:text-site-h2-lg">Start with one project</h2>
              <p className="max-w-[36rem] text-prose-lg text-stage-muted">The Free plan needs no card.</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="inverse" size="xl" href="#stage" iconEnd={ArrowRight}>
                  Start a project
                </Button>
                <Button variant="inverse-ghost" size="xl" href="#stage">
                  Read the docs
                </Button>
                <CommandPill command="npm install basefyio-js" tone="stage" />
              </div>
            </Stage>
          </Sub>
        </>
      )}
    </WideSpecimen>
  );
}

export function WindowsSection() {
  const apiUrl = getPublicApiUrl();
  return (
    <WideSpecimen
      id="windows"
      title="Windows"
      intro={
        <p>
          Every product visual is a window: 12px corners, <code>shadow-window</code> (a hairline ring and a layered cast), a 40px
          strip with a hairline, no traffic-light dots. Code windows wrap the server-highlighted code block; with a
          response they split into request and response and say where the response came from.
        </p>
      }
    >
      {() => (
        <>
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
            <Sub title="App window" note="A data grid with typed column headers.">
              <TableEditor rows={4} />
            </Sub>
            <Sub title="Code window" note="One file: its name in the strip, the language and copy at the right.">
              <CodeWindow files={[{ name: "client.js", code: JS_EXAMPLE, lang: "javascript" }]} />
            </Sub>
          </div>
          <Sub title="Request and response" note="Side by side from 52rem of window width, stacked below.">
            <CodeWindow
              files={[{ name: "curl", code: `curl "${apiUrl}/api/rest/v1/todos?select=id,title&limit=2" \\\n  -H "apikey: YOUR_ANON_KEY"`, lang: "bash" }]}
              response={{
                response: {
                  status: 200,
                  statusText: "OK",
                  body: {
                    data: [
                      { id: 1, title: "Write the welcome e-mail" },
                      { id: 2, title: "Add a policy for shared lists" },
                    ],
                    count: 2,
                  },
                },
                recordedAt: SAMPLE_WRITTEN,
                dateLabel: "Written",
                source: SAMPLE_SOURCE,
              }}
            />
          </Sub>
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
            <Sub title="File tabs" note="Several files: tabs in the strip; language and copy follow the selected file.">
              <CodeWindow
                label="Clients"
                files={[
                  { name: "basefyio-js", code: JS_EXAMPLE, lang: "javascript" },
                  { name: "curl", code: curlExample(apiUrl), lang: "bash" },
                ]}
              />
            </Sub>
            <Sub title="Terminal" note="Always dark, in either theme.">
              <Window tone="terminal" title="Terminal">
                <CodeBlock code="npm install basefyio-js" lang="bash" bare frame={false} />
              </Window>
            </Sub>
          </div>
        </>
      )}
    </WideSpecimen>
  );
}

const VARIANTS: Array<{ variant: ButtonVariant; label: string }> = [
  { variant: "primary", label: "Start a project" },
  { variant: "secondary", label: "Read the docs" },
  { variant: "ghost", label: "Cancel" },
  { variant: "destructive", label: "Delete" },
];
const SIZES: ButtonSize[] = ["sm", "md", "lg", "xl"];
const STATES: Array<{ state: ServiceState; label: string }> = [
  { state: "operational", label: "All systems operational" },
  { state: "degraded", label: "Degraded performance" },
  { state: "outage", label: "Partial outage" },
  { state: "maintenance", label: "Maintenance" },
  { state: "unknown", label: "Status unavailable" },
];

export function MarketingControlsSection() {
  return (
    <WideSpecimen
      id="buttons"
      title="Buttons, badges and pills"
      intro={
        <p>
          8px corners and weight 500. Primary is the cobalt fill with <code>shadow-brand</code>; secondary is the page ground
          with a decorative edge and <code>shadow-raised</code>; on the stage, inverse and inverse-ghost. Sizes 28, 32, 40 and 48px
          (48 only for the closing call to action). Hover changes colour, edge and depth; nothing moves.
        </p>
      }
    >
      {() => (
        <>
          <Sub title="On the page">
            <div className="flex flex-col gap-4">
              {SIZES.map((size) => (
                <div key={size} className="flex flex-wrap items-center gap-3">
                  <span className="w-8 font-bf-mono text-caption text-muted-foreground">{size}</span>
                  {VARIANTS.map(({ variant, label }) => (
                    <Button key={variant} variant={variant} size={size}>
                      {label}
                    </Button>
                  ))}
                </div>
              ))}
            </div>
          </Sub>
          <Sub title="On the stage">
            <Stage className="flex flex-col gap-4 p-8">
              {SIZES.map((size) => (
                <div key={size} className="flex flex-wrap items-center gap-3">
                  <span className="w-8 font-bf-mono text-caption text-stage-muted">{size}</span>
                  <Button variant="inverse" size={size}>
                    Start a project
                  </Button>
                  <Button variant="inverse-ghost" size={size}>
                    Read the docs
                  </Button>
                </div>
              ))}
            </Stage>
          </Sub>
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
            <Sub title="Badges" note="Tag (4px corners) for table cells, pill beside a name or in a menu. Gold marks the one live thing: Hiring.">
              <div className="flex flex-col gap-3">
                {(["tag", "pill"] as const).map((shape) => (
                  <div key={shape} className="flex flex-wrap items-center gap-2">
                    <Badge shape={shape} tone="neutral">Draft</Badge>
                    <Badge shape={shape} tone="brand">New</Badge>
                    <Badge shape={shape} tone="gold">Hiring</Badge>
                    <Badge shape={shape} tone="success">Active</Badge>
                    <Badge shape={shape} tone="warning">Paused</Badge>
                    <Badge shape={shape} tone="danger">Failed</Badge>
                  </div>
                ))}
              </div>
            </Sub>
            <Sub title="Command pill" note="The prompt is not copied or selectable.">
              <div className="flex flex-col items-start gap-3">
                <CommandPill command="npm install basefyio-js" />
              </div>
            </Sub>
          </div>
          <Sub title="Status pill" note="Presentational: the caller fetches the status summary and passes the state and words. Neutral when the API does not answer.">
            <div className="flex flex-wrap items-center gap-2">
              {STATES.map((s) => (
                <StatusPill key={s.state} state={s.state} label={s.label} href={s.state === "unknown" ? undefined : "#buttons"} />
              ))}
            </div>
            <Stage className="flex flex-wrap items-center gap-2 p-6">
              {STATES.map((s) => (
                <StatusPill key={s.state} tone="stage" state={s.state} label={s.label} />
              ))}
            </Stage>
          </Sub>
        </>
      )}
    </WideSpecimen>
  );
}

const QUESTIONS = [
  {
    id: "q-database",
    title: "What does every project get?",
    content: <p>Its own SQL database, with sign-in, storage and realtime on top. This answer is specimen text.</p>,
  },
  {
    id: "q-hosting",
    title: "Can I run it on my own servers?",
    content: <p>Specimen text: the answer stays in the page when the row is closed, so find-in-page and FAQ data read it.</p>,
    defaultOpen: true,
  },
  { id: "q-card", title: "Does the Free plan need a card?", content: <p>Specimen text for a third row.</p> },
];

export function AccordionSection() {
  return (
    <WideSpecimen
      id="accordion"
      title="Section heading and accordion"
      intro={
        <p>
          Section headings: h2 at 28/34, 36/42 from md, plain navy, with an optional lead, in one column or split. The
          accordion is native details rows with hairlines and a plus that becomes a minus; the content stays in the DOM.
        </p>
      }
    >
      {(theme: Theme) => (
        <>
          <SectionHeading
            id={`${theme}-sh-stacked`}
            title="One project, every part of a backend"
            lead="A SQL database for every project, with sign-in, storage and realtime on top. Stacked layout."
          />
          <SectionHeading
            id={`${theme}-sh-split`}
            layout="split"
            title="Hosted by us, or on your own servers"
            lead="Split layout: the heading on the left, the lead on the right, on one bottom line from lg."
            actions={
              <Button variant="secondary" href="#accordion" iconEnd={ArrowRight}>
                Compare hosting
              </Button>
            }
          />
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <h3 className="text-site-h2 font-semibold text-foreground">Questions</h3>
            </div>
            <div className="lg:col-span-8">
              <Accordion headingLevel={4} items={QUESTIONS.map((q) => ({ ...q, id: `${theme}-${q.id}` }))} />
            </div>
          </div>
        </>
      )}
    </WideSpecimen>
  );
}

export function CareersFormSection() {
  return (
    <WideSpecimen
      id="form-additions"
      title="File drop and form additions"
      intro={
        <p>
          For the careers form: a drop zone over a real file input that becomes a file card (type, name, size, Replace,
          Remove); inputs with a fixed prefix; a textarea with a live counter and a minimum; an error summary that links to
          each field. Choosing or dropping a file here uploads nothing.
        </p>
      }
    >
      {(theme: Theme) => (
        <ClientMessages paths={["ui"]}>
          <Sub title="File drop: empty, a file over it, chosen">
            <FileDropStates theme={theme} />
          </Sub>
          <Sub title="Fields after a submit with errors">
            <CareersFieldsDemo theme={theme} />
          </Sub>
        </ClientMessages>
      )}
    </WideSpecimen>
  );
}
