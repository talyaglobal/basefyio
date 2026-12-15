'use client';
// The /_md preview: every Material 3 component of the dashboard in every state, a forced-light and a
// forced-dark panel side by side. Hover, focus and pressed are pinned with data-md-force (the same
// state layer CSS a real pointer or keyboard triggers); the live controls at the top of each
// section can be used for real. Nothing here calls the API.
import * as React from 'react';
import { toast } from 'sonner';
import { BookOpen, Calendar, ChevronDown, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, CountBadge } from '@/components/ui/badge';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Chip, InputChip } from '@/components/ui/chip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  menuContentClass, menuItemClass,
} from '@/components/ui/dropdown-menu';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
  dialogDescriptionClass, dialogSurfaceClass, dialogTitleClass,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** Owner rule: versions are shown as XX.XX.XX. */
const padded = (v: string) => `v${v.split('.').map((p) => p.padStart(2, '0')).join('.')}`;
const VERSION = padded(process.env.NEXT_PUBLIC_RELEASE_VERSION || '0.0.0');

type Force = 'hover' | 'focus' | 'pressed' | undefined;
const STATES: { label: string; force?: Force; disabled?: boolean }[] = [
  { label: 'Enabled' },
  { label: 'Hover', force: 'hover' },
  { label: 'Focus', force: 'focus' },
  { label: 'Pressed', force: 'pressed' },
  { label: 'Disabled', disabled: true },
];
/** Pinned keyboard focus: the state layer plus the 2px ring of the real :focus-visible. */
const FOCUS_RING = 'ring-2 ring-ring ring-offset-2 ring-offset-background';

const BUTTONS = [
  { variant: 'filled', label: 'Filled' },
  { variant: 'tonal', label: 'Tonal' },
  { variant: 'outlined', label: 'Outlined' },
  { variant: 'text', label: 'Text' },
  { variant: 'danger', label: 'Danger' },
  { variant: 'ghost', label: 'Ghost' },
  { variant: 'destructive-outline', label: 'Danger outlined' },
] as const;

const ROLES: { name: string; bg: string; fg: string }[] = [
  { name: 'primary', bg: 'bg-md-primary', fg: 'text-md-on-primary' },
  { name: 'primary-container', bg: 'bg-md-primary-container', fg: 'text-md-on-primary-container' },
  { name: 'secondary-container', bg: 'bg-md-secondary-container', fg: 'text-md-on-secondary-container' },
  { name: 'surface', bg: 'bg-md-surface', fg: 'text-md-on-surface' },
  { name: 'container-low', bg: 'bg-md-surface-container-low', fg: 'text-md-on-surface' },
  { name: 'container', bg: 'bg-md-surface-container', fg: 'text-md-on-surface' },
  { name: 'container-high', bg: 'bg-md-surface-container-high', fg: 'text-md-on-surface' },
  { name: 'container-highest', bg: 'bg-md-surface-container-highest', fg: 'text-md-on-surface' },
  { name: 'inverse-surface', bg: 'bg-md-inverse-surface', fg: 'text-md-inverse-on-surface' },
  { name: 'error', bg: 'bg-md-error', fg: 'text-md-on-error' },
  { name: 'error-container', bg: 'bg-md-error-container', fg: 'text-md-on-error-container' },
];

const TYPE: { cls: string; name: string }[] = [
  { cls: 'text-md-headline-small', name: 'Headline small 24/32' },
  { cls: 'text-md-title-large', name: 'Title large 22/28' },
  { cls: 'text-md-title-medium', name: 'Title medium 16/24' },
  { cls: 'text-md-title-small', name: 'Title small 14/20' },
  { cls: 'text-md-body-large', name: 'Body large 16/24' },
  { cls: 'text-md-body-medium', name: 'Body medium 14/20' },
  { cls: 'text-md-body-small', name: 'Body small 12/16' },
  { cls: 'text-md-label-large', name: 'Label large 14/20' },
  { cls: 'text-md-label-medium', name: 'Label medium 12/16' },
  { cls: 'text-md-label-small', name: 'Label small 12/16, sentence case' },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-md-title-small text-md-on-surface-variant">{title}</h3>
      {children}
    </section>
  );
}

function StateLabel({ children }: { children: React.ReactNode }) {
  return <span className="text-md-label-small text-md-on-surface-variant">{children}</span>;
}

