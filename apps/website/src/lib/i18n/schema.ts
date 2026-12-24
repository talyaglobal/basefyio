import { ADDRESS_MODE, localizeAbsoluteUrl, type AddressMode } from "./href.ts";
import { hasTranslation, isTranslatedPath, type HasTranslation } from "./translations.ts";

type Thing = Record<string, unknown>;

/** The brand itself is one entity in every language: its addresses stay the English ones. */
const BRAND = new Set(["Organization", "WebSite", "SoftwareApplication"]);
/** Types whose @id is a page address rather than the name of an entity. */
const PAGES = new Set(["WebPage", "AboutPage", "CollectionPage"]);

/**
 * JSON-LD for the page in `locale`, from the English one: page addresses (`url`, `item`, the @id of a
 * page) on `base` get the prefix, if addresses have one, and inLanguage names the language. A page
 * without a translation keeps its English address and its "en".
 */
export function localizeSchema(data: Thing, locale: string, base: string, has: HasTranslation = hasTranslation, mode: AddressMode = ADDRESS_MODE): Thing {
  const origin = base.replace(/\/$/, "");
  const pathOf = (value: unknown): string | null => {
    if (typeof value !== "string" || !(value === origin || value.startsWith(`${origin}/`))) return null;
    return value.slice(origin.length).split(/[?#]/)[0] || "/";
  };
  const address = (value: string): string => {
    const path = pathOf(value);
    return path && isTranslatedPath(path, locale, has) ? localizeAbsoluteUrl(value, locale, mode) : value;
  };
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== "object") return value;
    const node = value as Thing;
    const type = String(node["@type"] ?? "");
    const page = pathOf(node.url) ?? pathOf((node.mainEntityOfPage as Thing | undefined)?.["@id"]);
    return Object.fromEntries(
      Object.entries(node).map(([key, v]) => {
        if (key === "inLanguage") return [key, page && !isTranslatedPath(page, locale, has) ? v : locale];
        if (typeof v !== "string") return [key, visit(v)];
        const isAddress = ((key === "url" || key === "item") && !BRAND.has(type)) || (key === "@id" && PAGES.has(type));
        return [key, isAddress ? address(v) : v];
      }),
    );
  };
  return visit(data) as Thing;
}
