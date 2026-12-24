import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ token: 'old', refresh: vi.fn() }));
vi.mock('@/lib/auth', async (original) => ({
  ...(await original<typeof import('@/lib/auth')>()),
  getAccessToken: () => auth.token,
  hasSession: () => true,
  refreshSession: auth.refresh,
}));

import { api } from '@/lib/api';

const file = new File(['x'], 'a.txt', { type: 'text/plain' });
const bearer = (init?: RequestInit) => new Headers(init?.headers).get('authorization');

/** An access token lasts five minutes; a download or upload from an idle tab meets a 401 first. */
describe('files after the access token has run out', () => {
  beforeEach(() => {
    auth.token = 'old';
    auth.refresh.mockReset().mockImplementation(async () => {
      auth.token = 'new';
      return { ok: true, tokens: { accessToken: 'new' } };
    });
  });

  const accept = () =>
    vi.fn(async (_url: string, init?: RequestInit) =>
      bearer(init) === 'Bearer new' ? Response.json({ ok: 1 }) : Response.json({ message: 'Unauthorized' }, { status: 401 }),
    );

  it.each<[string, () => Promise<unknown>]>([
    ['avatar', () => api.auth.uploadAvatar(file)],
    ['project ZIP import', () => api.projects.importFromExportZip({ file, nameMode: 'new', newProjectName: 'p' } as never)],
    ['export download', () => api.projects.downloadExport('p', 'j')],
    ['backup download', () => api.projects.downloadCloudBackup('p', 'k', 'auto')],
    ['feedback attachment', () => api.feedback.uploadAttachment(file)],
    ['storage upload', () => api.storage.upload('p', 'b', 'a.txt', file)],
    ['invoice', () => api.billing.downloadInvoicePdf('t', 'i')],
    ['console CSV', () => api.console.authUsersCsv()],
  ])('%s: refreshes once and goes on', async (_name, run) => {
    const fetchMock = accept();
    vi.stubGlobal('fetch', fetchMock);
    await run();
    expect(fetchMock.mock.calls.map(([, init]) => bearer(init))).toEqual(['Bearer old', 'Bearer new']);
    expect(auth.refresh).toHaveBeenCalledTimes(1);
  });

  it('a resumable upload survives a token that runs out between two chunks', async () => {
    const big = new File(['abcdef'], 'big.bin');
    const offsets: string[] = [];
    auth.token = 'old';
    let chunks = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        chunks++;
        if (chunks >= 2 && bearer(init) !== 'Bearer new') return Response.json({ message: 'Unauthorized' }, { status: 401 });
        const offset = Number(new Headers(init.headers).get('upload-offset'));
        offsets.push(String(offset));
        return Response.json({ offset: offset + 3 });
      }
      return Response.json(String(url).endsWith('/complete') ? { name: 'big.bin' } : { id: 's', offset: 0, size: 6, chunkSize: 3 });
    }));
    await api.storage.uploadResumable('p', 'b', 'big.bin', big);
    expect(offsets).toEqual(['0', '3']);
    expect(auth.refresh).toHaveBeenCalledTimes(1);
  });

  describe('a resumable upload on a bad connection', () => {
    const big = new File(['abcdef'], 'big.bin');
    const json = (v: unknown, status = 200) => Response.json(v, { status });
    /** `answer` handles the second chunk and the question where the server is; null means no connection. */
    const network = (answer: (method: string, n: number) => Response | null) => {
      const patches: string[] = [];
      let n = 0;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (String(url).endsWith('/complete')) return json({ name: 'big.bin' });
        if (method === 'POST') return json({ id: 's', offset: 0, size: 6, chunkSize: 3 });
        const offset = method === 'PATCH' ? Number(new Headers(init!.headers).get('upload-offset')) : 3;
        if (method === 'PATCH') patches.push(String(offset));
        if (offset === 0) return json({ offset: 3 });
        const res = answer(method, ++n);
        if (!res) throw new TypeError('Failed to fetch');
        return res;
      }));
      return patches;
    };
    const upload = async () => {
      vi.useFakeTimers();
      try {
        const done = api.storage.uploadResumable('p', 'b', 'big.bin', big).then((v) => v, (e: Error) => e);
        await vi.runAllTimersAsync();
        return await done;
      } finally {
        vi.useRealTimers();
      }
    };

    it('goes on from the same chunk when the connection is back', async () => {
      const patches = network((method, n) => (n <= 3 ? null : json({ offset: method === 'PATCH' ? 6 : 3 })));
      expect(await upload()).toEqual({ name: 'big.bin' });
      // The question where the server is gets asked again by itself, so one send of the chunk is enough.
      expect(patches).toEqual(['0', '3', '3']);
    });

    it('says that the server cannot be reached when it stays away', async () => {
      network(() => null);
      expect(((await upload()) as Error).message).toMatch(/Can't reach the server/);
    });

    it('stops at once when the server refuses', async () => {
      const patches = network(() => json({ message: 'Storage limit reached' }, 403));
      expect(((await upload()) as Error).message).toBe('Storage limit reached');
      expect(patches).toEqual(['0', '3']);
    });
  });

  it('an upload with a progress bar sends the file again with the new token', async () => {
    const sent: string[] = [];
    vi.stubGlobal('XMLHttpRequest', class {
      upload = {}; status = 0; responseText = ''; onload = () => {}; token = '';
      open() {}
      setRequestHeader(_n: string, v: string) { this.token = v; }
      abort() {}
      send() {
        sent.push(this.token);
        const ok = this.token === 'Bearer new';
        this.status = ok ? 201 : 401;
        this.responseText = JSON.stringify(ok ? { name: 'a.txt' } : { message: 'Unauthorized' });
        this.onload();
      }
    });
    expect(await api.storage.upload('p', 'b', 'a.txt', file, { onProgress: () => {} })).toEqual({ name: 'a.txt' });
    expect(sent).toEqual(['Bearer old', 'Bearer new']);
  });

  it('a refusal for another reason is shown as it is and does not refresh', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'File too large' }, { status: 413 })));
    await expect(api.storage.upload('p', 'b', 'a.txt', file)).rejects.toThrow('File too large');
    expect(auth.refresh).not.toHaveBeenCalled();
  });

  it('nobody is logged out when the refresh itself cannot be reached', async () => {
    auth.refresh.mockResolvedValue({ ok: false, rejected: false });
    vi.stubGlobal('fetch', accept());
    await expect(api.projects.downloadExport('p', 'j')).rejects.toThrow('Unauthorized');
    expect(auth.token).toBe('old');
  });

  it('no page sends the token with a plain fetch', () => {
    for (const f of ['components/storage-browser.tsx', 'app/dashboard/admin/seo/page.tsx']) {
      expect(readFileSync(`${process.cwd()}/${f}`, 'utf8')).not.toContain('getAccessToken');
    }
  });
});
