/** Starter templates for a new function, plain data: every template has `index.ts` at its root. */
import { starterSource } from './functions';

export interface FunctionTemplateFile {
  path: string;
  content: string;
}

export interface FunctionTemplate {
  id: string;
  title: string;
  description: string;
  files: FunctionTemplateFile[];
}

const webhook = `// Set this function's access to "public": the sender is not a project user, the signature is the check.
// Add a secret named WEBHOOK_SECRET in the Secrets tab. The header name and hex format below are examples.
const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(req: Request, env: Record<string, string>) {
    const secret = env.WEBHOOK_SECRET ?? Deno.env.get('WEBHOOK_SECRET');
    if (!secret) return new Response('WEBHOOK_SECRET is not set', { status: 500 });

    const raw = await req.text(); // verify the exact bytes that were signed, not re-serialised JSON
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expected = toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(raw)));
    const received = (req.headers.get('x-signature') ?? '').replace(/^sha256=/, '');

    if (!safeEqual(expected, received)) return new Response('Invalid signature', { status: 401 });

    const event = JSON.parse(raw);
    console.log('webhook accepted', event?.type);
    return Response.json({ received: true });
  },
};
`;

const scheduled = `// Runs on a schedule: add one in the Schedules tab. The scheduler calls POST with "x-bf-trigger: cron".
export default {
  async fetch(req: Request) {
    if (req.method !== 'POST' || req.headers.get('x-bf-trigger') !== 'cron') {
      return new Response('This function only runs from a schedule', { status: 405 });
    }
    const payload = await req.json().catch(() => ({}));
    console.log('scheduled run', JSON.stringify(payload));
    // ... do the work here
    return Response.json({ ok: true, ranAt: new Date().toISOString() });
  },
};
`;

const dbQuery = `// Reads rows with the service key, which bypasses row-level security: keep this function's access on
// "Project key" or "Signed-in user" and never return more than the caller may see.
// BASEFYIO_URL and BASEFYIO_SERVICE_ROLE_KEY are injected into every function.
export default {
  async fetch(_req: Request, env: Record<string, string>) {
    const base = env.BASEFYIO_URL ?? Deno.env.get('BASEFYIO_URL');
    const key = env.BASEFYIO_SERVICE_ROLE_KEY ?? Deno.env.get('BASEFYIO_SERVICE_ROLE_KEY');
    const res = await fetch(\`\${base}/rest/v1/todos?select=*&limit=10\`, {
      headers: { apikey: key!, Authorization: \`Bearer \${key}\` },
    });
    if (!res.ok) return new Response(await res.text(), { status: 502 });
    return Response.json(await res.json());
  },
};
`;

const sse = `// Streams one event per second as server-sent events.
export default {
  async fetch(req: Request) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        for (let i = 1; i <= 5; i++) {
          controller.enqueue(encoder.encode(\`data: \${JSON.stringify({ tick: i })}\\n\\n\`));
          await new Promise((r) => setTimeout(r, 1000));
        }
        controller.close();
      },
      cancel() {
        // the caller went away
      },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    });
  },
};
`;

const sharedIndex = `import { greet } from './lib/greet.ts';

export default {
  async fetch(req: Request) {
    const { name = 'world' } = await req.json().catch(() => ({}));
    return Response.json({ message: greet(name) });
  },
};
`;

const sharedGreet = `export function greet(name: string): string {
  return \`Hello \${name}!\`;
}
`;

export const FUNCTION_TEMPLATES: FunctionTemplate[] = [
  { id: 'hello', title: 'Hello', description: 'Answers with a greeting. The smallest working function.', files: [{ path: 'index.ts', content: starterSource() }] },
  { id: 'webhook', title: 'Webhook with signature check', description: 'Verifies an HMAC-SHA256 signature on the raw body and answers 401 on mismatch.', files: [{ path: 'index.ts', content: webhook }] },
  { id: 'scheduled', title: 'Scheduled job', description: 'A handler for schedule calls (x-bf-trigger: cron) that reads a JSON payload.', files: [{ path: 'index.ts', content: scheduled }] },
  { id: 'db-query', title: 'Database query with the service key', description: 'Reads rows through the REST API with the injected service key.', files: [{ path: 'index.ts', content: dbQuery }] },
  { id: 'sse', title: 'Streaming response (server-sent events)', description: 'Sends events one by one with a ReadableStream.', files: [{ path: 'index.ts', content: sse }] },
  { id: 'shared', title: 'Shared code', description: 'Two files: index.ts imports a helper from lib/greet.ts.', files: [{ path: 'index.ts', content: sharedIndex }, { path: 'lib/greet.ts', content: sharedGreet }] },
];

export function getTemplate(id: string): FunctionTemplate {
  return FUNCTION_TEMPLATES.find((t) => t.id === id) ?? FUNCTION_TEMPLATES[0];
}
