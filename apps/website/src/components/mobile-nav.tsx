import Link from "next/link";

export interface MobileNavLink {
  href: string;
  label: string;
}

/**
 * Menu for narrow screens, where the header links are hidden. A native
 * <details> element keeps it keyboard and screen-reader friendly with no
 * client JavaScript.
 */
export function MobileNav({
  links,
  className = "sm:hidden",
}: {
  links: MobileNavLink[];
  className?: string;
}) {
  return (
    <details className={`group relative ${className}`}>
      <summary
        aria-label="Open navigation menu"
        className="flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-md border border-border text-foreground [&::-webkit-details-marker]:hidden"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </summary>
      <nav
        aria-label="Main"
        className="absolute right-0 top-11 z-50 flex w-56 flex-col rounded-md border border-border bg-card p-1 shadow-lg"
      >
        {links.map((link) => (
          <Link
            key={link.href + link.label}
            href={link.href}
            className="rounded px-3 py-2.5 text-sm text-foreground hover:bg-muted"
          >
            {link.label}
          </Link>
        ))}
      </nav>
    </details>
  );
}
