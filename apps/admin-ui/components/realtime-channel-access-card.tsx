'use client';

import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import type { ChannelAccess, ChannelAccessSettings, ChannelRule } from '@/lib/realtime-types';
import {
  CHANNEL_ACTIONS,
  CHANNEL_ACTORS,
  channelPatternProblem,
  type PatternProblem,
  newChannelRule,
  toggleActor,
} from '@/lib/realtime-channel-access';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

/** One action's checkboxes (who may do it) as a labelled group. */
function AccessGrid({
  idPrefix,
  access,
  disabled,
  onChange,
}: {
  idPrefix: string;
  access: ChannelAccess;
  disabled: boolean;
  onChange: (next: ChannelAccess) => void;
}) {
  const t = useTranslations('realtime.access');
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {CHANNEL_ACTIONS.map((action) => (
        <fieldset key={action} className="space-y-1">
          <legend className="text-sm font-medium">{t(`action.${action}`)}</legend>
          {CHANNEL_ACTORS.map((actor) => {
            const id = `${idPrefix}-${action}-${actor}`;
            return (
              <div key={actor} className="flex items-center gap-2 text-sm">
                <input
                  id={id}
                  name={id}
                  type="checkbox"
                  checked={access[action].includes(actor)}
                  disabled={disabled}
                  onChange={(e) => onChange(toggleActor(access, action, actor, e.target.checked))}
                />
                <label htmlFor={id}>{t(`actor.${actor}`)}</label>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

/**
 * Who may listen to a broadcast channel, send on it and be a presence member (#437). Off keeps the
 * project's realtime as it always was; the server enforces every rule, the page only edits them.
 */
export function RealtimeChannelAccessCard({ projectId }: { projectId: string }) {
  const uid = useId();
  const t = useTranslations('realtime.access');
  const tErrors = useTranslations('errors');
  const [saved, setSaved] = useState<ChannelAccessSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<ChannelRule[]>([]);
  const [def, setDef] = useState<ChannelAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ rule: number; problem: PatternProblem } | { failure: unknown } | null>(null);
  /** Whether the last save left the rules on, confirmed by the live region below. */
  const [status, setStatus] = useState<boolean | null>(null);

  const apply = (s: ChannelAccessSettings) => {
    setSaved(s);
    setEnabled(s.enabled);
    setRules(s.rules);
    setDef(s.default);
  };

  const load = useCallback(async () => {
    try {
      apply(await api.projects.realtimeChannelAccess(projectId));
    } catch {
      setSaved(null);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!saved) return null;

  const problems = rules.map((r) => channelPatternProblem(r.pattern, saved.limits.maxPatternLength, saved.limits.maxWildcards));
  const effectiveDefault = def ?? saved.effectiveDefault;

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const first = problems.findIndex(Boolean);
    if (first >= 0) {
      setError({ rule: first + 1, problem: problems[first]! });
      document.getElementById(`${uid}-pattern-${first}`)?.focus();
      return;
    }
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      const next = await api.projects.setRealtimeChannelAccess(projectId, { enabled, default: def, rules });
      apply(next);
      setStatus(next.enabled);
      toast.success(next.enabled ? t('savedOn') : t('savedOff'));
    } catch (err: any) {
      setError({ failure: err });
    } finally {
      setBusy(false);
    }
  };

  const titleId = `${uid}-title`;
  return (
    <section className="space-y-4 rounded-md border bg-card p-6" aria-labelledby={titleId}>
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-primary" />
        <h2 id={titleId} className="text-lg font-semibold">
          {t('title')}
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">
        {t.rich('intro', { code: (chunks) => <code>{chunks}</code> })}
      </p>
      <form className="space-y-4" aria-labelledby={titleId} onSubmit={save}>
        <div className="flex items-center gap-3 text-sm">
          <Switch id={`${uid}-enabled`} checked={enabled} disabled={busy} onCheckedChange={setEnabled} />
          <label htmlFor={`${uid}-enabled`}>
            {enabled ? t('enforced') : t('off')}
          </label>
        </div>

        {enabled && (
          <>
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t('rulesTitle')}</h3>
              <p className="text-xs text-muted-foreground">
                {t.rich('rulesHelp', { max: String(saved.limits.maxRules), code: (chunks) => <code>{chunks}</code> })}
              </p>
              {rules.length === 0 && <p className="text-sm text-muted-foreground">{t('noRules')}</p>}
              {rules.map((rule, i) => (
                <fieldset key={i} className="space-y-3 rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium">{t('rule', { number: String(i + 1) })}</legend>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <label htmlFor={`${uid}-pattern-${i}`} className="text-sm">
                        {t('pattern')}
                      </label>
                      <Input
                        id={`${uid}-pattern-${i}`}
                        name={`pattern-${i}`}
                        value={rule.pattern}
                        disabled={busy}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-invalid={problems[i] ? true : undefined}
                        aria-describedby={problems[i] ? `${uid}-pattern-${i}-error` : undefined}
                        onChange={(e) => setRules(rules.map((r, j) => (j === i ? { ...r, pattern: e.target.value.trim() } : r)))}
                      />
                    </div>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                      {t('remove')}
                    </Button>
                  </div>
                  {problems[i] && (
                    <p id={`${uid}-pattern-${i}-error`} className="text-xs text-destructive">
                      {t(`problem.${problems[i]!.key}`, problems[i]!.values)}
                    </p>
                  )}
                  <AccessGrid
                    idPrefix={`${uid}-rule-${i}`}
                    access={rule}
                    disabled={busy}
                    onChange={(next) => setRules(rules.map((r, j) => (j === i ? { ...r, ...next } : r)))}
                  />
                </fieldset>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || rules.length >= saved.limits.maxRules}
                onClick={() => setRules([...rules, newChannelRule()])}
              >
                {t('add')}
              </Button>
            </div>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">{t('unmatched')}</legend>
              <p className="text-xs text-muted-foreground">
                {def
                  ? t('customDefault')
                  : t('safeDefault')}
              </p>
              <AccessGrid idPrefix={`${uid}-default`} access={effectiveDefault} disabled={busy} onChange={setDef} />
              {def && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDef(null)}>
                  {t('useSafeDefault')}
                </Button>
              )}
            </fieldset>
          </>
        )}

        <div aria-live="polite">
          {error ? (
            <p className="text-sm text-destructive">
              {'problem' in error
                ? t('ruleProblem', { number: String(error.rule), problem: t(`problem.${error.problem.key}`, error.problem.values) })
                : errorText(error.failure, tErrors, { fallback: t('saveFailed') })}
            </p>
          ) : (
            status !== null && <p className="text-sm text-success-text">{status ? t('savedOn') : t('savedOff')}</p>
          )}
        </div>
        <Button type="submit" size="sm" disabled={busy}>
          {t('save')}
        </Button>
      </form>
    </section>
  );
}
