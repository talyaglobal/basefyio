import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { CodeBlock } from "./code-block";
import { cx, requireText } from "./cx";
import type { CodeLanguage } from "./highlight";
import { SourceLine, type Source, type SourceDateLabel } from "./source-line";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface ExchangeRequest {
  code: string;
  lang: CodeLanguage;
  /** Default "Request" (ui.code.request). */
  title?: ReactNode;
}

export interface ExchangeResponse {
  status: number;
  /** The reason phrase: "OK", "Created", "Not Found". */
  statusText: string;
  /** Default "HTTP/1.1". */
  protocol?: string;
  /** The recorded body: a string as captured, or parsed JSON (printed with two-space indent). */
  body: string | JsonValue;
  /** Default "json" for parsed bodies, "text" for strings. */
  lang?: CodeLanguage;
}

export interface ExchangeProps {
  request: ExchangeRequest;
  response: ExchangeResponse;
  /** Required: ISO date or date-time the response was recorded. Empty throws during rendering. */
  recordedAt: string;
  /** Required: the script or endpoint that recorded it. An empty label throws during rendering. */
  source: Source;
  /** What happened on the date in the source line. Default "Recorded". */
  dateLabel?: SourceDateLabel;
  /**
   * "auto" (default): side by side once the Exchange itself is at least 52rem wide (a container
   * query, so it works the same in a docs column and in a full-width band), stacked below that.
   * "stacked": always request above response.
   */
  layout?: "auto" | "stacked";
  className?: string;
}

/** The printable body, its language and the status line of a recorded response (shared with CodeWindow). */
export function responseParts(response: ExchangeResponse): { body: string; lang: CodeLanguage; statusLine: string } {
  const body = typeof response.body === "string" ? response.body : JSON.stringify(response.body, null, 2);
  const lang = response.lang ?? (typeof response.body === "string" ? "text" : "json");
  const statusLine = `${response.protocol ?? "HTTP/1.1"} ${response.status} ${response.statusText}`;
  return { body, lang, statusLine };
}

/**
 * A request beside its recorded response, with the response's status line and a source line.
 * The response is data passed in, never typed into the page: a capture script records it
 * against a test project. Without `recordedAt` and `source` it does not compile, and empty
 * values throw at render time, so a static build fails rather than show unsourced output.
 */
export async function Exchange({
  request,
  response,
  recordedAt,
  source,
  dateLabel = "Recorded",
  layout = "auto",
  className,
}: ExchangeProps) {
  requireText(recordedAt, "Exchange recordedAt");
  if (!source) throw new Error("basefyio ui: Exchange needs a source.");
  requireText(source.label, "Exchange source.label");

  const t = await getTranslations("ui.code");
  const { body, lang: bodyLang, statusLine } = responseParts(response);

  return (
    <figure className={cx("flex min-w-0 flex-col gap-2 [container-type:inline-size]", className)}>
      <div
        className={cx(
          "grid min-w-0 grid-cols-1 gap-3",
          layout === "auto" && "[@container(min-width:52rem)]:grid-cols-2",
        )}
      >
        <CodeBlock code={request.code} lang={request.lang} title={request.title ?? t("request")} />
        <CodeBlock
          code={body}
          lang={bodyLang}
          title={t.rich("responseStatus", {
            status: statusLine,
            code: (words: ReactNode) => <span className="font-bf-mono text-foreground">{words}</span>,
          })}
        />
      </div>
      <figcaption>
        <SourceLine source={source} date={recordedAt} dateLabel={dateLabel} />
      </figcaption>
    </figure>
  );
}
