import { Agent, createServer, get, type Server } from 'http';
import type { AddressInfo } from 'net';
import { httpDrain } from './http-drain';

describe('httpDrain', () => {
  let server: Server;
  let agent: Agent;
  let release: Array<() => void>;

  const ask = (path: string) =>
    new Promise<{ status: number; connection?: string; body: string }>((resolve, reject) => {
      get({ port: (server.address() as AddressInfo).port, path, agent }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode!, connection: res.headers.connection, body }));
        res.on('error', reject);
      }).on('error', reject);
    });
  const openConnections = () => new Promise<number>((resolve) => server.getConnections((_e, n) => resolve(n)));
  const until = async (ready: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await ready()); i++) await new Promise((r) => setTimeout(r, 10));
  };

  beforeEach(() => {
    release = [];
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    server = createServer((req, res) => {
      if (req.url === '/slow') release.push(() => res.end('slow'));
      else if (req.url === '/begun') {
        res.write('be');
        release.push(() => res.end('gun'));
      } else res.end('ok');
    });
    server.keepAliveTimeout = 65_000;
  });
  afterEach(async () => {
    agent.destroy();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const listen = () => new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

  it('waits for a running request, whose answer ends the connection', async () => {
    const d = httpDrain(server);
    await listen();
    const slow = ask('/slow');
    await until(() => release.length === 1);
    let done = false;
    const drained = d.drain(5_000, 0).then((left) => ((done = true), left));
    await new Promise((r) => setTimeout(r, 120));
    expect(done).toBe(false);
    release[0]();
    await expect(slow).resolves.toMatchObject({ status: 200, body: 'slow', connection: 'close' });
    await expect(drained).resolves.toBe(0);
  });

  it('answers a request on a kept-open connection during the grace, and ends that connection', async () => {
    const d = httpDrain(server);
    await listen();
    await ask('/');
    const drained = d.drain(5_000, 300);
    await expect(ask('/')).resolves.toMatchObject({ status: 200, connection: 'close' });
    await expect(drained).resolves.toBe(0);
  });

  it('closes idle kept-open connections after the grace', async () => {
    const d = httpDrain(server);
    await listen();
    await expect(ask('/')).resolves.toMatchObject({ connection: 'keep-alive' });
    expect(await openConnections()).toBe(1);
    await expect(d.drain(5_000, 0)).resolves.toBe(0);
    await until(async () => (await openConnections()) === 0);
    expect(await openConnections()).toBe(0);
  });

  it('lets an answer that had begun finish', async () => {
    const d = httpDrain(server);
    await listen();
    const begun = ask('/begun');
    await until(() => release.length === 1);
    const drained = d.drain(5_000, 0);
    release[0]();
    await expect(begun).resolves.toMatchObject({ body: 'begun' });
    await expect(drained).resolves.toBe(0);
  });

  it('gives up after the limit and says how many still run', async () => {
    const d = httpDrain(server);
    await listen();
    const slow = ask('/slow');
    await until(() => release.length === 1);
    await expect(d.drain(100, 0)).resolves.toBe(1);
    release[0]();
    await slow;
  });
});
