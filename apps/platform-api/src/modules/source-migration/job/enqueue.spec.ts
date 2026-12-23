import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { enqueueMigration } from './enqueue';

describe('enqueueMigration', () => {
  beforeAll(() => void jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterAll(() => void jest.restoreAllMocks());

  const down = { add: jest.fn().mockRejectedValue(new Error('connection is closed')) } as any;

  it('answers the queued job and keeps the project', async () => {
    const add = jest.fn().mockResolvedValue({ id: '7' });
    const discard = jest.fn();
    await expect(enqueueMigration({ add } as any, 'job', { a: 1 }, discard)).resolves.toEqual({ id: '7' });
    expect(add).toHaveBeenCalledWith('job', { a: 1 }, { attempts: 1, removeOnComplete: { age: 3600 }, removeOnFail: { age: 7200 } });
    expect(discard).not.toHaveBeenCalled();
  });

  it('removes the new project when the queue does not take the job', async () => {
    const discard = jest.fn().mockResolvedValue(undefined);
    await expect(enqueueMigration(down, 'job', {}, discard)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('answers the same when the project cannot be removed, or there is none to remove', async () => {
    await expect(enqueueMigration(down, 'job', {}, () => Promise.reject(new Error('x')))).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(enqueueMigration(down, 'job', {})).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
