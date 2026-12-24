'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Translator } from '@/lib/i18n/translator';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  ArrowLeft,
  ArrowRight,
  Sparkles,
  CheckCircle2,
  Table2,
  FileJson,
  Lightbulb,
  RotateCcw,
} from 'lucide-react';

/**
 * AI Database Advisor — a pre-creation guided wizard that asks the user about
 * their business need in plain language (never "SQL vs NoSQL") and recommends
 * the data model. basefyio provisions two models — Relational and Document —
 * so analytics / files / graph leanings are honestly mapped onto the closest
 * provisionable option with tailored guidance.
 *
 * The engine is deterministic (instant, offline, free); the "AI" is the UX.
 */

export type AdvisorModel = 'RELATIONAL' | 'NOSQL';

interface AdvisorRecommendation {
  model: AdvisorModel;
  /** Business-language headline, no DB jargon. */
  title: string;
  reasoning: string[];
  templateName: string;
  /** The starter's key (CRM, Inventory, …): the server can create its tables. */
  templateKey: string;
  /** Tables (relational) or collections (document). */
  entities: string[];
  alternative: string;
  scalability: string;
  /** Extra note, e.g. file-heavy → Storage. */
  note?: string;
}

type Lean = 'relational' | 'document';

export interface Option {
  /** Its text is `databaseAdvisor.questions.<question>.options.<id>`. */
  id: string;
  /** Weight toward each provisionable model. */
  lean: Partial<Record<Lean, number>>;
  /** Soft signals used only for tailored reasoning / notes. */
  signal?: 'analytics' | 'files' | 'graph' | 'transactions' | 'search';
  /** For Q1 only — which starter template this maps to. */
  template?: string;
}

export interface Question {
  id: 'building' | 'users' | 'structure' | 'priority' | 'scale';
  options: Option[];
}

export const QUESTIONS: Question[] = [
  {
    id: 'building',
    options: [
      { id: 'crm', lean: { relational: 2 }, template: 'CRM' },
      { id: 'inventory', lean: { relational: 2 }, template: 'Inventory' },
      { id: 'erp', lean: { relational: 2 }, template: 'ERP' },
      { id: 'marketplace', lean: { relational: 2 }, template: 'Marketplace' },
      { id: 'saas', lean: { relational: 1, document: 1 }, template: 'SaaS' },
      { id: 'cms', lean: { document: 2 }, template: 'CMS' },
      { id: 'ai', lean: { document: 2 }, signal: 'search', template: 'AI' },
      { id: 'analytics', lean: { relational: 1 }, signal: 'analytics', template: 'Analytics' },
      { id: 'files', lean: { relational: 1 }, signal: 'files', template: 'Files' },
      { id: 'other', lean: {}, template: 'General' },
    ],
  },
  {
    id: 'users',
    options: [
      { id: 'me', lean: { document: 1 } },
      { id: 'smallTeam', lean: { relational: 1, document: 1 } },
      { id: 'department', lean: { relational: 1 } },
      { id: 'company', lean: { relational: 2 } },
      { id: 'customers', lean: { relational: 1 } },
    ],
  },
  {
    id: 'structure',
    options: [
      { id: 'tables', lean: { relational: 3 } },
      { id: 'flexible', lean: { document: 3 } },
      { id: 'connected', lean: { relational: 2 }, signal: 'graph' },
      { id: 'files', lean: { relational: 1 }, signal: 'files' },
      { id: 'timeSeries', lean: { relational: 1 }, signal: 'analytics' },
      { id: 'mix', lean: { relational: 1, document: 1 } },
    ],
  },
  {
    id: 'priority',
    options: [
      { id: 'reliable', lean: { relational: 3 }, signal: 'transactions' },
      { id: 'iteration', lean: { document: 3 } },
      { id: 'reporting', lean: { relational: 2 }, signal: 'analytics' },
      { id: 'search', lean: { document: 1 }, signal: 'search' },
      { id: 'files', lean: { relational: 1 }, signal: 'files' },
      { id: 'collaboration', lean: { relational: 1, document: 1 } },
    ],
  },
  {
    id: 'scale',
    options: [
      { id: 'under10k', lean: {} },
      { id: 'upTo1m', lean: {} },
      { id: 'upTo100m', lean: { relational: 1 } },
      { id: 'over100m', lean: { relational: 1 }, signal: 'analytics' },
    ],
  },
];

