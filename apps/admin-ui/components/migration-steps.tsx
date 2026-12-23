import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface MigrationStepState {
  /** The connection was tested and the source answered. */
  connected: boolean;
  /** At least one table or collection is picked (or the source needs no pick). */
  picked: boolean;
  /** Nothing blocks Start. */
  ready: boolean;
}

const STEPS = ['sourceType', 'test', 'choose', 'review'] as const;

/**
 * The four steps of the source side, in order. Each one is done, current or still ahead; Start opens only at the
 * last one. Presentation only: what blocks Start is decided by the dialog.
 */
export function MigrationSteps({ state }: { state: MigrationStepState }) {
  const t = useTranslations('migration.steps');
  const done = [true, state.connected, state.connected && state.picked, state.ready];
  const current = done.findIndex((d) => !d);
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" aria-label={t('label')}>
      {STEPS.map((label, i) => {
        const isDone = done[i];
        const isCurrent = i === current;
        return (
          <li
            key={label}
            aria-current={isCurrent ? 'step' : undefined}
            className={cn('flex items-center gap-1.5', isDone ? 'text-success-text' : isCurrent ? 'font-medium text-foreground' : 'text-muted-foreground')}
          >
            <span
              className={cn(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs',
                isDone ? 'border-success-border bg-success-subtle' : isCurrent ? 'border-primary text-primary' : 'border-border-strong',
              )}
              aria-hidden
            >
              {isDone ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            {t(label)}
          </li>
        );
      })}
    </ol>
  );
}
