import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { CodeBlock, languageName } from "./code-block";
import { CopyButton } from "./copy-button";
import { cx, requireText } from "./cx";
import { responseParts, type ExchangeResponse } from "./exchange";
import type { CodeLanguage } from "./highlight";
import { SourceLine, type Source, type SourceDateLabel } from "./source-line";
import { Tabs } from "./tabs";
import { Window } from "./window";

export interface CodeFile {
  /** The tab or title: a file name ("client.ts"), a client ("basefyio-js", "curl"). */
  name: string;
  code: string;
  lang: CodeLanguage;
  /** 1-based lines to mark with the selection fill. */
  highlightLines?: number[];
}

export interface CodeWindowResponse {
  response: ExchangeResponse;
  /** Required: ISO date or date-time the response was recorded. Empty throws during rendering. */
  recordedAt: string;
  /** Required: the script or endpoint that recorded it. */
  source: Source;
  /** Default "Recorded". */
  dateLabel?: SourceDateLabel;
}

export interface CodeWindowProps {
  /** One file: its name is the window title. Several: file tabs in the strip. */
  files: [CodeFile, ...CodeFile[]];
  /** Names the file tabs for screen readers. Default "Files" (ui.code.files). */
  label?: string;
  /**
   * A recorded response beside the request (side by side once the window is at least 52rem wide,
   * stacked below that). Only with one file: the request. A response is data recorded by a
   * capture script, never typed by hand, so it carries its date and source like Exchange.
   */
  response?: CodeWindowResponse;
  /** "code" (default) follows the page theme; "terminal" is always dark. */
  tone?: "code" | "terminal";
  className?: string;
}

function Toolbar({ file }: { file: CodeFile }) {
  const t = useTranslations("ui.code");
  return (
    <>
      <span className="px-1.5 text-caption text-muted-foreground">{languageName(file.lang, t)}</span>
      <CopyButton text={file.code.replace(/\n+$/, "")} subject={file.name} />
    </>
  );
}

async function Code({ file }: { file: CodeFile }) {
  return <CodeBlock code={file.code} lang={file.lang} bare frame={false} highlightLines={file.highlightLines} />;
}

/**
 * Code in a product window: the file name (or file tabs) in the strip with its language and a copy
 * button, the highlighted code on the window's ground. Wraps CodeBlock (shiki at render time) and,
 * with a response, the request/response split of Exchange.
 */
export async function CodeWindow({ files, label, response, tone = "code", className }: CodeWindowProps) {
  const t = await getTranslations("ui.code");
  if (response) {
    requireText(response.recordedAt, "CodeWindow response.recordedAt");
    requireText(response.source?.label, "CodeWindow response.source.label");
    if (files.length > 1) throw new Error("basefyio ui: CodeWindow shows a response only beside a single request file.");
  }

  if (files.length > 1) {
    const items = await Promise.all(
      files.map(async (file, i) => ({
        id: `f${i}`,
        label: file.name,
        content: <Code file={file} />,
        aside: <Toolbar file={file} />,
      })),
    );
    return (
      <Window tone={tone} bare className={className}>
        <Tabs label={label ?? t("files")} items={items} variant="strip" />
      </Window>
    );
  }

  const [file] = files;
  if (!response) {
    return (
      <Window tone={tone} title={file.name} toolbar={<Toolbar file={file} />} className={className}>
        <Code file={file} />
      </Window>
    );
  }

  const { body, lang, statusLine } = responseParts(response.response);
  const ok = response.response.status < 400;
  return (
    <Window tone={tone} title={file.name} toolbar={<Toolbar file={file} />} className={cx("[container-type:inline-size]", className)}>
      <div className="grid min-w-0 grid-cols-1 [@container(min-width:52rem)]:grid-cols-2">
        <div className="flex min-w-0 flex-col">
          <div className="flex h-9 items-center border-b border-border px-4 text-body-sm font-medium text-muted-foreground">{t("request")}</div>
          <Code file={file} />
        </div>
        <div className="flex min-w-0 flex-col border-t border-border bg-subtle [@container(min-width:52rem)]:border-l [@container(min-width:52rem)]:border-t-0">
          <div className="flex h-9 items-center gap-2 border-b border-border px-4 text-body-sm text-muted-foreground">
            <span className="font-medium">{t("response")}</span>
            <span className={cx("font-bf-mono", ok ? "text-success-text" : "text-danger-text")}>{statusLine}</span>
          </div>
          <CodeBlock code={body} lang={lang} bare frame={false} />
        </div>
      </div>
      <div className="border-t border-border px-4 py-2">
        <SourceLine source={response.source} date={response.recordedAt} dateLabel={response.dateLabel ?? "Recorded"} />
      </div>
    </Window>
  );
}
