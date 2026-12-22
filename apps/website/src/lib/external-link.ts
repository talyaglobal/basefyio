/**
 * Links that leave basefyio open in a new tab, so a visitor reading the marketing site or the docs
 * keeps their place. Our own hosts (the apex and its subdomains: docs, status, the dashboard) and
 * mailto:/tel:/#/path links open in place.
 */
export function isExternalHref(href: string): boolean {
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    const host = new URL(href).hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return false;
    return !(host === "basefyio.com" || host.endsWith(".basefyio.com"));
  } catch {
    return false;
  }
}

/** target and rel for an external link, nothing for any other. Spread it on an anchor. */
export function externalLinkProps(href: string): { target?: "_blank"; rel?: string } {
  return isExternalHref(href) ? { target: "_blank", rel: "noopener noreferrer" } : {};
}
