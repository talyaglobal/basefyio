"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/ui/button";
import { Field } from "@/ui/field";
import { Input } from "@/ui/input";

/**
 * "Subscribe to updates": the address gets a confirmation mail first, so
 * nobody can sign somebody else up. Posts straight to the platform API,
 * which answers every origin without credentials.
 */
export function SubscribeUpdates({ apiUrl }: { apiUrl: string }) {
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
        setMessage({ tone: "error", text: body.message || "Could not subscribe right now. Try again in a minute." });
      } else if (body.state === "already") {
        setMessage({ tone: "ok", text: "This address already receives updates." });
      } else {
        setMessage({ tone: "ok", text: "Check your inbox: confirm the address and you are in." });
        setEmail("");
      }
    } catch {
      setMessage({ tone: "error", text: "Could not reach the API. Try again in a minute." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button variant="primary" icon={Bell} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        Subscribe to updates
      </Button>
      {open && (
        <form
          onSubmit={submit}
          className="absolute left-0 z-20 mt-2 w-80 max-w-[calc(100vw-3rem)] rounded-[8px] border border-border bg-popover p-4 shadow-float"
          aria-label="Subscribe to status updates"
        >
          <p className="text-body font-medium text-foreground">Incident mail</p>
          <p className="mb-3 mt-0.5 text-body-sm text-muted-foreground">
            One mail when an incident opens, changes or resolves. Unsubscribe from any of them.
          </p>
          <Field label="E-mail address" required>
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
          </Field>
          <div className="mt-3 flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={busy || !email}>
              {busy ? "Sending…" : "Send confirmation"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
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
