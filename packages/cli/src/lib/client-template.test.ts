import { describe, expect, it } from 'vitest';
import { generateClient } from './client-template.js';

describe('generated clients', () => {
  it.each(['typescript', 'javascript'])('%s configures the published SDK', (lang) => {
    const { content } = generateClient(lang, 'p-1')!;
    expect(content).toContain('projectId: "p-1"');
    expect(content).toContain('basefyio-js');
  });

  it('python sends the key in the apikey header and values as parameters', () => {
    const { content } = generateClient('python', 'p-1')!;
    expect(content).toContain('"apikey": key');
    expect(content).not.toContain('Bearer');
    expect(content).toContain('f"{_ident(column)} = ${len(params)}"');
  });

  it('knows no other language', () => {
    expect(generateClient('rust', 'p-1')).toBeNull();
  });
});
