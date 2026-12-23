"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import type { Translator } from "@/i18n/translator";
import { Turnstile } from "@/components/careers/turnstile";
import { FormBanner } from "@/components/careers/form-banner";
import { Button } from "@/ui/button";
import { CountedTextarea } from "@/ui/counted-textarea";
import { ErrorSummary, type FormError } from "@/ui/error-summary";
import { Field } from "@/ui/field";
import { Heading } from "@/ui/heading";
import { Input } from "@/ui/input";
import { Select } from "@/ui/select";

/**
 * The Enterprise assessment request. Posts JSON to `POST /api/enterprise/inquiries` (the field
 * names and choice values are the API's: platform-api modules/enterprise/enterprise.constants.ts).
 * Nothing is promised beyond "a person reads it and answers by e-mail".
 */

type Name =
  | "name"
  | "email"
  | "company"
  | "building"
  | "stack"
  | "projects"
  | "databaseSize"
  | "apiRequests"
  | "monthlyActiveUsers"
  | "startWhen"
  | "compliance";

type Values = Record<Name, string>;

const EMPTY: Values = {
  name: "",
  email: "",
  company: "",
  building: "",
  stack: "",
  projects: "",
  databaseSize: "",
  apiRequests: "",
  monthlyActiveUsers: "",
  startWhen: "",
  compliance: "",
};

const ORDER: Name[] = Object.keys(EMPTY) as Name[];
const id = (n: Name) => `eq-${n}`;

/** The API's choice values, in the order shown; the words are `enterprise.form.choices`. */
export const ENTERPRISE_CHOICES = {
  projects: ["1-5", "6-20", "21-100", "100+", "unsure"],
  databaseSize: ["under-10gb", "10-100gb", "100gb-1tb", "over-1tb", "unsure"],
  apiRequests: ["under-1m", "1m-10m", "10m-100m", "over-100m", "unsure"],
  monthlyActiveUsers: ["under-10k", "10k-100k", "100k-1m", "over-1m", "unsure"],
  startWhen: ["now", "1-3-months", "3-6-months", "later", "exploring"],
} as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The same rules as the API, so most mistakes are caught before sending. */
export function validateInquiry(v: Values, t: Translator<"enterprise.form.errors">): Partial<Record<Name, string>> {
  const e: Partial<Record<Name, string>> = {};
  const name = v.name.trim();
  if (name.length < 2) e.name = t("name");
  else if (name.length > 120) e.name = t("tooLong", { max: 120 });
  const email = v.email.trim();
  if (!email) e.email = t("email");
  else if (email.length > 254 || !EMAIL_RE.test(email)) e.email = t("emailFormat");
  const company = v.company.trim();
  if (!company) e.company = t("company");
  else if (company.length > 160) e.company = t("tooLong", { max: 160 });
  const building = v.building.trim();
  if (building.length < 20) e.building = t("tooShort", { min: 20 });
  else if (building.length > 4000) e.building = t("tooLong", { max: 4000 });
  if (v.stack.trim().length > 1000) e.stack = t("tooLong", { max: 1000 });
  if (v.compliance.trim().length > 1000) e.compliance = t("tooLong", { max: 1000 });
  return e;
}

type ChoiceName = keyof typeof ENTERPRISE_CHOICES;
type ChoiceKey = { [N in ChoiceName]: `choices.${N}.${(typeof ENTERPRISE_CHOICES)[N][number]}` }[ChoiceName];

function choiceOptions(t: Translator<"enterprise.form">, name: ChoiceName) {
  const values: readonly string[] = ENTERPRISE_CHOICES[name];
  return values.map((value) => ({ value, label: t(`choices.${name}.${value}` as ChoiceKey) }));
}

type Phase = { kind: "editing" } | { kind: "sending" } | { kind: "done"; reference: string };
type Banner = { title: string; body: string } | null;

