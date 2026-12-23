import { EventEmitter } from 'events';
import { Logger } from '@nestjs/common';
import { describeThrown, installProcessErrorHandlers, onUncaughtExceptionMonitor, onUnhandledRejection } from './process-error-handlers';

describe('process error handlers', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => error.mockRestore());

  it('registers once on the process object', () => {
    const fake = new EventEmitter() as unknown as NodeJS.Process;
    installProcessErrorHandlers(fake);
    installProcessErrorHandlers(fake);
    expect(fake.listenerCount('unhandledRejection')).toBe(1);
    expect(fake.listenerCount('uncaughtExceptionMonitor')).toBe(1);
    // No 'uncaughtException' listener: Node keeps its default of ending the process.
    expect(fake.listenerCount('uncaughtException')).toBe(0);
  });

  it('logs an unhandled rejection with context and does not throw', () => {
    const fake = new EventEmitter() as unknown as NodeJS.Process;
    installProcessErrorHandlers(fake);
    expect(() => fake.emit('unhandledRejection', new Error('boom'), Promise.resolve())).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);
    const line = String(error.mock.calls[0][0]);
    expect(line).toContain('unhandledRejection');
    expect(line).toContain('boom');
    expect(line).toMatch(/pid=\d+ uptime=\d+s/);
  });

  it('logs an uncaught exception and says the process exits', () => {
    onUncaughtExceptionMonitor(new Error('fatal thing'), 'uncaughtException');
    expect(String(error.mock.calls[0][0])).toContain('uncaughtException: Error: fatal thing');
    expect(String(error.mock.calls[0][0])).toContain('the process exits');
  });

  it('handles non-Error reasons and strips connection strings', () => {
    onUnhandledRejection('postgres://user:pw@db:5432/x failed');
    const line = String(error.mock.calls[0][0]);
    expect(line).not.toContain('pw@');
    expect(line).toContain('<url>');
    expect(describeThrown(undefined).message).toContain('non-Error');
    expect(describeThrown({ a: 1 }).message).toContain('{"a":1}');
  });
});
