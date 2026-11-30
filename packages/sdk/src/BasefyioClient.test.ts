import { describe, it, expect } from 'vitest';
import { createClient } from './index.js';

describe('createClient apiUrl', () => {
  it.each([
    ['https://api.example.com', 'https://api.example.com/api/realtime/v1/stream'],
    ['https://api.example.com/', 'https://api.example.com/api/realtime/v1/stream'],
    ['https://api.example.com/api', 'https://api.example.com/api/realtime/v1/stream'],
    ['https://api.example.com/api/', 'https://api.example.com/api/realtime/v1/stream'],
  ])('realtime stream for %s', (apiUrl, expected) => {
    const bf = createClient({ projectId: 'p', apiKey: 'k', apiUrl });
    expect(bf.realtime.buildStreamUrl({ channels: [] }, { keyInUrl: false, token: null })).toBe(expected + '?');
  });
});