const TEMPLATES: Record<string, { relational: string[]; document: string[] }> = {
  CRM: {
    relational: ['Customers', 'Companies', 'Deals', 'Activities', 'Tasks'],
    document: ['customers', 'companies', 'deals', 'activities'],
  },
  Inventory: {
    relational: ['Products', 'Categories', 'Warehouses', 'StockMovements', 'Suppliers'],
    document: ['products', 'categories', 'stock_movements'],
  },
  ERP: {
    relational: ['Accounts', 'Invoices', 'Orders', 'Products', 'Employees'],
    document: ['accounts', 'invoices', 'orders'],
  },
  Marketplace: {
    relational: ['Users', 'Listings', 'Orders', 'Payments', 'Reviews'],
    document: ['users', 'listings', 'orders', 'reviews'],
  },
  SaaS: {
    relational: ['Accounts', 'Users', 'Subscriptions', 'Plans', 'UsageEvents'],
    document: ['accounts', 'users', 'settings', 'usage_events'],
  },
  CMS: {
    relational: ['Pages', 'Posts', 'Media', 'Categories', 'Authors'],
    document: ['pages', 'posts', 'media', 'categories'],
  },
  AI: {
    relational: ['Documents', 'Chunks', 'Conversations', 'Messages'],
    document: ['documents', 'conversations', 'messages', 'knowledge'],
  },
  Analytics: {
    relational: ['Events', 'Sources', 'Sessions', 'Metrics'],
    document: ['events', 'sources', 'metrics'],
  },
  Files: {
    relational: ['Files', 'Folders', 'Tags', 'Shares'],
    document: ['files', 'folders', 'shares'],
  },
  General: {
    relational: ['Items', 'Categories', 'Users'],
    document: ['items', 'categories'],
  },
};

type AdvisorText = Translator<'databaseAdvisor'>;

/** The text of one answer. The pair of question and option is only known at run time. */
function optionText(t: AdvisorText, question: Question['id'], option: Option): string {
  return t(`questions.${question}.options.${option.id}` as 'questions.users.options.me');
}

/** Texts of the answers that actually leaned toward the document model, in question order. */
function documentLeaning(answers: Record<string, Option>, t: AdvisorText): string[] {
  return QUESTIONS.flatMap((q) => {
    const o = answers[q.id];
    return o && (o.lean.document ?? 0) > 0 ? [optionText(t, q.id, o)] : [];
  });
}

export function buildRecommendation(answers: Record<string, Option>, t: AdvisorText): AdvisorRecommendation {
  let relational = 0;
  let document = 0;
  const signals = new Set<string>();
  for (const opt of Object.values(answers)) {
    relational += opt.lean.relational ?? 0;
    document += opt.lean.document ?? 0;
    if (opt.signal) signals.add(opt.signal);
  }

  const model: AdvisorModel = document > relational ? 'NOSQL' : 'RELATIONAL';
  const templateKey = answers.building?.template ?? 'General';
  const tpl = TEMPLATES[templateKey] ?? TEMPLATES.General;
  const entities = model === 'NOSQL' ? tpl.document : tpl.relational;

  const reasoning: string[] = [];
  const picked = (id: Question['id']) => (answers[id] ? optionText(t, id, answers[id]) : '');
  if (model === 'RELATIONAL') {
    reasoning.push(
      answers.structure?.lean.relational
        ? t('recommendation.describedTables', { answer: picked('structure') })
        : t('recommendation.stableShape'),
    );
    if (signals.has('transactions'))
      reasoning.push(t('recommendation.transactions'));
    if (signals.has('graph'))
      reasoning.push(t('recommendation.connected'));
    if (answers.priority?.signal === 'analytics' || answers.structure?.signal === 'analytics')
      reasoning.push(t('recommendation.reporting'));
  } else {
    const [first = '', second = '', third = '', fourth = ''] = documentLeaning(answers, t);
    const count = [first, second, third, fourth].filter(Boolean).length;
    reasoning.push(
      answers.structure?.lean.document
        ? t('recommendation.describedChanging', { answer: picked('structure') })
        : t('recommendation.variableShape', { count: String(count), first, second, third, fourth }),
    );
    reasoning.push(t('recommendation.flexible'));
  }
  if (signals.has('search'))
    reasoning.push(t('recommendation.search'));

  const scale = answers.scale?.id;
  const scalability =
    scale === 'over100m'
      ? t('recommendation.scaleLarge')
      : scale === 'upTo100m'
        ? t('recommendation.scaleMedium')
        : t('recommendation.scaleSmall');

  const note = signals.has('files') ? t('recommendation.filesNote') : undefined;

  return {
    model,
    title: t(model === 'RELATIONAL' ? 'recommendation.relationalTitle' : 'recommendation.documentTitle'),
    reasoning,
    templateName: t(`templates.${(TEMPLATES[templateKey] ? templateKey : 'General') as 'General'}`),
    templateKey: TEMPLATES[templateKey] ? templateKey : 'General',
    entities,
    alternative: t(model === 'RELATIONAL' ? 'recommendation.documentAlternative' : 'recommendation.relationalAlternative'),
    scalability,
    note,
  };
}

