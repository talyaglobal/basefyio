/**
 * Payfyio hosted checkout in the browser. The script opens a full-screen iframe
 * and reports through window CustomEvents. Those events are UI hints only:
 * nothing is ever marked paid here; the server settles on Payfyio's webhook.
 */

export const PAYFYIO_SCRIPT_BASE = 'https://api.payfyio.com/p/';
export const PAYFYIO_EVENTS = ['payfyio:result', 'payfyio:success', 'payfyio:error', 'payfyio:close'] as const;
export type PayfyioEventName = (typeof PAYFYIO_EVENTS)[number];

export interface PayfyioCheckoutHandlers {
  /** A payment attempt finished (result/success/error); `detail` is the event's payload. */
  onAttempt?: (name: PayfyioEventName, detail: any) => void;
  /** The checkout was closed; listeners and the script are already removed. */
  onClose?: () => void;
  /** The script loaded; the checkout is now in the customer's hands (no timeout is applied to it). */
  onLoad?: () => void;
  /** The script could not load; listeners and the script are already removed. */
  onLoadError?: () => void;
}

interface MinimalWindow {
  addEventListener(type: string, listener: (e: any) => void): void;
  removeEventListener(type: string, listener: (e: any) => void): void;
}
interface MinimalDocument {
  createElement(tag: 'script'): {
    src: string;
    async: boolean;
    onload: (() => void) | null;
    onerror: (() => void) | null;
    setAttribute(k: string, v: string): void;
    remove(): void;
  };
  body: { appendChild(node: unknown): unknown };
}

/** Opens the checkout; the returned function removes the script and every listener (idempotent). */
export function openPayfyioCheckout(
  publicId: string,
  sessionToken: string,
  handlers: PayfyioCheckoutHandlers = {},
  win: MinimalWindow = window as unknown as MinimalWindow,
  doc: MinimalDocument = document as unknown as MinimalDocument,
): () => void {
  const script = doc.createElement('script');
  let closed = false;
  const listener = (e: any) => {
    const name = e?.type as PayfyioEventName;
    if (name === 'payfyio:close') {
      cleanup();
      handlers.onClose?.();
      return;
    }
    handlers.onAttempt?.(name, e?.detail);
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const name of PAYFYIO_EVENTS) win.removeEventListener(name, listener);
    script.remove();
  };
  for (const name of PAYFYIO_EVENTS) win.addEventListener(name, listener);
  script.onload = () => handlers.onLoad?.();
  script.onerror = () => {
    cleanup();
    handlers.onLoadError?.();
  };
  script.src = `${PAYFYIO_SCRIPT_BASE}${encodeURIComponent(publicId)}`;
  script.async = true;
  script.setAttribute('data-session-token', sessionToken);
  doc.body.appendChild(script);
  return cleanup;
}

/** Payfyio's return address carries payfyio_status / payfyio_payment_id; for display only. */
export function readPayfyioReturn(params: { get(k: string): string | null }): { status: string | null } | null {
  if (params.get('payfyio') !== 'return' && !params.get('payfyio_status')) return null;
  return { status: params.get('payfyio_status') };
}

/** The message to show for a returned or reported status; it never says "paid" before the server does. */
export function payfyioStatusMessage(status: string | null | undefined): { tone: 'info' | 'error'; text: string } {
  switch ((status || '').toLowerCase()) {
    case 'failed':
    case 'canceled':
    case 'expired':
    case 'voided':
      return { tone: 'error', text: 'The Payfyio payment did not go through. You have not been charged.' };
    default:
      return { tone: 'info', text: 'Verifying your Payfyio payment. This can take a minute.' };
  }
}
