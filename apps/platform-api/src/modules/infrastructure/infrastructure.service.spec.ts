import { InfrastructureService } from './infrastructure.service';

/**
 * The Engine API is reached through the docker-proxy sidecar in the default
 * deployment. These run the service against a fake client to pin down the
 * calls it makes (the proxy allow-list is derived from them) and how it
 * behaves when the proxy is late or refuses a call.
 */

function httpError(statusCode: number, message = `HTTP ${statusCode}`) {
  return Object.assign(new Error(message), { statusCode });
}

function fakeDocker() {
  const containers = new Map<string, any>();
  const container = (name: string) => {
    if (!containers.has(name)) {
      containers.set(name, {
        inspect: jest.fn(async () => ({ State: { Status: 'running', Health: { Status: 'healthy' } } })),
        start: jest.fn(async () => undefined),
        stop: jest.fn(async () => undefined),
        remove: jest.fn(async () => undefined),
      });
    }
    return containers.get(name);
  };
  const volume = { remove: jest.fn(async () => undefined) };
  return {
    containers,
    container,
    volume,
    client: {
      ping: jest.fn(async () => 'OK'),
      createVolume: jest.fn(async () => ({})),
      createContainer: jest.fn(async (opts: any) => container(opts.name)),
      getContainer: jest.fn((name: string) => container(name)),
      getVolume: jest.fn(() => volume),
    },
  };
}