export function DatabaseAdvisor({
  onPick,
  onBack,
}: {
  onPick: (model: AdvisorModel, meta: { templateName: string; templateKey: string; entities: string[] }) => void;
  onBack: () => void;
}) {
  const t = useTranslations('databaseAdvisor');
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Option>>({});
  const [done, setDone] = useState(false);

  const total = QUESTIONS.length;
  const recommendation = useMemo(
    () => (done ? buildRecommendation(answers, t) : null),
    [done, answers, t],
  );

  function choose(q: Question, opt: Option) {
    const next = { ...answers, [q.id]: opt };
    setAnswers(next);
    if (step < total - 1) {
      setStep(step + 1);
    } else {
      setDone(true);
    }
  }

  function restart() {
    setStep(0);
    setAnswers({});
    setDone(false);
  }

  const label = (words: React.ReactNode) => <span className="font-medium text-foreground">{words}</span>;

  if (done && recommendation) {
    const isRel = recommendation.model === 'RELATIONAL';
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
              isRel
                ? 'bg-info-subtle text-info-text'
                : 'bg-info-subtle text-info-text'
            }`}
          >
            {isRel ? <Table2 className="h-5 w-5" /> : <FileJson className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
              <Sparkles className="h-3.5 w-3.5" />
              {t('view.recommends')}
            </div>
            <h3 className="text-base font-semibold">{recommendation.title}</h3>
          </div>
        </div>

        <ul className="space-y-1.5">
          {recommendation.reasoning.map((line, i) => (
            <li key={i} className="flex gap-2 text-xs text-muted-foreground">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-text" />
              <span>{line}</span>
            </li>
          ))}
        </ul>

        <div className="rounded-lg border bg-muted/40 p-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold">{t('view.suggestedTemplate')}</span>
            <Badge variant="secondary" className="text-xs">
              {recommendation.templateName}
            </Badge>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t(isRel ? 'view.starterTables' : 'view.starterCollections')}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {recommendation.entities.map((e) => (
              <span
                key={e}
                className="rounded bg-background px-1.5 py-0.5 font-mono text-xs text-foreground/80 ring-1 ring-border"
              >
                {e}
              </span>
            ))}
          </div>
        </div>

        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            {t.rich('view.scale', { label, text: recommendation.scalability })}
          </p>
          <p>
            {t.rich('view.alternative', { label, text: recommendation.alternative })}
          </p>
          {recommendation.note && (
            <div className="flex items-start gap-1.5 rounded-md bg-warning-subtle px-2 py-1.5 text-warning-text">
              <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-text" />
              <span>{recommendation.note}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <Button type="button" variant="ghost" size="sm" onClick={restart} className="text-xs">
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
            {t('view.startOver')}
          </Button>
          <Button
            type="button"
            onClick={() =>
              onPick(recommendation.model, {
                templateName: recommendation.templateName,
                templateKey: recommendation.templateKey,
                entities: recommendation.entities,
              })
            }
          >
            {t('view.use')}
            <ArrowRight className="ml-1.5 h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  const q = QUESTIONS[step];
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => (step === 0 ? onBack() : setStep(step - 1))}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={t('view.back')}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
          <Sparkles className="h-3.5 w-3.5" />
          {t('view.advisor')}
        </div>
        <span className="ml-auto text-xs text-muted-foreground">
          {t('view.progress', { step: String(step + 1), total: String(total) })}
        </span>
      </div>

      {/* progress */}
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300"
          style={{ width: `${((step + 1) / total) * 100}%` }}
        />
      </div>

      <h3 className="text-base font-semibold">{t(`questions.${q.id}.prompt`)}</h3>

      <div className="space-y-2">
        {q.options.map((opt) => {
          const selected = answers[q.id]?.id === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => choose(q, opt)}
              className={`flex w-full items-center justify-between rounded-lg border-2 px-3 py-2.5 text-left text-sm transition-colors ${
                selected
                  ? 'border-primary bg-selected'
                  : 'border-border hover:border-primary/40 hover:bg-muted/50'
              }`}
            >
              <span>{optionText(t, q.id, opt)}</span>
              <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          );
        })}
      </div>

      <p className="text-center text-xs text-muted-foreground">
        {t('view.footer')}
      </p>
    </div>
  );
}