export function InquiryForm({
  apiUrl,
  contactEmail,
  onSent,
  onClose,
}: {
  apiUrl: string;
  contactEmail: string;
  /** Called once the request was accepted. */
  onSent?: () => void;
  /** Set when the form sits in a dialog: the thank-you message then has a Close button. */
  onClose?: () => void;
}) {
  const t = useTranslations("enterprise.form");
  const errorText = useTranslations("enterprise.form.errors");
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<Name, string>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [banner, setBanner] = useState<Banner>(null);
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const [captchaBroken, setCaptchaBroken] = useState(false);
  const honeypot = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  // The human check is drawn only when the API names a site key.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch(`${apiUrl}/api/auth/config`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: { turnstileSiteKey?: unknown } | null) => {
        if (typeof cfg?.turnstileSiteKey === "string" && cfg.turnstileSiteKey) setSiteKey(cfg.turnstileSiteKey);
      })
      .catch(() => {
        // No answer: no widget, the server decides.
      })
      .finally(() => clearTimeout(timer));
    return () => controller.abort();
  }, [apiUrl]);

  const set = (n: Name) => (e: { target: { value: string } }) => {
    const next = { ...values, [n]: e.target.value };
    setValues(next);
    if (submitted) setErrors(validateInquiry(next, errorText));
  };

  const summary: FormError[] = ORDER.filter((n) => errors[n]).map((n) => ({ id: id(n), message: errors[n]! }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (phase.kind === "sending") return;
    setSubmitted(true);
    setBanner(null);
    const local = validateInquiry(values, errorText);
    setErrors(local);
    if (Object.keys(local).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    if (siteKey && !token) {
      setBanner({ title: t("banner.captchaNeededTitle"), body: t("banner.captchaNeeded") });
      requestAnimationFrame(() => bannerRef.current?.focus());
      return;
    }

    const body: Record<string, string> = { fax: honeypot.current?.value ?? "" };
    for (const n of ORDER) {
      const v = values[n].trim();
      if (v) body[n] = n === "email" ? v.toLowerCase() : v;
    }
    if (token) body.turnstileToken = token;

    setPhase({ kind: "sending" });
    let status = 0;
    let json: Record<string, unknown> | null = null;
    try {
      const res = await fetch(`${apiUrl}/api/enterprise/inquiries`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      status = res.status;
      json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    } catch {
      status = 0;
    }

    if (status === 201 && typeof json?.reference === "string") {
      setPhase({ kind: "done", reference: json.reference });
      onSent?.();
      requestAnimationFrame(() => {
        // In a dialog the page behind stays where it was.
        if (!onClose) window.scrollTo({ top: 0 });
        doneRef.current?.focus({ preventScroll: !onClose });
      });
      return;
    }

    // A token is good for one try.
    if (siteKey) {
      setToken(null);
      setCaptchaKey((k) => k + 1);
    }
    setPhase({ kind: "editing" });
    const code = typeof json?.code === "string" ? json.code : "";
    const message = typeof json?.message === "string" ? json.message : "";
    if (status === 400 && code === "validation_failed" && json?.details && typeof json.details === "object") {
      const fromServer: Partial<Record<Name, string>> = {};
      for (const [k, v] of Object.entries(json.details as Record<string, unknown>)) {
        if ((ORDER as string[]).includes(k) && typeof v === "string") fromServer[k as Name] = v;
      }
      setErrors(fromServer);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    const answer: Banner =
      status === 0
        ? { title: t("banner.unreachableTitle"), body: t("banner.unreachable") }
        : status === 429
          ? { title: t("banner.rateTitle"), body: message || t("banner.rate") }
          : code.startsWith("captcha")
            ? { title: t("banner.captchaFailedTitle"), body: message || t("banner.captchaFailed") }
            : { title: t("banner.failedTitle"), body: message || t("banner.failed", { email: contactEmail }) };
    setBanner(answer);
    requestAnimationFrame(() => bannerRef.current?.focus());
  }

  if (phase.kind === "done") {
    return (
      <div className="flex flex-col gap-4 rounded-lg border border-border bg-background p-6 shadow-soft-sm" role="status">
        <h2 ref={doneRef} tabIndex={-1} className="text-title font-semibold text-foreground">
          {t("done.title")}
        </h2>
        <p className="text-prose text-foreground">
          {t.rich("done.body", { reference: phase.reference, strong: (words) => <strong>{words}</strong> })}
        </p>
        {onClose ? (
          <div>
            <Button variant="primary" size="lg" onClick={onClose}>
              {t("done.close")}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const sending = phase.kind === "sending";
  const choice = (n: ChoiceName) => (
    <Field label={t(n)} id={id(n)} error={errors[n]}>
      {(c) => (
        <Select
          {...c}
          size="lg"
          placeholder={t("chooseOne")}
          options={choiceOptions(t, n)}
          value={values[n]}
          onChange={set(n)}
        />
      )}
    </Field>
  );

  return (
    <form noValidate onSubmit={onSubmit} className="relative flex flex-col gap-8" aria-describedby="eq-intro">
      <p id="eq-intro" className="text-body text-muted-foreground">
        {t("intro")}
      </p>
      {summary.length ? <ErrorSummary ref={summaryRef} errors={summary} /> : null}
      {banner ? (
        <FormBanner ref={bannerRef} tone="danger" title={banner.title}>
          {banner.body}
        </FormBanner>
      ) : null}

      <section className="flex flex-col gap-5" aria-labelledby="eq-about">
        <Heading level={2} size="title" id="eq-about">
          {t("about")}
        </Heading>
        <Field label={t("name")} id={id("name")} required error={errors.name}>
          {(c) => <Input {...c} size="lg" autoComplete="name" maxLength={120} value={values.name} onChange={set("name")} />}
        </Field>
        <Field label={t("email")} id={id("email")} required error={errors.email}>
          {(c) => <Input {...c} size="lg" type="email" autoComplete="email" maxLength={254} value={values.email} onChange={set("email")} />}
        </Field>
        <Field label={t("company")} id={id("company")} required error={errors.company}>
          {(c) => <Input {...c} size="lg" autoComplete="organization" maxLength={160} value={values.company} onChange={set("company")} />}
        </Field>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="eq-system">
        <Heading level={2} size="title" id="eq-system">
          {t("system")}
        </Heading>
        <Field
          label={t("building")}
          hint={t("buildingHint")}
          id={id("building")}
          required
          error={errors.building}
        >
          {(c) => <CountedTextarea {...c} rows={6} minLength={20} maxLength={4000} value={values.building} onChange={set("building")} />}
        </Field>
        <Field label={t("stack")} hint={t("stackHint")} id={id("stack")} error={errors.stack}>
          {(c) => <CountedTextarea {...c} rows={3} maxLength={1000} value={values.stack} onChange={set("stack")} />}
        </Field>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="eq-scale">
        <Heading level={2} size="title" id="eq-scale">
          {t("scale")}
        </Heading>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {choice("projects")}
          {choice("databaseSize")}
          {choice("apiRequests")}
          {choice("monthlyActiveUsers")}
          {choice("startWhen")}
        </div>
        <Field
          label={t("compliance")}
          hint={t("complianceHint")}
          id={id("compliance")}
          error={errors.compliance}
        >
          {(c) => <CountedTextarea {...c} rows={3} maxLength={1000} value={values.compliance} onChange={set("compliance")} />}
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

      <div className="flex flex-col gap-4 border-t border-border pt-8">
        {siteKey ? (
          <Turnstile
            siteKey={siteKey}
            resetKey={captchaKey}
            action="enterprise"
            label={t("humanCheck")}
            onToken={(t) => {
              setToken(t);
              if (t) setCaptchaBroken(false);
            }}
            onError={() => setCaptchaBroken(true)}
          />
        ) : null}
        {captchaBroken ? (
          <p className="text-body text-warning-text" role="status">
            {t("captchaBroken", { email: contactEmail })}
          </p>
        ) : null}
        <p className="text-body text-muted-foreground">
          {t("privacy")}
        </p>
        <div>
          <Button type="submit" variant="primary" size="lg" disabled={sending} aria-busy={sending || undefined}>
            {sending ? t("sending") : t("submit")}
          </Button>
        </div>
      </div>
    </form>
  );
}
