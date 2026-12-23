"use client";

import NextLink from "next/link";
import type { ComponentProps } from "react";
import { useSiteLocale } from "@/components/i18n/locale-provider";
import { isUnlocalizedPath, localizeHref } from "@/lib/i18n/href";

/**
 * The only place that imports next/link (scripts/check-seo-links.mjs checks it). `href` is always
 * the English address; the reader's language prefix is added here. While English is the only
 * language, both components render exactly what next/link and <a> would.
 */
export type LocaleLinkProps = Omit<ComponentProps<"a">, "href"> & { href: string };

/** A link that navigates in place, through next/link. */
export function LocaleLink({ href, ...rest }: LocaleLinkProps) {
  const { locale, reload, multilingual } = useSiteLocale();
  // Pages without a language render under another <html lang>: entering or leaving them loads a document.
  if (multilingual && !href.startsWith("#") && (reload || isUnlocalizedPath(href.split(/[?#]/)[0]))) {
    return <a href={localizeHref(href, locale)} {...rest} />;
  }
  return <NextLink href={localizeHref(href, locale)} {...rest} />;
}

/** A plain anchor: other hosts of ours (docs, status) get the prefix, every other address is left as it is. */
export function LocaleAnchor({ href, ...rest }: LocaleLinkProps) {
  const { locale } = useSiteLocale();
  return <a href={localizeHref(href, locale)} {...rest} />;
}
