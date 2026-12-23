import { Module, Provider, Type } from '@nestjs/common';
import { GUARDS_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { NestFactory, Reflector } from '@nestjs/core';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { MOBILE_CLIENT_HEADER } from './mobile-client';
import { MOBILE_CONTROLLERS } from './mobile.controllers';

/**
 * Empty stand-ins for everything the controllers and their guards inject. The description is read from
 * decorators only, so nothing is ever called; without them Nest could not build the module, and with the
 * real services this would need a database, Redis and Keycloak.
 */
export function standIns(controllers: Type[]): Provider[] {
  const guards = controllers.flatMap((controller) => [
    ...((Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as Type[]),
    ...Object.getOwnPropertyNames(controller.prototype)
      .filter((name) => name !== 'constructor')
      .flatMap((name) => (Reflect.getMetadata(GUARDS_METADATA, controller.prototype[name]) ?? []) as Type[]),
  ]);
  const injected = new Set<Type>(
    [...controllers, ...guards].flatMap((c) => (Reflect.getMetadata(PARAMTYPES_METADATA, c) ?? []) as Type[]),
  );
  injected.delete(Reflector);
  return [...injected].map((provide) => ({ provide, useValue: {} }));
}

@Module({ controllers: MOBILE_CONTROLLERS, providers: standIns(MOBILE_CONTROLLERS) })
class MobileContractModule {}

/** Object keys in alphabetical order, so the same API always gives the same file. Arrays keep their order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sorted(v)]),
  );
}

/** The OpenAPI description of the mobile surface. No route serves it; scripts/export-mobile-openapi.ts writes it to a file. */
export async function buildMobileOpenApi(): Promise<OpenAPIObject> {
  // Never listens and is never initialised.
  const app = await NestFactory.create(MobileContractModule, { logger: ['error'], abortOnError: false });
  app.setGlobalPrefix('api');
  const config = new DocumentBuilder()
    .setTitle('basefyio mobile API')
    .setDescription(
      [
        'The API of the basefyio mobile apps. Generated from apps/platform-api/src/modules/mobile; do not edit.',
        '',
        `Every request under /api/mobile/v1 carries \`${MOBILE_CLIENT_HEADER}: ios/1.0.0 (12)\` or \`android/1.0.0 (12)\`.`,
        'Without it the answer is 400 `client_header_required`; an app that is too old gets 426 `upgrade_required`.',
        '',
        'On 401, refresh once (POST /api/auth/refresh with `{ "refreshToken": "…" }`, store the refresh token that comes back) and repeat the request.',
        'Only a refresh answered 400 or 401 ends the session. A 429, a 5xx or a network failure never signs anyone out.',
      ].join('\n'),
    )
    // The contract's version, not the platform's: a platform release must not change this file.
    .setVersion('1')
    .addServer('https://api.basefyio.com')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Access token of the signed-in session.' }, 'session')
    .addApiKey({ type: 'apiKey', in: 'header', name: MOBILE_CLIENT_HEADER, description: 'App platform, version and build.' }, 'client')
    .build();
  const document = SwaggerModule.createDocument(app, config, {
    operationIdFactory: (_controller, method) => method,
  });
  return sorted(document) as OpenAPIObject;
}

export async function mobileOpenApiJson(): Promise<string> {
  return `${JSON.stringify(await buildMobileOpenApi(), null, 2)}\n`;
}