function ButtonMatrix() {
  return (
    <div className="flex flex-col gap-3">
      {BUTTONS.map((b) => (
        <div key={b.variant} className="flex flex-col gap-1.5">
          <StateLabel>{b.label}</StateLabel>
          <div className="flex flex-wrap items-center gap-2">
            {STATES.map((s) => (
              <Button
                key={s.label}
                variant={b.variant}
                disabled={s.disabled}
                data-md-force={s.force}
                className={s.force === 'focus' ? FOCUS_RING : undefined}
              >
                {s.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <StateLabel>Sizes, icon and loading</StateLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs">Extra small</Button>
          <Button size="sm" variant="tonal">Small</Button>
          <Button variant="outlined"><Plus aria-hidden />New table</Button>
          <Button size="lg">Large</Button>
          <Button size="icon" variant="ghost" aria-label="Settings"><Settings aria-hidden /></Button>
          <Button size="icon-sm" variant="outlined" aria-label="Edit"><Pencil aria-hidden /></Button>
          <Button loading>Saving</Button>
          <Button variant="link">Link</Button>
        </div>
      </div>
    </div>
  );
}

function Chips() {
  const [selected, setSelected] = React.useState<string[]>(['Active']);
  const [values, setValues] = React.useState(['orders', 'customers']);
  const toggle = (v: string) => setSelected((s) => (s.includes(v) ? s.filter((x) => x !== v) : [...s, v]));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <StateLabel>Live: filter chips toggle, input chips remove</StateLabel>
        <div className="flex flex-wrap items-center gap-2">
          {['Active', 'Paused', 'Error'].map((v) => (
            <Chip key={v} variant="filter" selected={selected.includes(v)} onClick={() => toggle(v)}>{v}</Chip>
          ))}
          {values.map((v) => (
            <InputChip key={v} label={v} onRemove={() => setValues((x) => x.filter((y) => y !== v))} />
          ))}
        </div>
      </div>
      {(['assist', 'filter', 'suggestion'] as const).map((variant) => (
        <div key={variant} className="flex flex-col gap-1.5">
          <StateLabel>{variant === 'assist' ? 'Assist' : variant === 'filter' ? 'Filter (off, then on)' : 'Suggestion'}</StateLabel>
          <div className="flex flex-wrap items-center gap-2">
            {STATES.map((s) => (
              <Chip
                key={s.label}
                variant={variant}
                icon={variant === 'assist' ? BookOpen : undefined}
                disabled={s.disabled}
                data-md-force={s.force}
                className={s.force === 'focus' ? FOCUS_RING : undefined}
              >
                {s.label}
              </Chip>
            ))}
            {variant === 'filter' && <Chip variant="filter" selected>Selected</Chip>}
            {variant === 'filter' && <Chip variant="filter" selected data-md-force="hover">Selected hover</Chip>}
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <StateLabel>Input</StateLabel>
        <div className="flex flex-wrap items-center gap-2">
          <InputChip label="public.orders" icon={Calendar} onRemove={() => undefined} />
          <InputChip label="Disabled value" onRemove={() => undefined} disabled />
        </div>
      </div>
    </div>
  );
}

function Badges() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="success">Healthy</Badge>
        <Badge variant="warning">Degraded</Badge>
        <Badge variant="danger">Error</Badge>
        <Badge variant="info">Provisioning</Badge>
        <Badge variant="neutral">Paused</Badge>
        <Badge variant="brand" dot>Pro plan</Badge>
        <Badge variant="neutral" href="#badges">Linked badge</Badge>
        <Badge variant="neutral" href="#badges" data-md-force="hover">Linked, hover</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <span className="inline-flex items-center gap-2 text-body-sm">Dot <CountBadge label="New activity" /></span>
        <span className="inline-flex items-center gap-2 text-body-sm">Count <CountBadge count={3} label="3 unread" /></span>
        <span className="inline-flex items-center gap-2 text-body-sm">Overflow <CountBadge count={120} label="120 unread" /></span>
      </div>
    </div>
  );
}

function Cards() {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Card>
        <CardHeader title="Outlined" description="Default card: a border and a flat ground." />
        <CardContent className="text-body-sm text-muted-foreground">Content on the card ground.</CardContent>
      </Card>
      <Card variant="filled">
        <CardContent className="flex flex-col gap-1">
          <span className="text-md-title-small">Filled</span>
          <span className="text-body-sm text-md-on-surface-variant">Highest surface container.</span>
        </CardContent>
      </Card>
      <Card variant="tonal">
        <CardContent className="flex flex-col gap-1">
          <span className="text-md-title-small">Tonal</span>
          <span className="text-body-sm text-md-on-surface-variant">Low surface container.</span>
        </CardContent>
      </Card>
      <Card interactive data-md-force="hover">
        <CardContent className="flex flex-col gap-1">
          <span className="text-md-title-small">Interactive, hover</span>
          <span className="text-body-sm text-muted-foreground">State layer, no lift.</span>
        </CardContent>
        <CardFooter><Button size="sm" variant="text">Open</Button></CardFooter>
      </Card>
    </div>
  );
}

function TabsDemo() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <StateLabel>Primary (live: the indicator slides)</StateLabel>
        <Tabs defaultValue="overview">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="tables">Tables</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
            <TabsTrigger value="settings" disabled>Disabled</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="pt-3 text-body-sm text-muted-foreground">Overview panel.</TabsContent>
          <TabsContent value="tables" className="pt-3 text-body-sm text-muted-foreground">Tables panel.</TabsContent>
          <TabsContent value="logs" className="pt-3 text-body-sm text-muted-foreground">Logs panel.</TabsContent>
        </Tabs>
      </div>
      <div className="flex flex-col gap-1.5">
        <StateLabel>Secondary (second tab pinned to hover)</StateLabel>
        <Tabs defaultValue="a" variant="secondary">
          <TabsList>
            <TabsTrigger value="a">Columns</TabsTrigger>
            <TabsTrigger value="b" data-md-force="hover">Indexes</TabsTrigger>
            <TabsTrigger value="c">Policies</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="flex flex-col gap-1.5">
        <StateLabel>Pill (toolbar view switch)</StateLabel>
        <Tabs defaultValue="grid" variant="pill">
          <TabsList>
            <TabsTrigger value="grid">Grid</TabsTrigger>
            <TabsTrigger value="list">List</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
    </div>
  );
}

function MenuDemo() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-4">
        <div className={cn(menuContentClass, 'relative z-0 w-56')} aria-hidden>
          <div className={menuItemClass}><Pencil className="mr-2 size-4" />Rename</div>
          <div className={menuItemClass} data-highlighted="">Duplicate (highlighted)</div>
          <div className={menuItemClass} data-md-force="pressed">Export (pressed)</div>
          <div className={menuItemClass} data-disabled="">Archive (disabled)</div>
          <div className="-mx-1 my-1 h-px bg-md-outline-variant" />
          <div className={cn(menuItemClass, 'text-danger-text')}><Trash2 className="mr-2 size-4" />Delete</div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outlined">Open menu <ChevronDown aria-hidden /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem>Rename</DropdownMenuItem>
            <DropdownMenuItem>Duplicate</DropdownMenuItem>
            <DropdownMenuItem disabled>Archive</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-danger-text">Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function DialogDemo() {
  return (
    <div className="flex flex-col gap-3">
      <div className={cn(dialogSurfaceClass, 'grid max-w-md rounded-lg')} aria-hidden>
        <div className="flex flex-col gap-1.5">
          <div className={dialogTitleClass}>Pause this project?</div>
          <div className={dialogDescriptionClass}>Requests fail until you resume it. Your data stays where it is.</div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="text">Cancel</Button>
          <Button>Pause project</Button>
        </div>
      </div>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="tonal" className="self-start">Open dialog</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pause this project?</DialogTitle>
            <DialogDescription>Requests fail until you resume it. Your data stays where it is.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="text">Cancel</Button>
            <Button>Pause project</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SnackbarDemo() {
  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex max-w-sm items-center justify-between gap-3 rounded-sm bg-md-inverse-surface py-2 pl-4 pr-2 text-body-sm text-md-inverse-on-surface shadow-float"
        aria-hidden
      >
        <span className="min-w-0">Project paused.</span>
        <span className="inline-flex h-control items-center rounded-sm px-2.5 font-medium text-md-inverse-primary">Undo</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outlined"
          onClick={() => toast('Project paused.', { action: { label: 'Undo', onClick: () => undefined } })}
        >
          Show snackbar
        </Button>
        <Button variant="text" onClick={() => toast.success(`Updated to ${VERSION}.`)}>Success</Button>
        <Button variant="text" onClick={() => toast.error('Could not save the policy.')}>Error</Button>
      </div>
    </div>
  );
}

function Roles() {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {ROLES.map((r) => (
        <div key={r.name} className={cn('flex min-h-14 flex-col justify-end rounded-sm border px-2.5 py-2', r.bg, r.fg)}>
          <span className="text-md-label-medium">{r.name}</span>
        </div>
      ))}
      <div className="flex min-h-14 flex-col justify-end rounded-sm border-2 border-md-outline px-2.5 py-2 text-md-on-surface">
        <span className="text-md-label-medium">outline</span>
      </div>
    </div>
  );
}

function TypeRoles() {
  return (
    <div className="flex flex-col gap-1.5">
      {TYPE.map((t) => (
        <span key={t.cls} className={cn(t.cls, 'text-md-on-surface')}>{t.name}</span>
      ))}
    </div>
  );
}

function Panel({ theme }: { theme: 'light' | 'dark' }) {
  return (
    <div
      className={cn('bf-scope flex min-w-0 flex-col gap-8 rounded-lg border p-4 sm:p-6', theme === 'dark' && 'dark')}
      data-theme={theme}
    >
      <h2 className="text-md-title-large">{theme === 'light' ? 'Light' : 'Dark'}</h2>
      <Section title="Colour roles"><Roles /></Section>
      <Section title="Buttons"><ButtonMatrix /></Section>
      <Section title="Chips"><Chips /></Section>
      <Section title="Badges"><Badges /></Section>
      <Section title="Cards"><Cards /></Section>
      <Section title="Tabs"><TabsDemo /></Section>
      <Section title="Menu"><MenuDemo /></Section>
      <Section title="Dialog"><DialogDemo /></Section>
      <Section title="Snackbar"><SnackbarDemo /></Section>
      <Section title="Type roles"><TypeRoles /></Section>
    </div>
  );
}

export function MdPreview() {
  return (
    <main id="main-content" className="mx-auto flex max-w-[1440px] flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-md-headline-small">Material components</h1>
        <p className="text-body-sm text-muted-foreground">
          Component preview. Not available in production. Dashboard {VERSION}.
        </p>
      </header>
      <div className="grid gap-6 xl:grid-cols-2">
        <Panel theme="light" />
        <Panel theme="dark" />
      </div>
    </main>
  );
}
