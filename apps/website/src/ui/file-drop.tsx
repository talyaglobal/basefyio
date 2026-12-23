"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from "react";
import { formatFigure } from "@/lib/i18n/numbers";
import { Badge } from "./badge";
import { Button } from "./button";
import { cx } from "./cx";
import { Glyph } from "./glyph";

/** What FileDrop shows about the chosen file. A File has this shape. */
export interface FileSummary {
  name: string;
  /** Bytes. */
  size: number;
  /** The MIME type the browser reported (may be empty). */
  type: string;
}

export type FileRejection = "type" | "size";

export interface FileDropProps {
  /** The chosen file, or null. Controlled: the caller keeps it. */
  value: FileSummary | null;
  /** A file was chosen or dropped (and passed the accept and size checks), or removed (null). */
  onChange: (file: File | null) => void;
  /** A file failed the checks; it is not passed to onChange. The caller shows the error. */
  onReject?: (reason: FileRejection, file: File) => void;
  /** As on <input type="file">: extensions and MIME types, comma separated (".pdf,.docx"). */
  accept?: string;
  /** Largest size in bytes. */
  maxBytes?: number;
  /**
   * The empty zone's sentence, naming what is asked for, from the caller's own messages; `choose` draws
   * the part that looks like a link. Default: "Drop a file here, or choose a file" (ui.fileDrop.prompt).
   */
  prompt?: (choose: (words: ReactNode) => ReactNode) => ReactNode;
  /** The same, while a file is over the zone. Default: "Drop to add a file". */
  release?: ReactNode;
  /** The rules under the prompt: "PDF or DOCX, up to 10 MB". */
  rules?: string;
  /** From Field: the control id, its description, the error state, required. */
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true | boolean;
  required?: boolean;
  name?: string;
  disabled?: boolean;
  /** For the design specimen only: draw the "file over the zone" state without a drag. */
  previewState?: "dragging";
  className?: string;
}

const UNITS = ["bytes", "KB", "MB", "GB"];

/** 1,024-based sizes with one decimal from KB up: "812 bytes", "48.2 KB", "1.4 MB". */
export function formatBytes(size: number, locale: string): string {
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${formatFigure(value, locale)} bytes` : `${formatFigure(value.toFixed(1), locale)} ${UNITS[unit]}`;
}

/** The short type word for the file card: the extension, upper-cased ("PDF", "DOCX"); null when nothing tells. */
function typeWord(file: FileSummary): string | null {
  const ext = /\.([a-z0-9]{1,6})$/i.exec(file.name)?.[1];
  return (ext ?? file.type.split("/")[1])?.toUpperCase() ?? null;
}

function accepts(file: File, accept: string | undefined): boolean {
  if (!accept) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) =>
      rule.startsWith(".") ? name.endsWith(rule) : rule.endsWith("/*") ? type.startsWith(rule.slice(0, -1)) : type === rule,
    );
}

/**
 * A drop zone over a real file input. Empty, it is a dashed zone: drop a file on it, or click it
 * (or focus it and press Enter or Space) to open the file picker. With a file it becomes a card
 * with the type, name and size, and Replace and Remove. Checks type and size before handing the
 * file over. No upload: the caller sends the file.
 *
 * The file input is the control (labelled by Field, keyboard-operable, announced by screen
 * readers); the zone is its visible face.
 */
export function FileDrop({
  value,
  onChange,
  onReject,
  accept,
  maxBytes,
  prompt,
  release,
  rules,
  id,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  required,
  name,
  disabled,
  previewState,
  className,
}: FileDropProps) {
  const t = useTranslations("ui.fileDrop");
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  const dragging = over || previewState === "dragging";

  const hidden = (words: ReactNode) => <span className="sr-only">{words}</span>;

  const choose = (words: ReactNode) => <span className="font-medium text-link underline underline-offset-2">{words}</span>;

  function take(file: File | undefined) {
    if (!file) return;
    if (!accepts(file, accept)) return onReject?.("type", file);
    if (maxBytes !== undefined && file.size > maxBytes) return onReject?.("size", file);
    onChange(file);
  }

  function onInput(event: ChangeEvent<HTMLInputElement>) {
    take(event.target.files?.[0]);
    // Clear the input so choosing the same file again still fires a change.
    event.target.value = "";
  }

  const drag = disabled
    ? {}
    : {
        onDragEnter(event: DragEvent) {
          event.preventDefault();
          depth.current += 1;
          setOver(true);
        },
        onDragOver(event: DragEvent) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        },
        onDragLeave() {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setOver(false);
        },
        onDrop(event: DragEvent) {
          event.preventDefault();
          depth.current = 0;
          setOver(false);
          take(event.dataTransfer.files?.[0]);
        },
      };

  const fileInput = (
    <input
      ref={input}
      id={id}
      name={name}
      type="file"
      accept={accept}
      required={required && !value}
      disabled={disabled}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      onChange={onInput}
      className="peer sr-only"
    />
  );

  if (value) {
    return (
      <div {...drag} className={cx("flex flex-col", className)}>
        {fileInput}
        <div
          className={cx(
            "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[8px] border bg-background py-3 pl-3 pr-2 shadow-raised transition-colors duration-fast ease-site",
            "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
            dragging ? "border-link bg-brand-subtle" : invalid ? "border-danger" : "border-border-strong",
          )}
        >
          <Glyph name="blog" size={24} className="text-brand-text" />
          <div className="flex min-w-0 flex-1 basis-32 flex-col">
            <p className="truncate text-body font-medium text-foreground" title={value.name}>
              {value.name}
            </p>
            <p className="flex items-center gap-2 text-body-sm text-muted-foreground">
              <Badge tone="brand">{typeWord(value) ?? t("unknownType")}</Badge>
              <span className="tabular-nums">{value.size < 1024 ? t("bytes", { count: value.size, size: formatFigure(value.size, locale) }) : formatBytes(value.size, locale)}</span>
            </p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button size="sm" variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
              {t.rich("replace", { name: value.name, hidden })}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                onChange(null);
                input.current?.focus();
              }}
            >
              {t.rich("remove", { name: value.name, hidden })}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div {...drag} className={cx("flex flex-col", className)}>
      {fileInput}
      <label
        htmlFor={id}
        className={cx(
          "flex cursor-pointer flex-col items-center gap-2 rounded-[8px] border px-6 py-8 text-center transition-colors duration-fast ease-site",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
          dragging
            ? "border-solid border-link bg-brand-subtle"
            : cx("border-dashed bg-subtle hover:border-link hover:bg-brand-subtle/60", invalid ? "border-danger" : "border-input"),
          disabled && "pointer-events-none opacity-50",
        )}
      >
        <Glyph name="storage" size={24} className="text-brand-text" />
        <span className="text-body text-foreground">
          {dragging ? (
            <span className="font-medium">{release ?? t("release")}</span>
          ) : prompt ? (
            prompt(choose)
          ) : (
            t.rich("prompt", { choose })
          )}
        </span>
        {rules ? <span className="text-body-sm text-muted-foreground">{rules}</span> : null}
      </label>
    </div>
  );
}
