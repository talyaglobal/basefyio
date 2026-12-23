import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASEFYIO_AI_SEND_EVENT, dispatchbasefyioAiMessage } from '../basefyio-ai-events';

afterEach(() => vi.unstubAllGlobals());

describe('dispatchbasefyioAiMessage (feedback #82)', () => {
  it('carries send:false so "Potential fixes (AI)" can prefill without sending', () => {
    const seen: Event[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => void seen.push(e) });
    dispatchbasefyioAiMessage({ message: 'why did it fail', mode: 'ask', send: false });
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toBe(BASEFYIO_AI_SEND_EVENT);
    expect((seen[0] as CustomEvent).detail).toMatchObject({ message: 'why did it fail', send: false });
  });

  it('sends by default (send is unset)', () => {
    const seen: Event[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => void seen.push(e) });
    dispatchbasefyioAiMessage({ message: 'hello' });
    expect((seen[0] as CustomEvent).detail.send).toBeUndefined();
  });
});
