import { Fragment, type ReactNode } from "react";
import { cx } from "./cx";
import { Link } from "./link";
import { isoDay } from "./source-line";

export interface DocLineProps {
  /** The platform version, read from the build or the changelog, never typed by hand; links to its changelog entry. */
  version?: { value: string; href: string };
  /** ISO date the page was last changed (or, with dateLabel "Released", the version came out). */
  updated?: string;
  /** The word before the date. Default "Updated". */
  dateLabel?: "Updated" | "Released";
  /** e.g. { label: "AGPL-3.0", href: "https://github.com/…/LICENSE" }. */
  licence?: { label: string; href?: string };
  /** e.g. "Default". */
  region?: string;
  /** Docs: which installation the page applies to. */
  appliesTo?: "Hosted" | "Self-hosted" | "Hosted and self-hosted";
  /** Docs: the version the feature appeared in, e.g. "5.2.0". */
  since?: string;
  /** Docs: link to the page's Markdown source. */
  markdownHref?: string;
  /** Docs: link to edit the page's source ("Edit this page on GitHub"). */
  editHref?: string;
  className?: string;
}

/**
 * The plain line under a page title: version, updated date, licence, region, and on docs pages
 * the installation it applies to, the version it appeared in and a Markdown link. Values are
 * passed in; nothing here is hard-coded. No ground, no dots, no animation.
 */
export function DocLine({ version, updated, dateLabel = "Updated", licence, region, appliesTo, since, markdownHref, editHref, className }: DocLineProps) {
  const items: Array<{ key: string; node: ReactNode }> = [];
  if (version)
    items.push({
      key: "version",
      node: (
        <>
          Version <Link href={version.href}>{version.value}</Link>
        </>
      ),
    });
  if (updated)
    items.push({
      key: "updated",
      node: (
        <>
          {dateLabel} <time dateTime={updated}>{isoDay(updated)}</time>
        </>
      ),
    });
  if (licence)
    items.push({
      key: "licence",
      node: licence.href ? (
        <>
          Licence <Link href={licence.href}>{licence.label}</Link>
        </>
      ) : (
        <>Licence {licence.label}</>
      ),
    });
  if (region) items.push({ key: "region", node: <>Region {region}</> });
  if (appliesTo)
    items.push({
      key: "applies",
      // The default is a plain statement; a restriction reads as one ("Hosted only").
      node: appliesTo === "Hosted and self-hosted" ? <>Applies to hosted and self-hosted</> : <>{appliesTo} only</>,
    });
  if (since) items.push({ key: "since", node: <>Since {since}</> });
  if (markdownHref) items.push({ key: "md", node: <Link href={markdownHref}>View as Markdown</Link> });
  if (editHref) items.push({ key: "edit", node: <Link href={editHref}>Edit this page on GitHub</Link> });

  if (items.length === 0) throw new Error("basefyio ui: DocLine needs at least one value.");

  return (
    <p className={cx("text-body-sm text-muted-foreground", className)}>
      {items.map((item, i) => (
        <Fragment key={item.key}>
          {i > 0 ? <span aria-hidden="true"> · </span> : null}
          <span className="whitespace-nowrap">{item.node}</span>
        </Fragment>
      ))}
    </p>
  );
}
