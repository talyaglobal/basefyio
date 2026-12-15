import { Play, Plus, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/ui/badge";
import { buttonClass } from "@/ui/button";
import { cx } from "@/ui/cx";
import { DataGrid } from "@/ui/data-grid";
import { Glyph, type GlyphName } from "@/ui/glyph";
import { Window } from "@/ui/window";
import { CodeLines } from "./code-lines";
import {
  JS_EXAMPLE,
  OPEN_TODO_COLUMNS,
  OPEN_TODO_ROWS,
  REST_REQUEST_LINE,
  SQL_QUERY,
  TODO_COLUMNS,
  TODO_ROWS,
  curlExample,
} from "./sample";

/*
 * The project window of the hero: three views of one sample project, drawn in HTML so they stay
 * sharp, themed and legible on a phone. The rail and toolbars repeat the dashboard's own labels
 * (Data, SQL Editor, REST API, "Row level security"); the rows are sample data.
 */

type RailItem = { label: string; glyph: GlyphName };

/** A subset of the dashboard's project menu, in its order. */
const RAIL: RailItem[] = [
  { label: "Data", glyph: "database" },
  { label: "SQL Editor", glyph: "cli" },
  { label: "Auth", glyph: "auth" },
  { label: "Storage", glyph: "storage" },
  { label: "REST API", glyph: "rest-api" },
  { label: "Realtime", glyph: "realtime" },
  { label: "Flows", glyph: "flows" },
  { label: "Backup & Export", glyph: "backups" },
];

/** The project menu: icons only at md, icons and labels from lg, gone below md. */
function Rail({ active }: { active: string }) {
  return (
    <div aria-hidden="true" className="hidden w-12 shrink-0 flex-col gap-0.5 border-r border-border bg-subtle p-1.5 md:flex lg:w-48 lg:p-2">
      <div className="mb-2 hidden items-center gap-2 px-2 pb-2 pt-1 lg:flex">
        <span className="flex size-7 items-center justify-center rounded-[6px] border border-border bg-background text-brand-text">
          <Glyph name="database" size={16} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-body-sm font-medium text-foreground">todo-app</span>
          <span className="truncate text-caption text-faint">Sample project</span>
        </span>
      </div>
      {RAIL.map((item) => {
        const on = item.label === active;
        return (
          <span
            key={item.label}
            className={cx(
              "flex h-8 items-center justify-center gap-2.5 rounded-[6px] text-body-sm lg:justify-start lg:px-2",
              on ? "bg-brand-subtle font-medium text-brand-text" : "text-muted-foreground",
            )}
          >
            <Glyph name={item.glyph} size={18} className={on ? "text-brand-text" : "text-faint"} />
            <span className="hidden truncate lg:inline">{item.label}</span>
          </span>
        );
      })}
    </div>
  );
}

/** A dashboard button drawn for the picture: not focusable, not announced. */
function Pictured({ children, tone = "secondary" }: { children: ReactNode; tone?: "secondary" | "primary" }) {
  return (
    <span aria-hidden="true" className={buttonClass(tone, "sm", "pointer-events-none hidden sm:inline-flex")}>
      {children}
    </span>
  );
}

/** The window every view sits in: fixed height, so it runs past the stage's bottom edge and is cropped by it. */
function ProjectWindow({ crumb, active, children }: { crumb: string; active: string; children: ReactNode }) {
  return (
    <Window
      className="h-[30rem] md:h-[34rem]"
      bodyClassName="flex min-h-0"
      title={
        <span className="flex items-center gap-1.5">
          <span className="text-foreground">todo-app</span>
          <span aria-hidden="true" className="text-faint">
            /
          </span>
          <span>{crumb}</span>
        </span>
      }
      toolbar={<span className="hidden pr-2 text-caption text-faint sm:inline">Sample data</span>}
    >
      <Rail active={active} />
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </Window>
  );
}

export function TableEditorView() {
  return (
    <ProjectWindow crumb="Data" active="Data">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <Glyph name="database" size={16} className="text-brand-text" />
        <span className="font-bf-mono text-body-sm font-medium text-foreground">todos</span>
        <Badge className="tabular-nums">{TODO_ROWS.length} rows</Badge>
        <Badge tone="brand" className="gap-1">
          <ShieldCheck aria-hidden="true" size={12} strokeWidth={1.75} />
          Row level security on
        </Badge>
        <span className="ml-auto flex items-center gap-2">
          <Pictured>
            <Plus aria-hidden="true" size={14} strokeWidth={1.75} />
            Column
          </Pictured>
          <Pictured>
            <Plus aria-hidden="true" size={14} strokeWidth={1.75} />
            Row
          </Pictured>
        </span>
      </div>
      <DataGrid
        label="todos, sample rows"
        className="hidden md:block"
        columns={TODO_COLUMNS}
        rows={TODO_ROWS}
        selected={{ row: 2, column: 1 }}
      />
      <DataGrid
        label="todos, sample rows"
        className="md:hidden"
        rowNumbers={false}
        columns={[TODO_COLUMNS[1], TODO_COLUMNS[2]]}
        rows={TODO_ROWS.slice(0, 4).map((r) => [r[1], r[2]])}
        selected={{ row: 2, column: 0 }}
      />
    </ProjectWindow>
  );
}

export async function SqlEditorView() {
  return (
    <ProjectWindow crumb="SQL Editor" active="SQL Editor">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <span className="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-border bg-subtle px-2.5 font-bf-mono text-body-sm text-foreground">
          open-todos.sql
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Pictured>
            <Play aria-hidden="true" size={14} strokeWidth={1.75} />
            Run
          </Pictured>
        </span>
      </div>
      <CodeLines code={SQL_QUERY} lang="sql" label="SQL query" numbers cursor className="shrink-0 py-4" />
      <div className="flex h-9 shrink-0 items-center gap-3 border-y border-border bg-subtle px-3 text-body-sm text-muted-foreground md:px-4">
        <span className="font-medium text-foreground">Results</span>
        <span className="tabular-nums">{OPEN_TODO_ROWS.length} rows</span>
      </div>
      <DataGrid label="Query result, sample rows" className="hidden md:block" columns={OPEN_TODO_COLUMNS} rows={OPEN_TODO_ROWS} />
      <DataGrid
        label="Query result, sample rows"
        className="md:hidden"
        rowNumbers={false}
        columns={[OPEN_TODO_COLUMNS[1]]}
        rows={OPEN_TODO_ROWS.map((r) => [r[1]])}
      />
    </ProjectWindow>
  );
}

export async function RestView({ apiUrl }: { apiUrl: string }) {
  const [method, ...path] = REST_REQUEST_LINE.split(" ");
  return (
    <ProjectWindow crumb="REST API" active="REST API">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <Badge tone="success" className="font-bf-mono">
          {method}
        </Badge>
        <span className="min-w-0 truncate font-bf-mono text-body-sm text-foreground">{path.join(" ")}</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="flex min-w-0 flex-col">
          <div className="flex h-9 shrink-0 items-center border-b border-border px-4 text-body-sm font-medium text-muted-foreground">basefyio-js</div>
          <CodeLines code={JS_EXAMPLE} lang="javascript" label="basefyio-js" />
        </div>
        <div className="flex min-w-0 flex-col border-t border-border bg-subtle lg:border-l lg:border-t-0">
          <div className="flex h-9 shrink-0 items-center border-b border-border px-4 text-body-sm font-medium text-muted-foreground">
            curl, the same request
          </div>
          <CodeLines code={curlExample(apiUrl)} lang="bash" label="curl" />
        </div>
      </div>
    </ProjectWindow>
  );
}
