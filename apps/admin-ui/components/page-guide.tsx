'use client';

import { useId, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  BookOpen,
  Bot,
  Box,
  BrainCircuit,
  Building2,
  ChevronDown,
  CircleCheck,
  CreditCard,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gauge,
  GitBranch,
  Globe,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  Link2,
  MessageSquareText,
  Newspaper,
  Plug,
  Radio,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Table2,
  Terminal,
  UserCircle,
  Users,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { resolvePageGuide, type PageGuideIcon } from '@/lib/page-guides';

/** The sidebar's icons, so the guide shows the same symbol as the menu entry. */
const ICONS: Record<PageGuideIcon, LucideIcon> = {
  overview: LayoutDashboard,
  projects: Box,
  project: Database,
  tables: Table2,
  sql: Terminal,
  database: Wrench,
  advisors: Lightbulb,
  storage: FolderOpen,
  auth: Shield,
  api: Globe,
  realtime: Radio,
  connect: Link2,
  backup: Download,
  branches: GitBranch,
  integrations: Plug,
  flows: Workflow,
  functions: Zap,
  embeddings: BrainCircuit,
  settings: Settings,
  logs: ScrollText,
  team: Users,
  usage: Gauge,
  billing: CreditCard,
  account: UserCircle,
  tokens: KeyRound,
  mcp: Bot,
  feedback: MessageSquareText,
  changelog: Newspaper,
  blueprints: FileSpreadsheet,
  organization: Building2,
  admin: ShieldCheck,
  page: FileText,
};

/** localStorage key: whether the guide is expanded (the default) or folded to its title row. */
export const PAGE_GUIDE_OPEN_KEY = 'basefyio_ai_page_guide_open';

function readOpen(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(PAGE_GUIDE_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * The page guide at the top of the AI panel: what the current dashboard page is for, what is on
 * it, tips and a longer explanation. Native <details> elements, so it works with the keyboard and
 * screen readers without script; folding it gives the chat its space back and is remembered.
 */
export function PageGuide({ asTab = false }: { asTab?: boolean } = {}) {
  const pathname = usePathname() ?? '';
  const guide = useMemo(() => resolvePageGuide(pathname), [pathname]);
  const [open, setOpen] = useState(readOpen);
  const uid = useId();
  const Icon = ICONS[guide.icon] ?? FileText;

  const body = (
  <div className={asTab ? 'space-y-3 px-3 pb-3' : 'max-h-[40vh] space-y-3 overflow-y-auto px-3 pb-3'}>
    <p className="text-body-sm text-muted-foreground">{guide.summary}</p>

    <section aria-labelledby={`${uid}-items`} className="rounded-md border bg-background p-3">
      <h3 id={`${uid}-items`} className="mb-2 text-caption text-foreground">
        What&apos;s on this page?
      </h3>
      <ul className="space-y-1.5">
        {guide.items.map((item) => (
          <li key={item} className="flex gap-2 text-body-sm text-foreground">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success-text" aria-hidden />
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </section>

    <section aria-labelledby={`${uid}-tips`}>
      <h3 id={`${uid}-tips`} className="mb-1.5 flex items-center gap-1.5 text-caption text-foreground">
        <Lightbulb className="size-3.5 text-warning-text" aria-hidden />
        Tips
      </h3>
      <ul className="space-y-1 border-l-2 border-border pl-3">
        {guide.tips.map((tip) => (
          <li key={tip} className="text-body-sm text-muted-foreground">
            {tip}
          </li>
        ))}
      </ul>
    </section>

    {/* Keyed by page: a new page starts with its longer explanation folded. */}
    <details
      key={guide.id}
      className="page-guide-details group/more rounded-md border bg-background"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 text-caption text-foreground transition-colors duration-fast hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown
          className="size-3.5 shrink-0 -rotate-90 text-muted-foreground motion-safe:transition-transform motion-safe:duration-fast group-open/more:rotate-0"
          aria-hidden
        />
        <BookOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        Details
      </summary>
      <div className="space-y-2 px-3 pb-3 text-body-sm text-muted-foreground">
        {guide.details.map((p) => (
          <p key={p}>{p}</p>
        ))}
      </div>
    </details>
  </div>
  );

  if (asTab) {
    // The guide as its own tab of the AI panel: always open, scrolls on its own, takes the chat's place.
    return (
      <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel" aria-label={`Page guide: ${guide.title}`}>
        <div className="flex items-center gap-2.5 px-3 py-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border bg-background text-brand-text" aria-hidden>
            <Icon className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-caption font-normal text-muted-foreground">{guide.section}</span>
            <span className="block text-body-sm font-semibold text-foreground">{guide.title}</span>
          </span>
        </div>
        {body}
      </div>
    );
  }

  return (
    <details
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        try {
          window.localStorage.setItem(PAGE_GUIDE_OPEN_KEY, String(next));
        } catch {
          // Private mode or a full quota: the choice simply is not remembered.
        }
      }}
      className="page-guide group/guide shrink-0 border-b bg-card"
    >
      <summary
        className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5 transition-colors duration-fast hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
        aria-label={`Page guide: ${guide.title}`}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border bg-background text-brand-text" aria-hidden>
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-caption font-normal text-muted-foreground">{guide.section}</span>
          <span className="block truncate text-body-sm font-semibold text-foreground">{guide.title}</span>
        </span>
        <span className="shrink-0 rounded-xs border bg-background px-1.5 text-caption text-muted-foreground">Page</span>
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-fast group-open/guide:rotate-180"
          aria-hidden
        />
      </summary>

      {body}
    </details>
  );
}
