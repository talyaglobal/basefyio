/**
 * The mobile surface over HTTP for the specs in src/modules/mobile: real controllers, guards, validation, error
 * filter, rate limiter and JWT strategy (tokens signed by a throwaway realm key served from a local key set);
 * only what sits behind the services is fake.
 */
import 'reflect-metadata';
import { generateKeyPairSync } from 'crypto';
import { createServer, Server } from 'http';
import type { AddressInfo } from 'net';
import { INestApplication, Provider, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as jwt from 'jsonwebtoken';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { ProxyThrottlerGuard } from '../src/common/guards/proxy-throttler.guard';
import { CodedValidationPipe } from '../src/common/pipes/coded-validation.pipe';
import { RedisThrottlerStorage } from '../src/common/throttling/redis-throttler-storage';
import { JwtStrategy } from '../src/modules/auth/strategies/jwt.strategy';
import { MobileSettings } from '../src/modules/mobile/mobile-settings.service';
import { PrismaService } from '../src/prisma/prisma.service';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

export const IOS = 'ios/1.2.0 (12)';

export function accessToken(sub: string, opts: { forged?: boolean; expired?: boolean; sid?: string } = {}): string {
  return jwt.sign(
    { sub, email: `${sub}@example.test`, email_verified: true, typ: 'Bearer', sid: opts.sid ?? `sid-${sub}` },
    opts.forged ? strangerKey : privateKey,
    { algorithm: 'RS256', keyid: 'k1', expiresIn: opts.expired ? -60 : 600 },
  );
}

export interface Harness {
  app: INestApplication;
  config: Record<string, unknown>;
  close(): Promise<void>;
}

export async function mobileApp(opts: {
  controllers: Type[];
  providers: Provider[];
  /** The user rows JwtStrategy and the services look up. */
  prisma?: Record<string, any>;
  config?: Record<string, unknown>;
  /** Requests a minute per bucket. */
  limit?: number;
}): Promise<Harness> {
  const jwks: Server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] }));
  });
  await new Promise<void>((resolve) => jwks.listen(0, resolve));
  const config: Record<string, unknown> = {
    'keycloak.url': `http://127.0.0.1:${(jwks.address() as AddressInfo).port}`,
    'mobile.apiEnabled': true,
    'mobile.minVersionIos': '0.0.0',
    'mobile.minVersionAndroid': '0.0.0',
    ...opts.config,
  };
  const prisma = { user: { findUnique: jest.fn(async () => ({ id: 'known' })) }, ...opts.prisma };
  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      ThrottlerModule.forRoot({
        throttlers: [{ ttl: 60_000, limit: opts.limit ?? 300 }],
        // The platform's own storage: it decides what is refused. Without Redis it counts in memory.
        storage: new RedisThrottlerStorage({ getClient: () => ({ eval: () => Promise.reject(new Error('no Redis')) }) } as any),
      }),
    ],
    controllers: opts.controllers,
    providers: [
      { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
      { provide: PrismaService, useValue: prisma },
      { provide: APP_GUARD, useClass: ProxyThrottlerGuard },
      JwtStrategy,
      MobileSettings,
      ...opts.providers,
    ],
  }).compile();
  // As main.ts sets the API up.
  const app = moduleRef.createNestApplication();
  (app as any).set('trust proxy', 1);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new CodedValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  return {
    app,
    config,
    close: async () => {
      await app.close();
      await new Promise((resolve) => jwks.close(resolve));
    },
  };
}
