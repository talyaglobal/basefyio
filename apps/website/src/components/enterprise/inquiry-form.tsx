"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Turnstile } from "@/components/careers/turnstile";
import { FormBanner } from "@/components/careers/form-banner";
import { Button } from "@/ui/button";
import { CountedTextarea } from "@/ui/counted-textarea";
import { ErrorSummary, type FormError } from "@/ui/error-summary";
import { Field } from "@/ui/field";
import { Heading } from "@/ui/heading";
import { Input } from "@/ui/input";
import { Select, type SelectOption } from "@/ui/select";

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

export const ENTERPRISE_CHOICES: Record<"projects" | "databaseSize" | "apiRequests" | "monthlyActiveUsers" | "startWhen", SelectOption[]> = {
  projects: [
    { value: "1-5", label: "1 to 5" },
    { value: "6-20", label: "6 to 20" },
    { value: "21-100", label: "21 to 100" },
    { value: "100+", label: "More than 100" },
    { value: "unsure", label: "Not sure yet" },
  ],
  databaseSize: [
    { value: "under-10gb", label: "Under 10 GB" },
    { value: "10-100gb", label: "10 to 100 GB" },
    { value: "100gb-1tb", label: "100 GB to 1 TB" },
    { value: "over-1tb", label: "More than 1 TB" },
    { value: "unsure", label: "Not sure yet" },
  ],
  apiRequests: [
    { value: "under-1m", label: "Under 1 million" },
    { value: "1m-10m", label: "1 to 10 million" },
    { value: "10m-100m", label: "10 to 100 million" },
    { value: "over-100m", label: "More than 100 million" },
    { value: "unsure", label: "Not sure yet" },
  ],
  monthlyActiveUsers: [
    { value: "under-10k", label: "Under 10,000" },
    { value: "10k-100k", label: "10,000 to 100,000" },
    { value: "100k-1m", label: "100,000 to 1 million" },
    { value: "over-1m", label: "More than 1 million" },
    { value: "unsure", label: "Not sure yet" },
  ],
  startWhen: [
    { value: "now", label: "As soon as possible" },
    { value: "1-3-months", label: "In 1 to 3 months" },
    { value: "3-6-months", label: "In 3 to 6 months" },
    { value: "later", label: "Later than that" },
    { value: "exploring", label: "Only exploring for now" },
  ],
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The same rules as the API, so most mistakes are caught before sending. */
export function validateInquiry(v: Values): Partial<Record<Name, string>> {
  const e: Partial<Record<Name, string>> = {};
  const name = v.name.trim();
  if (name.length < 2) e.name = "Enter your name.";
  else if (name.length > 120) e.name = "Use at most 120 characters.";
  const email = v.email.trim();
  if (!email) e.email = "Enter your work e-mail address.";
  else if (email.length > 254 || !EMAIL_RE.test(email)) e.email = "Enter an e-mail address like name@company.com.";
  const company = v.company.trim();
  if (!company) e.company = "Enter your company or organization.";
  else if (company.length > 160) e.company = "Use at most 160 characters.";
  const building = v.building.trim();
  if (building.length < 20) e.building = "Tell us a little more: at least 20 characters.";
  else if (building.length > 4000) e.building = "Use at most 4,000 characters.";
  if (v.stack.trim().length > 1000) e.stack = "Use at most 1,000 characters.";
  if (v.compliance.trim().length > 1000) e.compliance = "Use at most 1,000 characters.";
  return e;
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
    if (submitted) setErrors(validateInquiry(next));
  };

  const summary: FormError[] = ORDER.filter((n) => errors[n]).map((n) => ({ id: id(n), message: errors[n]! }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (phase.kind === "sending") return;
    setSubmitted(true);
    setBanner(null);
    const local = validateInquiry(values);
    setErrors(local);
    if (Object.keys(local).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    if (siteKey && !token) {
      setBanner({ title: "Complete the human check", body: "Tick the check above the button, then send again." });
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
        ? { title: "We could not reach the server", body: "Check your connection and send again. Your answers are kept on this page." }
        : status === 429
          ? { title: "Too many requests", body: message || "Please try again later." }
          : code.startsWith("captcha")
            ? { title: "The human check did not pass", body: message || "Complete the check again and send." }
            : {
                title: "Your request was not sent",
                body: message || `Something went wrong on our side. Your answers are kept on this page; try again in a few minutes or write to ${contactEmail}.`,
              };
    setBanner(answer);
    requestAnimationFrame(() => bannerRef.current?.focus());
  }

  if (phase.kind === "done") {
    return (
      <div className="flex flex-col gap-4 rounded-lg border border-border bg-background p-6 shadow-soft-sm" role="status">
        <h2 ref={doneRef} tabIndex={-1} className="text-title font-semibold text-foreground">
          Thank you, we received your request
        </h2>
        <p className="text-prose text-foreground">
          Your reference is <strong>{phase.reference}</strong>. A person on our team reads it and
          answers by e-mail, with questions about your system or with a quote. We also sent a short confirmation to the
          address you gave.
        </p>
        {onClose ? (
          <div>
            <Button variant="primary" size="lg" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const sending = phase.kind === "sending";
  const choice = (n: keyof typeof ENTERPRISE_CHOICES, label: string) => (
    <Field label={label} id={id(n)} error={errors[n]}>
      {(c) => <Select {...c} size="lg" placeholder="Choose one" options={ENTERPRISE_CHOICES[n]} value={values[n]} onChange={set(n)} />}
    </Field>
  );

  return (
    <form noValidate onSubmit={onSubmit} className="relative flex flex-col gap-8" aria-describedby="eq-intro">
      <p id="eq-intro" className="text-body text-muted-foreground">
        Fields marked required are needed; the rest help us size the quote.
      </p>
      {summary.length ? <ErrorSummary ref={summaryRef} errors={summary} /> : null}
      {banner ? (
        <FormBanner ref={bannerRef} tone="danger" title={banner.title}>
          {banner.body}
        </FormBanner>
      ) : null}

      <section className="flex flex-col gap-5" aria-labelledby="eq-about">
        <Heading level={2} size="title" id="eq-about">
          About you
        </Heading>
        <Field label="Name" id={id("name")} required error={errors.name}>
          {(c) => <Input {...c} size="lg" autoComplete="name" maxLength={120} value={values.name} onChange={set("name")} />}
        </Field>
        <Field label="Work e-mail" id={id("email")} required error={errors.email}>
          {(c) => <Input {...c} size="lg" type="email" autoComplete="email" maxLength={254} value={values.email} onChange={set("email")} />}
        </Field>
        <Field label="Company or organization" id={id("company")} required error={errors.company}>
          {(c) => <Input {...c} size="lg" autoComplete="organization" maxLength={160} value={values.company} onChange={set("company")} />}
        </Field>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="eq-system">
        <Heading level={2} size="title" id="eq-system">
          Your system
        </Heading>
        <Field
          label="What are you building?"
          hint="The product, who uses it and what you need from the backend."
          id={id("building")}
          required
          error={errors.building}
        >
          {(c) => <CountedTextarea {...c} rows={6} minLength={20} maxLength={4000} value={values.building} onChange={set("building")} />}
        </Field>
        <Field label="Current stack" hint="Database, hosting, frameworks you use today." id={id("stack")} error={errors.stack}>
          {(c) => <CountedTextarea {...c} rows={3} maxLength={1000} value={values.stack} onChange={set("stack")} />}
        </Field>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="eq-scale">
        <Heading level={2} size="title" id="eq-scale">
          Expected scale
        </Heading>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {choice("projects", "Projects")}
          {choice("databaseSize", "Database size")}
          {choice("apiRequests", "API requests per month")}
          {choice("monthlyActiveUsers", "Monthly active users")}
          {choice("startWhen", "When do you want to start?")}
        </div>
        <Field
          label="Compliance or region needs"
          hint="For example data residency or a certification your customers ask for."
          id={id("compliance")}
          error={errors.compliance}
        >
          {(c) => <CountedTextarea {...c} rows={3} maxLength={1000} value={values.compliance} onChange={set("compliance")} />}
        </Field>
      </section>

      {/* Honeypot: invisible to people, tempting to bots. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
        <label>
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
            onToken={(t) => {
              setToken(t);
              if (t) setCaptchaBroken(false);
            }}
            onError={() => setCaptchaBroken(true)}
          />
        ) : null}
        {captchaBroken ? (
          <p className="text-body text-warning-text" role="status">
            The human check could not load. Reload the page, or write to {contactEmail}.
          </p>
        ) : null}
        <p className="text-body text-muted-foreground">
          We use your answers only to assess your request and reply to you.
        </p>
        <div>
          <Button type="submit" variant="primary" size="lg" disabled={sending} aria-busy={sending || undefined}>
            {sending ? "Sending…" : "Request an assessment"}
          </Button>
        </div>
      </div>
    </form>
  );
}
