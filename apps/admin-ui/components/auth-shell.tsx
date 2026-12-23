// components/auth-shell.tsx — the split screen of the sign-in, sign-up and password pages: the form
// column on the left, the brand panel (navy surface, product illustration, three facts) on the right.
// The panel is decorative context only; below lg it is hidden and the form takes the whole width.
import { BookOpen, Database, History, KeyRound } from 'lucide-react';
import { Logo } from '@/components/ui/logo';
import { BetaBadge } from '@/components/beta-badge';
import { LanguageSwitcher } from '@/components/language-switcher';
import { cn } from '@/lib/utils';

const DOCS_URL = process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.basefyio.com';

// Facts from the verified fact sheet (isolation.db.shared-default, isolation.auth.realm-per-project, backups.auto).
const FEATURES = [
  { icon: Database, text: 'Every project gets its own SQL database and its own login role.' },
  { icon: KeyRound, text: 'Every project gets its own auth realm, with its own anon and service keys.' },
  { icon: History, text: 'Every active project is backed up automatically each night and kept for 14 days.' },
] as const;

export function AuthShell({
  title,
  subtitle,
  wide = false,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** The sign-up form (plan picker) needs a wider column. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen bg-background">
      <div className="flex w-full flex-col px-6 py-6 sm:px-10 lg:w-[46%] lg:max-w-[640px] lg:shrink-0 lg:border-r lg:px-14">
        <div className="flex items-center gap-2 text-foreground">
          <Logo height={22} title="basefyio" className="text-logo" />
          <BetaBadge />
          <LanguageSwitcher className="ml-auto" />
        </div>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className={cn('w-full space-y-6', wide ? 'max-w-lg' : 'max-w-sm')}>
            <div className="space-y-1.5">
              <h1 className="text-display text-foreground">{title}</h1>
              {subtitle && <p className="text-body text-muted-foreground">{subtitle}</p>}
            </div>
            {children}
          </div>
        </div>
      </div>

      <aside
        aria-label="About basefyio"
        className="relative hidden min-w-0 flex-1 flex-col overflow-hidden bg-surface-navy px-12 py-8 text-surface-navy-foreground lg:flex xl:px-20"
      >
        <div className="flex justify-end">
          <a
            href={DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-control items-center gap-1.5 rounded-sm border border-surface-navy-border px-3 text-body-sm font-medium text-surface-navy-foreground transition-colors hover:bg-surface-navy-hover"
          >
            <BookOpen className="h-4 w-4" aria-hidden />
            Documentation
          </a>
        </div>

        <div className="flex flex-1 flex-col justify-center gap-10 py-8">
          <BrandIllustration className="h-auto w-full max-w-[560px]" />
          <div className="max-w-[560px] space-y-5">
            <p className="text-title-lg text-surface-navy-foreground">
              Database, auth, storage and realtime in{' '}
              <span className="text-gold">every project</span>.
            </p>
            <ul className="space-y-3.5">
              {FEATURES.map(({ icon: Icon, text }) => (
                <li key={text} className="flex items-start gap-3">
                  <span
                    className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-surface-navy-border bg-surface-navy-hover text-gold"
                    aria-hidden
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="pt-1.5 text-body text-surface-navy-muted">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </aside>
    </div>
  );
}

/** Row geometry of the table drawn in the illustration: five 32px rows under a 36px header. */
const ROWS = [0, 1, 2, 3, 4];
const COL1 = [48, 36, 56, 40, 44];
const COL2 = [60, 44, 66, 38, 52];
const COL3 = [32, 40, 28, 36, 30];

/**
 * Abstract product graphic in line art: a data table (database), a padlock (auth), a bucket with
 * files (storage) and signal waves (realtime), joined by dashed connectors. Colours come from the
 * brand tokens through currentColor, so it follows the theme without a single raw colour.
 */
export function BrandIllustration({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 520 400" className={className} role="img" aria-label="A data table, a padlock, a storage bucket and signal waves, joined together">
      <defs>
        <pattern id="bf-auth-dots" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1.1" fill="currentColor" />
        </pattern>
      </defs>
      <rect width="520" height="400" fill="url(#bf-auth-dots)" className="text-surface-navy-border" />

      {/* Connectors */}
      <g className="text-surface-navy-accent" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 5" fill="none" opacity="0.8">
        <path d="M304 104H336" />
        <path d="M304 212H320V262H336" />
        <path d="M120 244V300" />
      </g>
      <g className="text-surface-navy-accent" fill="currentColor">
        <circle cx="336" cy="104" r="3" />
        <circle cx="336" cy="262" r="3" />
      </g>

      {/* Database: the table card */}
      <rect x="24" y="48" width="280" height="196" rx="12" fill="currentColor" className="text-surface-navy-hover" />
      <rect x="24" y="48" width="280" height="196" rx="12" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-surface-navy-accent" />
      <path d="M24 60a12 12 0 0 1 12-12h256a12 12 0 0 1 12 12v24H24z" fill="currentColor" className="text-brand" />
      <g fill="currentColor" className="text-surface-navy-foreground">
        <rect x="40" y="62" width="40" height="8" rx="4" />
        <rect x="124" y="62" width="52" height="8" rx="4" />
        <rect x="212" y="62" width="44" height="8" rx="4" />
      </g>
      <rect x="25" y="148" width="278" height="32" fill="currentColor" className="text-brand" opacity="0.45" />
      <g stroke="currentColor" strokeWidth="1" className="text-surface-navy-border">
        {[116, 148, 180, 212].map((y) => <path key={y} d={`M24 ${y}H304`} />)}
        <path d="M108 84V244" />
        <path d="M196 84V244" />
      </g>
      {ROWS.map((r) => {
        const cy = 100 + r * 32;
        return (
          <g key={r}>
            <rect x="40" y={cy - 3} width={COL1[r]} height="6" rx="3" fill="currentColor" className="text-surface-navy-accent" />
            <rect x="124" y={cy - 3} width={COL2[r]} height="6" rx="3" fill="currentColor" className="text-surface-navy-foreground" opacity="0.7" />
            <rect
              x="212"
              y={cy - 5}
              width={COL3[r]}
              height="10"
              rx="5"
              fill="currentColor"
              className={r % 2 === 0 ? 'text-gold' : 'text-surface-navy-accent'}
              opacity={r % 2 === 0 ? 1 : 0.55}
            />
          </g>
        );
      })}

      {/* Auth: padlock tile */}
      <rect x="336" y="40" width="148" height="128" rx="12" fill="currentColor" className="text-surface-navy-hover" />
      <rect x="336" y="40" width="148" height="128" rx="12" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-surface-navy-accent" />
      <g className="text-gold" stroke="currentColor" strokeWidth="4" strokeLinecap="round" fill="none">
        <path d="M392 100V86a18 18 0 0 1 36 0v14" />
      </g>
      <rect x="380" y="98" width="60" height="46" rx="9" fill="currentColor" className="text-gold" opacity="0.18" />
      <rect x="380" y="98" width="60" height="46" rx="9" fill="none" stroke="currentColor" strokeWidth="3" className="text-gold" />
      <g fill="currentColor" className="text-gold">
        <circle cx="410" cy="116" r="5.5" />
        <rect x="408" y="118" width="4" height="13" rx="2" />
      </g>

      {/* Storage: bucket tile with files */}
      <rect x="336" y="188" width="148" height="160" rx="12" fill="currentColor" className="text-surface-navy-hover" />
      <rect x="336" y="188" width="148" height="160" rx="12" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-surface-navy-accent" />
      <rect x="384" y="206" width="20" height="24" rx="3" fill="currentColor" className="text-surface-navy" />
      <rect x="384" y="206" width="20" height="24" rx="3" fill="none" stroke="currentColor" strokeWidth="2" className="text-surface-navy-foreground" />
      <rect x="412" y="200" width="20" height="24" rx="3" fill="currentColor" className="text-surface-navy" />
      <rect x="412" y="200" width="20" height="24" rx="3" fill="none" stroke="currentColor" strokeWidth="2" className="text-gold" />
      <g className="text-surface-navy-accent" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none">
        <ellipse cx="410" cy="240" rx="42" ry="10" />
        <path d="M368 240l8 72a8 8 0 0 0 8 7h52a8 8 0 0 0 8-7l8-72" />
        <path d="M373 276q37 12 74 0" opacity="0.7" />
      </g>

      {/* Realtime: a node with signal waves */}
      <g className="text-gold" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M144 304a28 28 0 0 1 0 40" />
        <path d="M96 304a28 28 0 0 0 0 40" />
      </g>
      <g className="text-surface-navy-accent" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none">
        <path d="M158 292a46 46 0 0 1 0 64" opacity="0.85" />
        <path d="M82 292a46 46 0 0 0 0 64" opacity="0.85" />
        <path d="M172 280a64 64 0 0 1 0 88" opacity="0.5" />
        <path d="M68 280a64 64 0 0 0 0 88" opacity="0.5" />
      </g>
      <circle cx="120" cy="324" r="10" fill="currentColor" className="text-gold" />
      <circle cx="120" cy="324" r="4" fill="currentColor" className="text-surface-navy" />
    </svg>
  );
}
