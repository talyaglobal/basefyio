import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import assistant from '../../messages/en/assistant.json';
import errors from '../../messages/en/errors.json';
import { aiErrorText as textOf, availabilityAfterError as after, isPlanRefusal, type AiAvailability } from '../ai-availability';

const t = createTranslator({ locale: 'en', messages: { assistant }, namespace: 'assistant.error' });
const tErrors = createTranslator({ locale: 'en', messages: { errors }, namespace: 'errors' });
const aiErrorText = (err: unknown) => textOf(err, t, tErrors);
const availabilityAfterError = (current: AiAvailability | null, err: unknown) => after(current, err, t, tErrors);

describe('AI panel restriction (#301, #352)', () => {
  const plan = { status: 403, code: 'AI_PLAN_REQUIRED', message: 'The basefyio AI assistant is available on the Pro plan and above.' };

  it('recognises the plan refusal by code, and by text from an older API', () => {
    expect(isPlanRefusal(plan)).toBe(true);
    expect(isPlanRefusal({ status: 403, message: 'The basefyio AI assistant is available on the Pro plan and above.' })).toBe(true);
    expect(isPlanRefusal({ status: 403, message: 'Not a member of this team' })).toBe(false);
    expect(isPlanRefusal(null)).toBe(false);
  });

  it('always has a text to show in the conversation', () => {
    expect(aiErrorText(plan)).toBe(plan.message);
    expect(aiErrorText({ status: 403 })).toBe('You do not have access to the AI assistant here.');
    expect(aiErrorText({ message: 'Request timed out' })).toBe('The assistant could not answer: Request timed out');
    expect(aiErrorText(undefined)).toBe('The assistant could not answer. Try again.');
  });

  it('a plan refusal turns the composer off; other errors leave it as it was', () => {
    expect(availabilityAfterError({ available: true }, plan)).toEqual({ available: false, code: 'AI_PLAN_REQUIRED', message: plan.message });
    const current = { available: true };
    expect(availabilityAfterError(current, { status: 500 })).toBe(current);
  });
});
