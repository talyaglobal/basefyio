"use client";

import { useEffect } from "react";
import { useSkewRecovery } from "@/lib/use-skew-recovery";

/**
 * The root layout itself failed. A chunk of another release reloads the page once
 * before this screen is shown (docs/ops/next-skew-protection.md).
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { reloading, retry } = useSkewRecovery(error, reset);

  useEffect(() => {
    console.error("[GLOBAL_ERROR]", error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: "Inter, system-ui, sans-serif", background: "#0a0a0a", color: "#e5e5e5", margin: 0 }}>
        <div
          role={reloading ? "status" : undefined}
          style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "100vh", gap: 16, padding: 24 }}
        >
          {reloading ? (
            <p style={{ fontSize: 14, color: "#a3a3a3" }}>Updating to the latest version…</p>
          ) : (
            <>
              <h1 style={{ fontSize: 20, fontWeight: 600 }}>Something went wrong</h1>
              <button
                type="button"
                onClick={retry}
                style={{ padding: "8px 20px", borderRadius: 8, background: "#3b82f6", color: "white", border: "none", cursor: "pointer", fontSize: 14 }}
              >
                Try again
              </button>
            </>
          )}
        </div>
      </body>
    </html>
  );
}
