"use client";

import { Check } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatClock } from "@/lib/i18n/dates";
import { formatFigure } from "@/lib/i18n/numbers";
import { Breadcrumb } from "@/ui/breadcrumb";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { CopyButton } from "@/ui/copy-button";
import { CountedTextarea } from "@/ui/counted-textarea";
import { cx } from "@/ui/cx";
import { ErrorSummary, type FormError } from "@/ui/error-summary";
import { Field } from "@/ui/field";
import { FileDrop, type FileRejection } from "@/ui/file-drop";
import { Heading } from "@/ui/heading";
import { Input } from "@/ui/input";
import { PrefixedInput } from "@/ui/prefixed-input";
import { Link, linkClass } from "@/ui/link";
import { Select } from "@/ui/select";
import { TextButton } from "@/ui/text-button";
import { inSentence, type ApiText } from "./api-text";
import { describeFailure, type Failure, type Words } from "./failures";
import { FormBanner } from "./form-banner";
import {
  CV_ACCEPT,
  CV_MAX_BYTES,
  DRAFT_FIELDS,
  EMPTY_VALUES,
  FIELD_ORDER,
  HEARD_FROM,
  LIMITS,
  SECTION_FIELDS,
  controlId,
  draftKey,
  hasDraftContent,
  multiLine,
  singleLine,
  stripPrefix,
  validateAll,
  type FieldName,
  type FieldProblem,
  type SectionId,
  type TextField,
  type Values,
} from "./form-model";
import { Turnstile } from "./turnstile";
import { postForm } from "./upload";

export interface ApplyFormProps {
  slug: string;
  title: string;
  /** Team, location, type: the meta line under the title; null when the posting states none. */
  meta: ReactNode;
  openApplication: boolean;
  /** The platform API origin the browser posts to. */
  apiUrl: string;
  contactEmail: string;
  /** Absolute origin-less path of the posting, for "View the role". */
  roleHref: string;
  /** Marks the delivered title on a page in another language (components/careers/api-text.ts). */
  apiText: ApiText;
  /** The line that says the role is in English only, under the trail; rendered by the server. */
  notice?: ReactNode;
}

const SECTIONS: Array<{ id: SectionId; optional?: boolean }> = [{ id: "about" }, { id: "work" }, { id: "practical", optional: true }];

/** What happens after sending, in order; the words are `careers.apply.next`. */
const NEXT_STEPS = ["read", "talk", "answer"] as const;

type Errors = Partial<Record<FieldName, Words>>;
type Phase = { kind: "editing" } | { kind: "sending"; percent: number } | { kind: "done"; reference: string; email: string };

