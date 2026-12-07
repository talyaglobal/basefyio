import { BatchedInsertBuffer, FALLBACK_GIVE_UP } from './batched-insert-buffer';

type Row = { n: number };

function make(over: Partial<ConstructorParameters<typeof BatchedInsertBuffer<Row>>[0]> = {}) {
  const many: Row[][] = [];
  const one: Row[] = [];
  const warn = jest.fn();
  const buffer = new BatchedInsertBuffer<Row>({
    name: 'test',
    maxRows: 3,
    flushIntervalMs: 1_000,
    maxBuffered: 10,
    insertMany: async (rows) => {
      many.push([...rows]);
    },
    insertOne: async (row) => {
      one.push(row);
    },
    logger: { warn },
    ...over,
  });
  return { buffer, many, one, warn };
}

const tick = () => new Promise((r) => setImmediate(r));

afterEach(() => {
  jest.useRealTimers();
});

describe('BatchedInsertBuffer', () => {
  it('flushes as soon as maxRows rows are waiting, as one insert', async () => {
    const { buffer, many } = make();
    buffer.add({ n: 1 });
    buffer.add({ n: 2 });
    await tick();
    expect(many).toHaveLength(0);
    buffer.add({ n: 3 });
    await tick();
    await buffer.flush();
    expect(many).toEqual([[{ n: 1 }, { n: 2 }, { n: 3 }]]);
    expect(buffer.stats()).toMatchObject({ written: 3, batches: 1, buffered: 0 });
  });

  it('flushes on the timer when fewer than maxRows are waiting', async () => {
    jest.useFakeTimers();
    const { buffer, many } = make();
    buffer.start();
    buffer.add({ n: 1 });
    expect(many).toHaveLength(0);
    jest.advanceTimersByTime(1_000);
    jest.useRealTimers();
    await tick();
    await buffer.flush();
    expect(many).toEqual([[{ n: 1 }]]);
    await buffer.close(100);
  });

  it('writes a large backlog in chunks of maxRows, keeping order', async () => {
    const { buffer, many } = make({ maxBuffered: 100 });
    for (let n = 1; n <= 7; n++) buffer.add({ n });
    await buffer.flush();
    await tick();
    await buffer.flush();
    expect(many.flat().map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(many.every((b) => b.length <= 3)).toBe(true);
  });

  it('drains everything on close (graceful shutdown) and writes later rows directly', async () => {
    const { buffer, many, one } = make({ maxRows: 50, maxBuffered: 100 });
    buffer.start();
    buffer.add({ n: 1 });
    buffer.add({ n: 2 });
    const left = await buffer.close(1_000);
    expect(left).toBe(0);
    expect(many).toEqual([[{ n: 1 }, { n: 2 }]]);

    buffer.add({ n: 3 });
    await tick();
    await tick();
    expect(one).toEqual([{ n: 3 }]);
    expect(buffer.stats().written).toBe(3);
  });

  it('close gives up after its timeout when the database hangs', async () => {
    const { buffer } = make({ insertMany: () => new Promise(() => undefined), maxRows: 50, maxBuffered: 100 });
    buffer.add({ n: 1 });
    const started = Date.now();
    await buffer.close(50);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('drops the oldest rows past maxBuffered, counts them and warns once', async () => {
    const { buffer, many, warn } = make({ maxRows: 5, maxBuffered: 5, insertMany: () => new Promise(() => undefined) });
    // A flush that never finishes: everything after it piles up in the buffer.
    for (let n = 1; n <= 5; n++) buffer.add({ n });
    await tick();
    for (let n = 6; n <= 12; n++) buffer.add({ n });
    const stats = buffer.stats();
    expect(stats.buffered).toBe(5);
    expect(stats.droppedOverflow).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/buffer full/);
    expect(many).toHaveLength(0);
  });

  it('falls back to row-by-row inserts when a batch fails, keeping the good rows', async () => {
    const one: Row[] = [];
    const { buffer } = make({
      insertMany: async () => {
        throw new Error('violates foreign key');
      },
      insertOne: async (row) => {
        if (row.n === 2) throw new Error('bad row');
        one.push(row);
      },
    });
    buffer.add({ n: 1 });
    buffer.add({ n: 2 });
    buffer.add({ n: 3 });
    await tick();
    await buffer.flush();
    expect(one).toEqual([{ n: 1 }, { n: 3 }]);
    expect(buffer.stats()).toMatchObject({ failedBatches: 1, fallbackRows: 2, droppedFailed: 1, written: 2 });
  });

  it('stops the row-by-row fallback when the database is down, and counts the rest as dropped', async () => {
    const insertOne = jest.fn(async () => {
      throw new Error('connection refused');
    });
    const { buffer } = make({
      maxRows: 10,
      maxBuffered: 20,
      insertMany: async () => {
        throw new Error('connection refused');
      },
      insertOne,
    });
    for (let n = 1; n <= 10; n++) buffer.add({ n });
    await tick();
    await buffer.flush();
    expect(insertOne).toHaveBeenCalledTimes(FALLBACK_GIVE_UP);
    expect(buffer.stats()).toMatchObject({ droppedFailed: 10, written: 0, buffered: 0 });
  });

  it('never throws from add, even when the writer throws synchronously', async () => {
    const { buffer } = make({
      insertMany: () => {
        throw new Error('sync');
      },
      insertOne: () => {
        throw new Error('sync');
      },
    });
    expect(() => {
      for (let n = 1; n <= 4; n++) buffer.add({ n });
    }).not.toThrow();
    await tick();
    await buffer.flush();
  });

  it('refuses a configuration it cannot honour', () => {
    expect(() => make({ maxRows: 0 })).toThrow();
    expect(() => make({ maxRows: 10, maxBuffered: 5 })).toThrow();
  });
});
