import { cn } from '@/lib/utils';
import { LOG_LEVEL_CLASS, type FunctionLogLine } from '@/lib/functions';

function timeOf(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString().slice(11, 23);
}

/** Log lines, one per row: time, level (written out, not colour alone), message. */
export function LogLines({
  lines,
  empty,
  label,
  className,
  innerRef,
}: {
  lines: FunctionLogLine[];
  empty: string;
  label: string;
  className?: string;
  innerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={innerRef}
      role="log"
      aria-live="off"
      aria-label={label}
      tabIndex={0}
      className={cn('h-80 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-mono-sm', className)}
    >
      {lines.length === 0 ? (
        <p className="p-2 text-muted-foreground">{empty}</p>
      ) : (
        lines.map((l, i) => (
          <div key={l.id ?? `${l.ts}-${i}`} className="flex gap-3 whitespace-pre-wrap break-words py-0.5">
            <time dateTime={l.ts} className="shrink-0 text-muted-foreground">{timeOf(l.ts)}</time>
            <span className={cn('w-12 shrink-0 font-semibold uppercase', LOG_LEVEL_CLASS[l.level] ?? 'text-foreground')}>{l.level}</span>
            <span className={cn('min-w-0', l.level === 'error' && 'text-danger-text')}>{l.message}</span>
          </div>
        ))
      )}
    </div>
  );
}