export function ApplyForm({ slug, title, meta, openApplication, apiUrl, contactEmail, roleHref, apiText, notice }: ApplyFormProps) {
  const t = useTranslations("careers.apply");
  const locale = useLocale();
  // The form's rules write a limit in plain figures ("2000"); a message shows it in the reader's.
  const say = (words: Words): string => {
    if ("text" in words) return words.text;
    const values = Object.entries(words.values ?? {}).map(([name, v]) => [name, name === "max" || name === "min" ? formatFigure(v, locale) : v]);
    return t(words.key, Object.fromEntries(values));
  };
  const [values, setValues] = useState<Values>(EMPTY_VALUES);
  const [cv, setCv] = useState<File | null>(null);
  const [cvRejected, setCvRejected] = useState<FieldProblem | null>(null);
  const [consent, setConsent] = useState(false);
  const [talent, setTalent] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<FieldName>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [active, setActive] = useState<SectionId>("about");

  // Draft
  const [hydrated, setHydrated] = useState(false);
  const [restored, setRestored] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Human check
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [captchaBroken, setCaptchaBroken] = useState(false);
  const [captchaKey, setCaptchaKey] = useState(0);

  const sendingRef = useRef(false);
  const honeypot = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);
  const uid = useId();

  const sending = phase.kind === "sending";

  // ── Restore a draft; read the human-check key ────────────────────────────
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(draftKey(slug));
      if (raw) {
        const saved = JSON.parse(raw) as Partial<Record<TextField, unknown>>;
        const next = { ...EMPTY_VALUES };
        for (const f of DRAFT_FIELDS) if (typeof saved[f] === "string") next[f] = saved[f] as string;
        if (hasDraftContent(next)) {
          setValues(next);
          setRestored(true);
        }
      }
    } catch {
      // Storage blocked or the draft is not readable: start empty.
    }
    setHydrated(true);
  }, [slug]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch(`${apiUrl}/api/auth/config`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: { turnstileSiteKey?: unknown } | null) => {
        if (typeof cfg?.turnstileSiteKey === "string" && cfg.turnstileSiteKey) setSiteKey(cfg.turnstileSiteKey);
      })
      .catch(() => {
        // No answer: no human check is drawn, and the server decides.
      })
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiUrl]);

  // ── Autosave (text only) ─────────────────────────────────────────────────
  useEffect(() => {
    if (!hydrated || phase.kind === "done") return;
    const timer = setTimeout(() => {
      try {
        if (hasDraftContent(values)) {
          window.localStorage.setItem(draftKey(slug), JSON.stringify(values));
          setSavedAt(new Date());
        } else {
          window.localStorage.removeItem(draftKey(slug));
          setSavedAt(null);
        }
      } catch {
        // Storage full or blocked: the form still works, only the draft is lost.
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [values, hydrated, slug, phase.kind]);

  // ── Validation ───────────────────────────────────────────────────────────
  const ctx = useMemo(() => ({ openApplication, cv, consent }), [openApplication, cv, consent]);
  const clientErrors = useMemo(() => {
    const e = validateAll(values, ctx);
    if (cvRejected) e.cv = cvRejected;
    return e;
  }, [values, ctx, cvRejected]);

  const problemOf = useCallback(
    (name: FieldName): Words | undefined => serverErrors[name] ?? (submitted || touched.has(name) ? clientErrors[name] : undefined),
    [serverErrors, submitted, touched, clientErrors],
  );
  const shown = (name: FieldName): string | undefined => {
    const words = problemOf(name);
    return words && say(words);
  };

  const summaryErrors: FormError[] = FIELD_ORDER.flatMap((name) => {
    const message = shown(name);
    return message && (submitted || Object.keys(serverErrors).length > 0) ? [{ id: controlId(name), message }] : [];
  });

  const touch = (name: FieldName) => setTouched((prev) => (prev.has(name) ? prev : new Set(prev).add(name)));

  function setText(name: TextField, raw: string) {
    const value = name === "githubUrl" || name === "linkedinUrl" || name === "websiteUrl" ? stripPrefix(name, raw) : raw;
    setValues((prev) => ({ ...prev, [name]: value }));
    setServerErrors((prev) => {
      if (!prev[name]) return prev;
      const { [name]: _gone, ...rest } = prev;
      return rest;
    });
  }

  const text = (name: TextField) => ({
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setText(name, e.target.value),
    onBlur: () => touch(name),
  });

  // ── Section progress ─────────────────────────────────────────────────────
  const sectionDone = (id: SectionId): boolean => {
    const fields = SECTION_FIELDS[id] as readonly FieldName[];
    if (id === "practical") {
      return fields.some((f) => f in values && values[f as TextField].trim() !== "") && fields.every((f) => !clientErrors[f]);
    }
    return fields.every((f) => !clientErrors[f]);
  };
  const done = { about: sectionDone("about"), work: sectionDone("work"), practical: sectionDone("practical") };

  useEffect(() => {
    if (phase.kind === "done") return;
    const nodes = SECTIONS.map((s) => document.getElementById(`section-${s.id}`)).filter((n): n is HTMLElement => !!n);
    const track = (entries: IntersectionObserverEntry[]) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActive(entry.target.id.replace("section-", "") as SectionId);
      }
    };
    const observer = new IntersectionObserver(track, { rootMargin: "-15% 0px -70% 0px" }); // design-lint-disable-line scroll-reveal -- tracks which form section is in view for the rail; nothing is revealed
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [phase.kind]);

  // ── Focus helpers ────────────────────────────────────────────────────────
  function focusField(name: FieldName) {
    const el = document.getElementById(controlId(name));
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
  }

  function focusFirst(errors: Errors) {
    const first = FIELD_ORDER.find((n) => errors[n]);
    if (first) requestAnimationFrame(() => focusField(first));
  }

  function showFailure(f: Failure) {
    setFailure(f);
    requestAnimationFrame(() => {
      const first = FIELD_ORDER.find((n) => f.fields[n]);
      if (first) focusField(first);
      else {
        bannerRef.current?.scrollIntoView({ block: "center" });
        bannerRef.current?.focus({ preventScroll: true });
      }
    });
  }

  // ── Submit ───────────────────────────────────────────────────────────────
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendingRef.current) return;
    setSubmitted(true);
    setFailure(null);

    const errors = validateAll(values, ctx);
    if (cvRejected) errors.cv = cvRejected;
    if (Object.keys(errors).length > 0) {
      setServerErrors({});
      focusFirst(errors);
      return;
    }
    if (siteKey && !token && !captchaBroken) {
      showFailure({
        tone: "danger",
        title: "failures.captchaNeeded.title",
        body: { key: "failures.captchaNeeded.body" },
        fields: {},
      });
      return;
    }

    const data = new FormData();
    const put = (key: string, value: string) => {
      if (value) data.append(key, value);
    };
    put("fullName", singleLine(values.fullName));
    put("email", singleLine(values.email).toLowerCase());
    put("phone", singleLine(values.phone));
    put("location", singleLine(values.location));
    put("githubUrl", singleLine(values.githubUrl));
    put("linkedinUrl", singleLine(values.linkedinUrl));
    put("websiteUrl", singleLine(values.websiteUrl));
    put("proudOf", multiLine(values.proudOf));
    if (openApplication) put("interest", multiLine(values.interest));
    put("availability", singleLine(values.availability));
    put("note", multiLine(values.note));
    put("heardFrom", singleLine(values.heardFrom));
    // The API reads this as a yes (true, 1, on, yes) and stores the notice version itself.
    data.append("consentNotice", "true");
    if (talent) data.append("talentPoolConsent", "true");
    data.append("fax", honeypot.current?.value ?? "");
    if (token) data.append("turnstileToken", token);
    if (cv) data.append("cv", cv, cv.name);

    // Keep the draft even if the tab dies during the upload.
    try {
      window.localStorage.setItem(draftKey(slug), JSON.stringify(values));
      setSavedAt(new Date());
    } catch {
      // Storage blocked: nothing to keep.
    }
    sendingRef.current = true;
    setServerErrors({});
    setPhase({ kind: "sending", percent: 0 });
    const outcome = await postForm(
      `${apiUrl}/api/careers/postings/${encodeURIComponent(slug)}/applications`,
      data,
      (percent) => setPhase((p) => (p.kind === "sending" ? { kind: "sending", percent } : p)),
    );
    sendingRef.current = false;

    if (outcome.kind === "response" && outcome.status === 201 && typeof outcome.body?.reference === "string") {
      try {
        window.localStorage.removeItem(draftKey(slug));
      } catch {
        // Nothing to clear.
      }
      setPhase({ kind: "done", reference: outcome.body.reference, email: singleLine(values.email).toLowerCase() });
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0 });
        doneHeading.current?.focus({ preventScroll: true });
      });
      return;
    }

    // A human-check token is good for one try: draw a fresh widget after any failure.
    if (siteKey) {
      setToken(null);
      setCaptchaKey((k) => k + 1);
    }
    setPhase({ kind: "editing" });
    const f = describeFailure(outcome, contactEmail);
    setServerErrors(f.fields);
    showFailure(f);
  }

  function discardDraft() {
    try {
      window.localStorage.removeItem(draftKey(slug));
    } catch {
      // Nothing to clear.
    }
    setValues(EMPTY_VALUES);
    setRestored(false);
    setSavedAt(null);
    setTouched(new Set());
    setSubmitted(false);
    setServerErrors({});
    setConfirmDiscard(false);
  }

  const crumbs = [
    { label: t("crumbs.careers"), href: "/careers" },
    { label: title, href: roleHref, language: apiText },
    { label: t("crumbs.apply") },
  ];

  // ── Success ──────────────────────────────────────────────────────────────
  if (phase.kind === "done") {
    return (
      <div className="mx-auto w-full max-w-6xl px-6 py-10 md:py-14">
        <Breadcrumb items={crumbs} className="mb-8" />
        {notice}
        <div className="mx-auto flex max-w-[40rem] flex-col gap-8 rounded-lg border border-border bg-background p-6 shadow-raised sm:p-10">
          <div className="flex flex-col gap-3">
            <Check aria-hidden="true" size={32} strokeWidth={1.75} className="text-success-text" />
            <h1 ref={doneHeading} tabIndex={-1} className="text-site-h2 font-semibold text-foreground outline-none md:text-site-h2-lg">
              {t("done.title")}
            </h1>
            <p className="text-prose text-muted-foreground">
              {t.rich("done.thanks", { title, role: (words) => (
                <span className="font-medium text-foreground" {...apiText}>
                  {words}
                </span>
              ) })}
            </p>
          </div>

          <div className="flex flex-col gap-2 border-y border-border py-5">
            <p className="text-body-sm text-muted-foreground">{t("done.reference")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="text-title font-medium text-foreground" aria-label={t("done.referenceLabel", { reference: phase.reference })}>
                {phase.reference}
              </code>
              <CopyButton text={phase.reference} subject={t("done.copySubject")} />
            </div>
            <p className="text-body text-muted-foreground">
              {t.rich("done.sent", { email: phase.email, address: (words) => <span className="font-medium text-foreground break-all">{words}</span> })}
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <h2 className="text-title-sm font-semibold text-foreground">{t("next.title")}</h2>
            <ol className="flex flex-col gap-2">
              {NEXT_STEPS.map((step, i) => (
                <li key={step} className="flex gap-3 text-body text-muted-foreground">
                  <span aria-hidden="true" className="w-4 shrink-0 tabular-nums text-brand-text">
                    {i + 1}
                  </span>
                  <span>{t(`next.${step}`)}</span>
                </li>
              ))}
            </ol>
          </div>

          <div>
            <Button href="/careers" variant="secondary" size="lg">
              {t("done.back")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ── The form ─────────────────────────────────────────────────────────────
  const activeIndex = SECTIONS.findIndex((s) => s.id === active);
  const draftLine = savedAt ? t("draft.savedAt", { time: formatClock(savedAt, locale) }) : t("draft.hint");

  return (
    <div className="mx-auto w-full max-w-6xl px-6 pb-10 pt-8 md:pt-12 lg:pb-16">
      <Breadcrumb items={crumbs} className="mb-5" />
      {notice}
      <header className="mb-8 flex flex-col gap-2 lg:mb-10">
        <Heading level={1} size="site-h2">
          {inSentence((role) => t("title", { title: role }), title, apiText)}
        </Heading>
        {meta ? <p className="text-prose text-muted-foreground">{meta}</p> : null}
      </header>

      {/* Progress line (below lg): sticky under the header */}
      <div className="sticky top-14 z-20 -mx-6 mb-6 border-b border-border bg-background px-6 py-3 lg:hidden">
        <div className="flex items-center justify-between gap-3 text-body-sm">
          <p className="font-medium text-foreground">
            {t.rich("progress", {
              step: activeIndex + 1,
              total: SECTIONS.length,
              section: t(`sections.${active}`),
              muted: (words) => <span className="text-muted-foreground">{words}</span>,
            })}
          </p>
          <p className="truncate text-muted-foreground" role="status">
            {savedAt ? t("draftSaved") : ""}
          </p>
        </div>
        <div className="mt-2 flex gap-1.5" aria-hidden="true">
          {SECTIONS.map((s) => (
            <span
              key={s.id}
              className={cx("h-1 flex-1 rounded-[2px] transition-colors duration-fast", done[s.id] ? "bg-link" : s.id === active ? "bg-faint" : "bg-border")}
            />
          ))}
        </div>
      </div>

      <div className="grid gap-10 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-14">
        {/* Rail (from lg) */}
        <aside aria-label={t("rail")} className="hidden lg:block">
          <div className="sticky top-24 flex flex-col gap-8">
            <nav aria-label={t("sectionsNav")}>
              <ol className="flex flex-col">
                {SECTIONS.map((s, i) => (
                  <li key={s.id}>
                    <a
                      href={`#section-${s.id}`}
                      aria-current={active === s.id ? "step" : undefined}
                      className={cx(
                        "flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-body transition-colors duration-fast ease-site hover:bg-subtle",
                        active === s.id ? "bg-subtle font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                        {done[s.id] ? (
                          <Check aria-hidden="true" size={16} strokeWidth={2} className="text-success-text" />
                        ) : (
                          <span aria-hidden="true" className="text-body-sm tabular-nums">
                            {i + 1}
                          </span>
                        )}
                      </span>
                      <span className="flex-1">{t(`sections.${s.id}`)}</span>
                      {s.optional ? <span className="text-body-sm font-normal text-faint">{t("optional")}</span> : null}
                      <span className="sr-only">{done[s.id] ? t("complete") : ""}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </nav>

            <div className="flex flex-col gap-1 border-t border-border pt-5">
              <p className="text-body-sm text-muted-foreground" role="status">
                {draftLine}
              </p>
              {savedAt ? (
                confirmDiscard ? (
                  <p className="text-body-sm text-muted-foreground">
                    {t("draft.confirm")}{" "}
                    <TextButton className={linkClass} onClick={discardDraft}>
                      {t("draft.yes")}
                    </TextButton>{" "}
                    <TextButton className={linkClass} onClick={() => setConfirmDiscard(false)}>
                      {t("draft.keep")}
                    </TextButton>
                  </p>
                ) : (
                  <p className="text-body-sm">
                    <TextButton className={linkClass} onClick={() => setConfirmDiscard(true)}>
                      {t("draft.discard")}
                    </TextButton>
                  </p>
                )
              ) : null}
              <p className="text-body-sm text-muted-foreground">{t("draft.cvNote")}</p>
            </div>

            <div className="flex flex-col gap-3 border-t border-border pt-5">
              <h2 className="text-body font-semibold text-foreground">{t("next.title")}</h2>
              <ol className="flex flex-col gap-2">
                {NEXT_STEPS.map((step, i) => (
                  <li key={step} className="flex gap-3 text-body-sm text-muted-foreground">
                    <span aria-hidden="true" className="w-4 shrink-0 tabular-nums text-brand-text">
                      {i + 1}
                    </span>
                    <span>{t(`next.${step}`)}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </aside>

        {/* The form card */}
        <form
          noValidate
          onSubmit={onSubmit}
          aria-label={t("formLabel", { title })}
          className="min-w-0 rounded-lg border border-border bg-background shadow-raised"
        >
          <fieldset disabled={sending} className="flex min-w-0 flex-col gap-10 border-0 p-5 sm:p-8">
            <legend className="sr-only">{inSentence((role) => t("formLabel", { title: role }), title, apiText)}</legend>

            {restored ? (
              <p className="-mb-4 text-body-sm text-muted-foreground" role="status">
                {t("draft.restored")}
              </p>
            ) : null}

            {failure ? (
              <FormBanner ref={bannerRef} tone={failure.tone} title={t(failure.title)} back={failure.backToCareers ? t("done.back") : undefined}>
                {say(failure.body)}
              </FormBanner>
            ) : null}

            {summaryErrors.length > 0 ? <ErrorSummary ref={summaryRef} errors={summaryErrors} /> : null}

            {/* 1. About you */}
            <section id="section-about" aria-labelledby={`${uid}-about`} className="flex scroll-mt-32 flex-col gap-5 lg:scroll-mt-24">
              <SectionTitle id={`${uid}-about`} n={1} title={t("sections.about")} />
              <div className="grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
                <Field label={t("fields.fullName")} required id={controlId("fullName")} error={shown("fullName")}>
                  {(c) => <Input {...c} size="lg" autoComplete="name" {...text("fullName")} />}
                </Field>
                <Field label={t("fields.email")} required id={controlId("email")} error={shown("email")}>
                  {(c) => <Input {...c} size="lg" type="email" inputMode="email" autoComplete="email" {...text("email")} />}
                </Field>
                <Field label={t("fields.location")} required id={controlId("location")} error={shown("location")}>
                  {(c) => <Input {...c} size="lg" autoComplete="off" placeholder={t("fields.locationPlaceholder")} {...text("location")} />}
                </Field>
                <Field label={t("fields.phone")} id={controlId("phone")} error={shown("phone")}>
                  {(c) => <Input {...c} size="lg" type="tel" inputMode="tel" autoComplete="tel" {...text("phone")} />}
                </Field>
              </div>
            </section>

            {/* 2. Your work */}
            <section id="section-work" aria-labelledby={`${uid}-work`} className="flex scroll-mt-32 flex-col gap-5 border-t border-border pt-8 lg:scroll-mt-24">
              <SectionTitle id={`${uid}-work`} n={2} title={t("sections.work")} />
              <Field label={t("fields.cv")} required id={controlId("cv")} error={shown("cv")}>
                {(c) => (
                  <FileDrop
                    {...c}
                    name="cv"
                    value={cv}
                    accept={CV_ACCEPT}
                    maxBytes={CV_MAX_BYTES}
                    prompt={(choose) => t.rich("fields.cvPrompt", { choose })}
                    release={t("fields.cvRelease")}
                    rules={t("fields.cvRules")}
                    onChange={(file) => {
                      setCv(file);
                      setCvRejected(null);
                      touch("cv");
                      setServerErrors((prev) => {
                        const { cv: _gone, ...rest } = prev;
                        return rest;
                      });
                    }}
                    onReject={(reason: FileRejection) => {
                      setCvRejected({ key: reason === "type" ? "errors.cvType" : "errors.cvSize" });
                      touch("cv");
                    }}
                  />
                )}
              </Field>

              <div className="grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
                <Field label={t("fields.github")} id={controlId("githubUrl")} error={shown("githubUrl")}>
                  {(c) => (
                    <PrefixedInput {...c} size="lg" prefixText="github.com/" placeholder={t("fields.githubPlaceholder")} autoComplete="off" autoCapitalize="none" spellCheck={false} {...text("githubUrl")} />
                  )}
                </Field>
                <Field label={t("fields.linkedin")} id={controlId("linkedinUrl")} error={shown("linkedinUrl")}>
                  {(c) => (
                    <PrefixedInput {...c} size="lg" prefixText="linkedin.com/in/" placeholder={t("fields.linkedinPlaceholder")} autoComplete="off" autoCapitalize="none" spellCheck={false} {...text("linkedinUrl")} />
                  )}
                </Field>
              </div>
              <Field label={t("fields.website")} id={controlId("websiteUrl")} error={shown("websiteUrl")}>
                {(c) => (
                  <PrefixedInput {...c} size="lg" prefixText="https://" placeholder="example.com/portfolio" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} {...text("websiteUrl")} />
                )}
              </Field>

              <Field
                label={t("fields.proudOf")}
                required
                id={controlId("proudOf")}
                error={shown("proudOf")}
              >
                {(c) => (
                  <CountedTextarea
                    {...c}
                    rows={7}
                    minLength={LIMITS.proudMin}
                    maxLength={LIMITS.proudMax}
                    placeholder={t("fields.proudOfPlaceholder")}
                    {...text("proudOf")}
                  />
                )}
              </Field>

              {openApplication ? (
                <Field
                  label={t("fields.interest")}
                  hint={t("fields.interestHint")}
                  required
                  id={controlId("interest")}
                  error={shown("interest")}
                >
                  {(c) => <CountedTextarea {...c} rows={4} maxLength={LIMITS.longText} {...text("interest")} />}
                </Field>
              ) : null}
            </section>

            {/* 3. Practical */}
            <section id="section-practical" aria-labelledby={`${uid}-practical`} className="flex scroll-mt-32 flex-col gap-5 border-t border-border pt-8 lg:scroll-mt-24">
              <SectionTitle id={`${uid}-practical`} n={3} title={t("sections.practical")} note={t("allOptional")} />
              <Field label={t("fields.availability")} id={controlId("availability")} error={shown("availability")}>
                {(c) => <Input {...c} size="lg" maxLength={LIMITS.availability} autoComplete="off" placeholder={t("fields.availabilityPlaceholder")} {...text("availability")} />}
              </Field>
              <Field label={t("fields.note")} id={controlId("note")} error={shown("note")}>
                {(c) => <CountedTextarea {...c} rows={4} maxLength={LIMITS.longText} {...text("note")} />}
              </Field>
              <Field label={t("fields.heardFrom")} id={controlId("heardFrom")} error={shown("heardFrom")}>
                {(c) => <Select {...c} size="lg" placeholder={t("fields.chooseOne")} options={HEARD_FROM.map(({ value, key }) => ({ value, label: t(`heardFrom.${key}`) }))} {...text("heardFrom")} />}
              </Field>
            </section>

            {/* Honeypot: invisible to people, tempting to bots. */}
            <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
              <label>
                {/* i18n-lint-disable-next-line -- honeypot: no person sees or hears it */}
                Fax
                <input ref={honeypot} type="text" name="fax" tabIndex={-1} autoComplete="off" defaultValue="" />
              </label>
            </div>

            {/* Consent and submit */}
            <div className="flex flex-col gap-5 border-t border-border pt-8">
              <div className="flex flex-col gap-3">
                <Checkbox
                  id={controlId("consentNotice")}
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked);
                    touch("consentNotice");
                  }}
                  aria-invalid={shown("consentNotice") ? true : undefined}
                  aria-describedby={shown("consentNotice") ? `${controlId("consentNotice")}-error` : undefined}
                  label={t.rich("consent", {
                    link: (words) => (
                      <Link href="/careers/privacy" newTab>
                        {words}
                      </Link>
                    ),
                    muted: (words) => <span className="text-muted-foreground">{words}</span>,
                  })}
                />
                {shown("consentNotice") ? (
                  <p id={`${controlId("consentNotice")}-error`} className="pl-6 text-body-sm text-danger-text">
                    {shown("consentNotice")}
                  </p>
                ) : null}
                <Checkbox
                  id="f-talentPoolConsent"
                  checked={talent}
                  onChange={(e) => setTalent(e.target.checked)}
                  label={t("talent")}
                />
              </div>

              {siteKey ? (
                <div className="flex flex-col gap-2">
                  <Turnstile siteKey={siteKey} resetKey={captchaKey} onToken={setToken} onError={() => setCaptchaBroken(true)} label={t("humanCheck")} />
                  {captchaBroken ? (
                    <p className="text-body-sm text-warning-text">
                      {t("captchaBroken", { email: contactEmail })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="sticky bottom-0 z-20 -mx-5 flex flex-col gap-3 border-t border-border bg-background px-5 py-3 sm:-mx-8 sm:px-8 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0">
                {sending ? <UploadProgress percent={phase.percent} label={t("uploadProgress")} /> : null}
                <div className="flex flex-wrap items-center gap-4">
                  <Button type="submit" variant="primary" size="lg" disabled={sending} className="min-w-[10rem]">
                    {sending ? (phase.percent >= 100 ? t("processing") : t("sending", { percent: phase.percent })) : t("submit")}
                  </Button>
                  <p className="text-body-sm text-muted-foreground">{t("requiredNote")}</p>
                </div>
              </div>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}

function SectionTitle({ id, n, title, note }: { id: string; n: number; title: string; note?: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span aria-hidden="true" className="text-body font-medium tabular-nums text-brand-text">
        {String(n).padStart(2, "0")}
      </span>
      <h2 id={id} className="text-title font-semibold text-foreground">
        {title}
      </h2>
      {note ? <span className="text-body-sm text-muted-foreground">{note}</span> : null}
    </div>
  );
}

function UploadProgress({ percent, label }: { percent: number; label: string }): ReactNode {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-1.5 w-full overflow-hidden rounded-[3px] bg-border"
    >
      <div className="h-full bg-link transition-[width] duration-fast ease-site motion-reduce:transition-none" style={{ width: `${percent}%` }} />
    </div>
  );
}
