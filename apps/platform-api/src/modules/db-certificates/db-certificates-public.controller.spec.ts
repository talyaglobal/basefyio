jest.mock('./db-certificates.service', () => ({ DbCertificatesService: class {} }));

import { INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { DbCertificatesPublicController } from './db-certificates-public.controller';
import { DbCertificatesService } from './db-certificates.service';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';

describe('GET /api/public/projects/:id/database-ca.crt', () => {
  let app: INestApplication;
  const certs = {
    publicCaCertificate: jest.fn(async (id: string) => {
      if (id !== 'p1') throw new NotFoundException('Not found');
      return PEM;
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 300 }] })],
      controllers: [DbCertificatesPublicController],
      providers: [{ provide: DbCertificatesService, useValue: certs }, { provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(() => app.close());

  it('returns only the CA certificate, as a PEM download named like the connection string says', async () => {
    const res = await request(app.getHttpServer()).get('/api/public/projects/p1/database-ca.crt');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/x-pem-file/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="basefyio-ca.crt"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.text).toBe(PEM);
  });

  it('answers 404 for an unknown project, without a session', async () => {
    const res = await request(app.getHttpServer()).get('/api/public/projects/nope/database-ca.crt');
    expect(res.status).toBe(404);
  });

  it('is rate limited per client', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await request(app.getHttpServer()).get('/api/public/projects/p1/database-ca.crt')).status;
    expect(last).toBe(429);
  });
});
