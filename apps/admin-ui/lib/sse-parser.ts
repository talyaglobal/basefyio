/**
 * Incremental parser for a text/event-stream body (the WHATWG EventSource
 * format): feed it decoded chunks, it calls `emit` once per complete event.
 * Handles \n, \r\n and \r line endings split across chunks, comments
 * (heartbeats), multi-line data and the optional space after the colon.
 */
export function createSseParser(emit: (type: string, data: string) => void) {
  let buffer = '';
  let eventType = '';
  let data: string[] = [];

  const line = (text: string) => {
    if (text === '') {
      if (data.length) emit(eventType || 'message', data.join('\n'));
      eventType = '';
      data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon >= 0 ? text.slice(0, colon) : text;
    let value = colon >= 0 ? text.slice(colon + 1) : '';
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventType = value;
    else if (field === 'data') data.push(value);
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      for (;;) {
        const nl = buffer.search(/[\r\n]/);
        if (nl < 0) return;
        // A \r at the very end may be the first half of \r\n: wait for more.
        if (buffer[nl] === '\r' && nl === buffer.length - 1) return;
        const sep = buffer[nl] === '\r' && buffer[nl + 1] === '\n' ? 2 : 1;
        const text = buffer.slice(0, nl);
        buffer = buffer.slice(nl + sep);
        line(text);
      }
    },
  };
}
