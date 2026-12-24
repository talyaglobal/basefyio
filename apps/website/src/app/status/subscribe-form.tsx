"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/ui/button";
import { FieldFrame } from "@/ui/field-frame";
import { Input } from "@/ui/input";

/** The form's words: `status.subscribe` and `ui.field.required`, read by the page. */
export type SubscribeText = Record<
  "button" | "formLabel" | "title" | "intro" | "email" | "required" | "sending" | "send" | "close" | "failed" | "already" | "check" | "unreachable",
  string
>;

/**
 * "Subscribe to updates": the address gets a confirmation mail first, so
 * nobody can sign somebody else up. Posts straight to the platform API,
 * which answers every origin without credentials.
 */
export function SubscribeUpdates({ apiUrl, text }: { apiUrl: string; text: SubscribeText }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${apiUrl}/api/platform-status/subscriptions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const body = (await res.json().catch(() => ({}))) as { state?: string; message?: string };
      if (!res.ok) {
        setMessage({ tone: "error", text: body.message || text.failed });
      } else if (body.state === "already") {
        setMessage({ tone: "ok", text: text.already });
      } else {
        setMessage({ tone: "ok", text: text.check });
        setEmail("");
      }
    } catch {
      setMessage({ tone: "error", text: text.unreachable });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button variant="primary" icon={Bell} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {text.button}
      </Button>
      {open && (
        <form
          onSubmit={submit}
          className="absolute left-0 z-20 mt-2 w-80 max-w-[calc(100vw-3rem)] rounded-[8px] border border-border bg-popover p-4 shadow-float"
          aria-label={text.formLabel}
        >
          <p className="text-body font-medium text-foreground">{text.title}</p>
          <p className="mb-3 mt-0.5 text-body-sm text-muted-foreground">
            {text.intro}
          </p>
          <FieldFrame label={text.email} requiredText={text.required} required>
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
              />
            )}
          </FieldFrame>
          <div className="mt-3 flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={busy || !email}>
              {busy ? text.sending : text.send}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {text.close}
            </Button>
          </div>
          {message && (
            <p className={`mt-2 text-body-sm ${message.tone === "ok" ? "text-success-text" : "text-danger-text"}`} role="status">
              {message.text}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
