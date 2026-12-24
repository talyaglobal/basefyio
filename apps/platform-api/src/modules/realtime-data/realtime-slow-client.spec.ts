import { createServer, type Server, type ServerResponse } from 'http';
import { connect, type AddressInfo, type Socket } from 'net';
import { MAX_QUEUED_BYTES, RealtimeDataService, STALL_BYTES, STALL_MS } from './realtime-data.service';
import type { FanoutMessage } from './realtime-data.types';

/** A client that stops reading must not fill the API's memory; one that reads must never be cut off. */
function build() {
  let deliverer: ((m: FanoutMessage) => void) | null = null;
  const fanout = {
    setLocalDeliverer: (fn: any) => (deliverer = fn),
    onLocalSubscriberAdded: jest.fn(),
    onLocalSubscriberRemoved: jest.fn(),
  } as any;
  const presence = { join: jest.fn(), heartbeat: jest.fn().mockResolvedValue(undefined), leave: jest.fn().mockResolvedValue(undefined) } as any;
  const svc = new RealtimeDataService({} as any, fanout, {} as any, presence);
  const broadcast = (payload: string) =>
    deliverer!({ v: 1, origin: 'other', kind: 'broadcast', projectId: 'p1', channel: 'broadcast:room', event: { eventId: 'e', payload } } as any);
  return { svc, broadcast, fanout };
}

describe('a realtime subscriber that does not read', () => {
  const fake = (queued: number) => ({ write: jest.fn(), end: jest.fn(), destroy: jest.fn(), writableLength: queued }) as any;
  let now = 1_000_000;
  beforeEach(() => jest.spyOn(Date, 'now').mockImplementation(() => now));
  afterEach(() => jest.restoreAllMocks());

  it('is closed once its queue has stayed long for the stall time, on an event or on the heartbeat', () => {
    for (const trigger of ['event', 'heartbeat'] as const) {
      const { svc, broadcast, fanout } = build();
      const res = fake(STALL_BYTES + 1);
      const id = svc.subscribe('p1', ['broadcast:room'], res);
      const fire = () => (trigger === 'event' ? broadcast('x') : svc.heartbeat(id));
      fire();
      now += STALL_MS - 1;
      fire();
      expect(res.destroy).not.toHaveBeenCalled();
      const written = res.write.mock.calls.length;
      now += 1;
      fire();
      expect(res.destroy).toHaveBeenCalledTimes(1);
      expect(res.write.mock.calls).toHaveLength(written);
      expect(svc.getSubscriber(id)).toBeUndefined();
      expect(fanout.onLocalSubscriberRemoved).toHaveBeenCalledWith('p1');
    }
  });

  it('stays connected when the queue drains in between', () => {
    const { svc, broadcast } = build();
    const res = fake(STALL_BYTES + 1);
    const id = svc.subscribe('p1', ['broadcast:room'], res);
    broadcast('x');
    now += STALL_MS - 1;
    res.writableLength = 10;
    broadcast('x');
    res.writableLength = STALL_BYTES + 1;
    now += STALL_MS - 1;
    broadcast('x');
    expect(res.destroy).not.toHaveBeenCalled();
    expect(svc.getSubscriber(id)).toBeDefined();
  });
});

describe('over a real connection', () => {
  let server: Server;
  let client: Socket;
  let res: ServerResponse;
  let port = 0;

  beforeEach(async () => {
    const opened = new Promise<void>((resolve) => {
      server = createServer((_req, r) => {
        res = r;
        r.writeHead(200, { 'content-type': 'text/event-stream' });
        r.flushHeaders();
        resolve();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    client = connect(port, '127.0.0.1');
    client.on('error', () => undefined);
    client.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
    await opened;
  });
  afterEach(async () => {
    client.destroy();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const mb = 'x'.repeat(1024 * 1024);
  const tick = () => new Promise((r) => setTimeout(r, 2));

  it('what waits for a client that does not read is bounded', async () => {
    client.pause();
    const { svc, broadcast } = build();
    const id = svc.subscribe('p1', ['broadcast:room'], res as any);
    let most = 0;
    for (let i = 0; i < 80 && svc.getSubscriber(id); i++) {
      broadcast(mb);
      most = Math.max(most, res.writableLength);
      await tick();
    }
    expect(svc.getSubscriber(id)).toBeUndefined();
    expect(res.destroyed).toBe(true);
    expect(most).toBeLessThan(MAX_QUEUED_BYTES + 2 * mb.length);
  });

  it('a client that reads receives everything', async () => {
    let received = 0;
    client.on('data', (d) => (received += d.length));
    const { svc, broadcast } = build();
    const id = svc.subscribe('p1', ['broadcast:room'], res as any);
    for (let i = 0; i < 80; i++) {
      broadcast(mb);
      while (res.writableLength > STALL_BYTES) await tick();
    }
    for (let i = 0; i < 500 && received < 80 * mb.length; i++) await tick();
    expect(svc.getSubscriber(id)).toBeDefined();
    expect(received).toBeGreaterThan(80 * mb.length);
  });
});
