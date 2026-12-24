import { describe, expect, it } from 'vitest';
import { nonJsonErrorMessage, SERVICE_UNAVAILABLE_MESSAGE, STILL_WORKING_MESSAGE } from '../network-error';

describe('nonJsonErrorMessage', () => {
  it('never turns an HTML gateway page into message text', () => {
    const html = '<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>';
    expect(nonJsonErrorMessage(502, html, 'text/html')).toBe(SERVICE_UNAVAILABLE_MESSAGE);
    expect(nonJsonErrorMessage(400, html, null)).toBe(SERVICE_UNAVAILABLE_MESSAGE);
    expect(nonJsonErrorMessage(404, 'plain', 'text/html; charset=utf-8')).toBe(SERVICE_UNAVAILABLE_MESSAGE);
  });

  it('treats any non-JSON 5xx body as an outage', () => {
    expect(nonJsonErrorMessage(503, 'upstream connect error or disconnect/reset before headers', 'text/plain')).toBe(SERVICE_UNAVAILABLE_MESSAGE);
  });

  it('keeps a short plain-text client error', () => {
    expect(nonJsonErrorMessage(413, 'Payload too large', 'text/plain')).toBe('Payload too large');
    expect(nonJsonErrorMessage(400, 'x'.repeat(300), 'text/plain')).toHaveLength(200);
  });

  it('says that the work may go on when a gateway stopped waiting', () => {
    expect(nonJsonErrorMessage(504, '<html>', 'text/html')).toBe(STILL_WORKING_MESSAGE);
    expect(nonJsonErrorMessage(524, 'error code: 524', 'text/plain')).toBe(STILL_WORKING_MESSAGE);
  });
});