function makeService(docker: any, prisma: any = {}, env: Record<string, any> = {}) {
  const values: Record<string, any> = {
    'docker.host': 'tcp://docker-proxy:2375',
    'docker.socketPath': '/var/run/docker.sock',
    'docker.network': 'kolaybase_internal',
    'docker.pgImage': 'pg-image',
    'docker.minioImage': 'minio-image',
    'docker.labelPrefix': 'com.kolaybase',
    ...env,
  };
  const config = { get: (k: string) => values[k] } as any;
  const seen: any[] = [];
  class TestService extends InfrastructureService {
    protected retryDelayMs = 1;
    protected createClient(conn: any): any {
      seen.push(conn);
      return docker;
    }
  }
  const prismaDefaults = {
    projectInfrastructure: { findMany: jest.fn(async () => []), update: jest.fn(async () => ({})) },
    teamInfrastructure: { findMany: jest.fn(async () => []), update: jest.fn(async () => ({})), upsert: jest.fn() },
  };
  const svc = new TestService(config, { ...prismaDefaults, ...prisma } as any);
  return { svc, seen, prisma: { ...prismaDefaults, ...prisma } };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

describe('InfrastructureService against a fake Engine API', () => {
  it('connects through the proxy address from DOCKER_HOST', async () => {
    const d = fakeDocker();
    const { svc, seen } = makeService(d.client);
    await svc.onModuleInit();
    expect(seen[0]).toEqual({ kind: 'tcp', protocol: 'http', host: 'docker-proxy', port: 2375 });
    expect(svc.isEnabled()).toBe(true);
  });

  it('still uses a mounted socket when DOCKER_HOST is empty (self-host without the proxy)', async () => {
    const d = fakeDocker();
    const { svc, seen } = makeService(d.client, {}, { 'docker.host': '' });
    await svc.onModuleInit();
    expect(seen[0]).toEqual({ kind: 'socket', socketPath: '/var/run/docker.sock' });
  });

  it('retries in the background when the proxy is not up yet, instead of staying disabled', async () => {
    const d = fakeDocker();
    d.client.ping
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const { svc } = makeService(d.client);
    await svc.onModuleInit();
    expect(svc.isEnabled()).toBe(false);
    for (let i = 0; i < 20 && !svc.isEnabled(); i++) await flush();
    expect(svc.isEnabled()).toBe(true);
    expect(d.client.ping).toHaveBeenCalledTimes(3);
  });

  it('reads only a 404 as a missing container; a proxy refusal is "unknown"', async () => {
    const d = fakeDocker();
    const { svc } = makeService(d.client);
    await svc.onModuleInit();
    d.container('gone').inspect.mockRejectedValueOnce(httpError(404, 'no such container'));
    d.container('denied').inspect.mockRejectedValueOnce(httpError(403, 'Request forbidden by administrative rules'));
    expect(await svc.getContainerStatus('gone')).toBe('not_found');
    expect(await svc.getContainerStatus('denied')).toBe('unknown');
  });

  it('never marks a dedicated database FAILED because the proxy refused to inspect it', async () => {
    const d = fakeDocker();
    d.container('bf-pg-a').inspect.mockRejectedValue(httpError(403));
    d.container('bf-pg-b').inspect.mockRejectedValue(httpError(404));
    const projectInfrastructure = {
      findMany: jest.fn(async () => [
        { id: 'a', pgContainerName: 'bf-pg-a' },
        { id: 'b', pgContainerName: 'bf-pg-b' },
      ]),
      update: jest.fn(async () => ({})),
    };
    const { svc } = makeService(d.client, { projectInfrastructure });
    await svc.onModuleInit();
    expect(projectInfrastructure.update).toHaveBeenCalledTimes(1);
    expect(projectInfrastructure.update).toHaveBeenCalledWith({ where: { id: 'b' }, data: { status: 'FAILED' } });
  });

  it('restarts an exited dedicated container at boot (containers/{id}/start)', async () => {
    const d = fakeDocker();
    d.container('bf-pg-x').inspect.mockResolvedValue({ State: { Status: 'exited' } });
    const projectInfrastructure = {
      findMany: jest.fn(async () => [{ id: 'x', pgContainerName: 'bf-pg-x' }]),
      update: jest.fn(async () => ({})),
    };
    const { svc } = makeService(d.client, { projectInfrastructure });
    await svc.onModuleInit();
    expect(d.container('bf-pg-x').start).toHaveBeenCalled();
    expect(projectInfrastructure.update).not.toHaveBeenCalled();
  });

  it('provisions a dedicated Postgres with volumes + containers calls only, on the configured network', async () => {
    const d = fakeDocker();
    const { svc } = makeService(d.client);
    await svc.onModuleInit();
    const out = await svc.provisionPostgres({ projectId: 'p1', projectSlug: 'demo', memoryMb: 256, cpuMillis: 500 });
    expect(d.client.createVolume).toHaveBeenCalledWith(expect.objectContaining({ Name: 'bf-pg-demo-data' }));
    const opts = d.client.createContainer.mock.calls[0][0];
    expect(opts).toMatchObject({ name: 'bf-pg-demo', Image: 'pg-image' });
    expect(opts.HostConfig).toMatchObject({ NetworkMode: 'kolaybase_internal', Binds: ['bf-pg-demo-data:/var/lib/postgresql/data'] });
    // Nothing the proxy should never allow: no privileged mode, no host paths.
    expect(opts.HostConfig.Privileged).toBeUndefined();
    expect(opts.HostConfig.Binds.every((b: string) => !b.startsWith('/'))).toBe(true);
    expect(d.container('bf-pg-demo').start).toHaveBeenCalled();
    expect(out).toMatchObject({ host: 'bf-pg-demo', port: 5432, containerName: 'bf-pg-demo' });
  });

  it('removes the container and the volume it created when provisioning fails, then reports the failure', async () => {
    const d = fakeDocker();
    const { svc } = makeService(d.client);
    await svc.onModuleInit();
    d.container('bf-pg-demo').start.mockRejectedValueOnce(new Error('no space left on device'));
    await expect(
      svc.provisionPostgres({ projectId: 'p1', projectSlug: 'demo', memoryMb: 256, cpuMillis: 500 }),
    ).rejects.toThrow('no space left on device');
    expect(d.container('bf-pg-demo').remove).toHaveBeenCalled();
    expect(d.client.getVolume).toHaveBeenCalledWith('bf-pg-demo-data');
    expect(d.volume.remove).toHaveBeenCalled();
  });

  it('discards a container and its volume (containers stop/delete, volumes delete)', async () => {
    const d = fakeDocker();
    const { svc } = makeService(d.client);
    await svc.onModuleInit();
    await svc.discardPostgresContainer('bf-pg-demo', 'bf-pg-demo-data');
    expect(d.container('bf-pg-demo').stop).toHaveBeenCalled();
    expect(d.container('bf-pg-demo').remove).toHaveBeenCalled();
    expect(d.client.getVolume).toHaveBeenCalledWith('bf-pg-demo-data');
    expect(d.volume.remove).toHaveBeenCalled();
  });
});

describe('InfrastructureService driver selection (DEDICATED_DB_DRIVER)', () => {
  const prev = process.env.DEDICATED_DB_DRIVER;
  afterEach(() => {
    if (prev === undefined) delete process.env.DEDICATED_DB_DRIVER;
    else process.env.DEDICATED_DB_DRIVER = prev;
  });

  it('docker by default: provisioning and discarding go to the Engine API, never to the compute queue', async () => {
    delete process.env.DEDICATED_DB_DRIVER;
    const d = fakeDocker();
    const { svc } = makeService(d.client, {}, { 'docker.dedicatedDbEnabled': true });
    const jobs = { enqueue: jest.fn() };
    (svc as any).computeJobs = jobs;
    await svc.onModuleInit();
    expect(svc.driver().name).toBe('docker');
    expect(svc.isDedicatedDbEnabled()).toBe(true);
    await svc.provisionPostgres({ projectId: 'p1', projectSlug: 'demo', memoryMb: 256, cpuMillis: 500, tier: 'micro' });
    await svc.discardPostgresContainer('bf-pg-demo', 'bf-pg-demo-data');
    expect(d.client.createContainer).toHaveBeenCalledTimes(1);
    expect(d.volume.remove).toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it('kubernetes: capacity is DEDICATED_DB_ENABLED alone, and provisioning queues a job instead of calling Docker', async () => {
    process.env.DEDICATED_DB_DRIVER = 'kubernetes';
    const d = fakeDocker();
    const { svc } = makeService(d.client, {}, { 'docker.dedicatedDbEnabled': true });
    const jobs = {
      enqueue: jest.fn(async () => ({ id: 'j1' })),
      waitFor: jest.fn(async () => ({ id: 'j1', status: 'succeeded', result: { host: 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc', port: 5432, adminUser: 'postgres', containerName: 'p-0f1e2d3c4b5a', volumeName: 'p-0f1e2d3c4b5a-1' } })),
      takeSecret: jest.fn(async () => 'pw'),
    };
    (svc as any).computeJobs = jobs;
    expect(svc.isDedicatedDbEnabled()).toBe(true);
    const out = await svc.provisionPostgres({ projectId: '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', projectSlug: 'demo', memoryMb: 512, cpuMillis: 250, tier: 'micro' });
    expect(out).toEqual({
      host: 'p-0f1e2d3c4b5a-rw.basefyio-compute.svc',
      port: 5432,
      adminUser: 'postgres',
      adminPassword: 'pw',
      containerName: 'p-0f1e2d3c4b5a',
      volumeName: 'p-0f1e2d3c4b5a-1',
    });
    expect(jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'provision', clusterName: 'p-0f1e2d3c4b5a', payload: { tier: 'micro' } }),
    );
    expect(d.client.createContainer).not.toHaveBeenCalled();
  });

  it('kubernetes: boot reconciliation never reads a cluster as a missing container', async () => {
    process.env.DEDICATED_DB_DRIVER = 'kubernetes';
    const d = fakeDocker();
    d.container('p-0f1e2d3c4b5a').inspect.mockRejectedValue(httpError(404));
    const projectInfrastructure = {
      findMany: jest.fn(async () => [{ id: 'k', pgContainerName: 'p-0f1e2d3c4b5a' }]),
      update: jest.fn(async () => ({})),
    };
    const { svc } = makeService(d.client, { projectInfrastructure });
    await svc.onModuleInit();
    expect(projectInfrastructure.update).not.toHaveBeenCalled();
  });

  it('records the host the driver answered, the container name when there is none', async () => {
    const upsert = jest.fn(async () => ({}));
    const { svc } = makeService(fakeDocker().client, { projectInfrastructure: { findMany: jest.fn(async () => []), upsert } });
    const base = { projectId: 'p1', containerName: 'c', volumeName: 'v', adminUser: 'postgres', adminPassword: 'x', memoryMb: 512, cpuMillis: 250 };
    await svc.recordPostgresInfrastructure(base);
    await svc.recordPostgresInfrastructure({ ...base, host: 'c-rw.ns.svc' });
    expect((upsert.mock.calls as any[])[0][0].create.pgContainerHost).toBe('c');
    expect((upsert.mock.calls as any[])[1][0].create.pgContainerHost).toBe('c-rw.ns.svc');
  });
});
