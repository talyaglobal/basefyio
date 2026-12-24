import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import billing from '../../messages/en/billing.json';
import { openPayfyioCheckout, payfyioStatusMessage, readPayfyioReturn } from '../payfyio-checkout';

function fakes() {
  const listeners = new Map<string, Set<(e: any) => void>>();
  const win = {
    addEventListener: vi.fn((t: string, l: (e: any) => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(l);
    }),
    removeEventListener: vi.fn((t: string, l: (e: any) => void) => listeners.get(t)?.delete(l)),
  };
  const attrs: Record<string, string> = {};
  const script: any = { src: '', async: false, onload: null, onerror: null, setAttribute: (k: string, v: string) => (attrs[k] = v), remove: vi.fn() };
  const doc = { createElement: vi.fn(() => script), body: { appendChild: vi.fn() } };
  const fire = (type: string, detail?: unknown) => [...(listeners.get(type) ?? [])].forEach((l) => l({ type, detail }));
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return { win, doc, script, attrs, fire, count };
}

describe('openPayfyioCheckout', () => {
  it('loads the checkout script with the session token and listens to the four events', () => {
    const f = fakes();
    openPayfyioCheckout('pub_1', 'st_1', {}, f.win, f.doc as any);
    expect(f.script.src).toBe('https://api.payfyio.com/p/pub_1');
    expect(f.attrs['data-session-token']).toBe('st_1');
    expect(f.doc.body.appendChild).toHaveBeenCalledWith(f.script);
    expect(f.count()).toBe(4);
  });

  it('reports attempts as hints and removes the script and listeners on close', () => {
    const f = fakes();
    const onAttempt = vi.fn();
    const onClose = vi.fn();
    openPayfyioCheckout('pub_1', 'st_1', { onAttempt, onClose }, f.win, f.doc as any);
    f.fire('payfyio:result', { status: 'succeeded', paymentId: 'p1' });
    expect(onAttempt).toHaveBeenCalledWith('payfyio:result', { status: 'succeeded', paymentId: 'p1' });
    f.fire('payfyio:close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(0);
  });

  it('the cleanup (on unmount) is idempotent', () => {
    const f = fakes();
    const close = openPayfyioCheckout('pub_1', 'st_1', {}, f.win, f.doc as any);
    close();
    close();
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(0);
  });
});

describe('a checkout script that cannot load', () => {
  it('cleans up and reports the failure, so the buttons can be used again', () => {
    const f = fakes();
    const onLoadError = vi.fn();
    const onClose = vi.fn();
    openPayfyioCheckout('pub_1', 'st_1', { onLoadError, onClose }, f.win, f.doc as any);
    f.script.onerror();
    expect(onLoadError).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(0);
  });

  it('reports a successful load', () => {
    const f = fakes();
    const onLoad = vi.fn();
    openPayfyioCheckout('pub_1', 'st_1', { onLoad }, f.win, f.doc as any);
    f.script.onload();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(4);
  });
});

describe('Payfyio return parameters', () => {
  const params = (q: string) => new URLSearchParams(q);
  it('reads the status for display only', () => {
    expect(readPayfyioReturn(params('payfyio=return&payfyio_status=succeeded&payfyio_payment_id=p1'))).toEqual({ status: 'succeeded' });
    expect(readPayfyioReturn(params('paypal=return'))).toBeNull();
  });
  it('never claims a payment is done; failures say nothing was charged', () => {
    const t = createTranslator({ locale: 'en', messages: { billing }, namespace: 'billing.payfyio' });
    const text = (status: string | null) => t(payfyioStatusMessage(status).key);
    expect(text('succeeded')).toBe('Verifying your Payfyio payment. This can take a minute.');
    expect(payfyioStatusMessage('failed').tone).toBe('error');
    expect(text('failed')).toBe('The Payfyio payment did not go through. You have not been charged.');
    expect(text(null)).toMatch(/Verifying/);
  });
});
