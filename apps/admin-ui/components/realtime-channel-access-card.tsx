'use client';

import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { ChannelAccess, ChannelAccessSettings, ChannelRule } from '@/lib/realtime-types';
import {
  ACTION_LABEL,
  ACTOR_LABEL,
  CHANNEL_ACTIONS,
  CHANNEL_ACTORS,
  channelAccessSavedMessage,
  channelPatternProblem,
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
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {CHANNEL_ACTIONS.map((action) => (
        <fieldset key={action} className="space-y-1">
          <legend className="text-sm font-medium">{ACTION_LABEL[action]}</legend>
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
                <label htmlFor={id}>{ACTOR_LABEL[actor]}</label>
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
  const [saved, setSaved] = useState<ChannelAccessSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<ChannelRule[]>([]);
  const [def, setDef] = useState<ChannelAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Confirmation of the last save, read out by the live region below. */
  const [status, setStatus] = useState<string | null>(null);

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
      setError(`Rule ${first + 1}: ${problems[first]}`);
      document.getElementById(`${uid}-pattern-${first}`)?.focus();
      return;
    }
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      const next = await api.projects.setRealtimeChannelAccess(projectId, { enabled, default: def, rules });
      apply(next);
      const message = channelAccessSavedMessage(next.enabled);
      setStatus(message);
      toast.success(message);
    } catch (err: any) {
      setError(err?.message || 'Could not save the channel access rules');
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
          Channel access
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Decide who may listen to a <code>broadcast:</code> channel, send broadcasts to it, and appear in its presence
        list. Rules are checked on the server when a stream opens, on every broadcast, and again on open streams every
        30 seconds. Table and collection rows stay governed by row level security.
      </p>
      <form className="space-y-4" aria-labelledby={titleId} onSubmit={save}>
        <div className="flex items-center gap-3 text-sm">
          <Switch id={`${uid}-enabled`} checked={enabled} disabled={busy} onCheckedChange={setEnabled} />
          <label htmlFor={`${uid}-enabled`}>
            {enabled ? 'Rules are enforced' : 'Off: any key may listen, send and join presence on any channel'}
          </label>
        </div>

        {enabled && (
          <>
            <div className="space-y-2">
              <h3 className="text-sm font-medium">Rules (the first matching pattern decides)</h3>
              <p className="text-xs text-muted-foreground">
                Patterns name the whole channel, like <code>broadcast:room-*</code> or <code>table:orders</code>; * matches
                any characters. They are not regular expressions. Up to {saved.limits.maxRules} rules.
              </p>
              {rules.length === 0 && <p className="text-sm text-muted-foreground">No rules: the default below applies.</p>}
              {rules.map((rule, i) => (
                <fieldset key={i} className="space-y-3 rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium">Rule {i + 1}</legend>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <label htmlFor={`${uid}-pattern-${i}`} className="text-sm">
                        Channel pattern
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
                      Remove
                    </Button>
                  </div>
                  {problems[i] && (
                    <p id={`${uid}-pattern-${i}-error`} className="text-xs text-destructive">
                      {problems[i]}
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
                Add rule
              </Button>
            </div>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">Channels no rule matches</legend>
              <p className="text-xs text-muted-foreground">
                {def
                  ? 'A custom default is stored.'
                  : 'The safe default: anyone may listen, only signed-in users and the service key may send or join presence.'}
              </p>
              <AccessGrid idPrefix={`${uid}-default`} access={effectiveDefault} disabled={busy} onChange={setDef} />
              {def && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDef(null)}>
                  Use the safe default
                </Button>
              )}
            </fieldset>
          </>
        )}

        <div aria-live="polite">
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : (
            status && <p className="text-sm text-success-text">{status}</p>
          )}
        </div>
        <Button type="submit" size="sm" disabled={busy}>
          Save channel access
        </Button>
      </form>
    </section>
  );
}
