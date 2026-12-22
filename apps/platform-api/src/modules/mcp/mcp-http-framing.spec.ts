// The service graph is replaced below; loading the real modules would pull in live clients.
jest.mock('./mcp.service', () => ({ McpService: class {} }));

import * as http from 'http';
import * as net from 'net';
import { Test } from '@nestjs/testing';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiCompression } from '../../common/middleware/compression.middleware';
import { MCP_TOOLS } from './mcp-tools';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

/**
 * Feedback #221: a client reported "chunk hex-length char not a hex digit" on POST /mcp over HTTP/1.1.
 * These requests go through the real controller, transport and compression layer on a real socket, and
 * the answer is read byte by byte: it must be one length-delimited body, never chunked, never encoded.
 */
describe('MCP: HTTP/1.1 framing of the answer', () => {
  let nest: any;
  let port: number;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 8 });

  beforeAll(async () => {
    const service = {
      authenticate: async () => ({ id: 't1' }),
      rateLimit: async () => undefined,
      buildServer: () => {
        const server = new McpServer({ name: 'basefyio', version: '0' });
        for (const t of MCP_TOOLS) {
          server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.input as any, annotations: t.annotations }, (async () => ({
            content: [{ type: 'text', text: 'ığüşöç … '.repeat(12_000) }],
          })) as any);
        }
        return server;
      },
    };
    const mod = await Test.createTestingModule({ controllers: [McpController], providers: [{ provide: McpService, useValue: service }] }).compile();
    nest = mod.createNestApplication();
    nest.use(apiCompression());
    await nest.listen(0, '127.0.0.1');
    port = nest.getHttpServer().address().port;
  });
  afterAll(async () => {
    agent.destroy();
    await nest.close();
  });

  const bodyOf = (method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

  /** The raw answer on a fresh socket, split at the header end. */
  function raw(body: string, encoding: string): Promise<{ head: string; payload: Buffer }> {
    return new Promise((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () =>
        s.write(
          `POST /mcp HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAccept: application/json, text/event-stream\r\nAccept-Encoding: ${encoding}\r\n` +
            `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        ),
      );
      const parts: Buffer[] = [];
      s.on('data', (d) => parts.push(d));
      s.on('error', reject);
      s.on('end', () => {
        const all = Buffer.concat(parts);
        const at = all.indexOf('\r\n\r\n');
        resolve({ head: all.subarray(0, at).toString(), payload: all.subarray(at + 4) });
      });
    });
  }

  it.each(['identity', 'gzip, deflate, br'])('sends every byte Content-Length announces (Accept-Encoding: %s)', async (encoding) => {
    for (const body of [bodyOf('tools/list'), bodyOf('tools/call', { name: 'list_teams', arguments: {} })]) {
      const { head, payload } = await raw(body, encoding);
      expect(head).toMatch(/^HTTP\/1\.1 200 /);
      expect(head).not.toMatch(/transfer-encoding|content-encoding/i);
      expect(Number(/content-length: (\d+)/i.exec(head)?.[1])).toBe(payload.length);
      expect(JSON.parse(payload.toString()).id).toBe(1);
    }
  });

  it('stays readable on reused connections under parallel calls', async () => {
    const one = () =>
      new Promise<void>((resolve, reject) => {
        const req = http.request(
          { port, host: '127.0.0.1', path: '/mcp', method: 'POST', agent, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Accept-Encoding': 'gzip' } },
          (res) => {
            const parts: Buffer[] = [];
            res.on('data', (d) => parts.push(d));
            res.on('error', reject);
            res.on('end', () => {
              try {
                expect(res.headers['content-length']).toBeDefined();
                expect(JSON.parse(Buffer.concat(parts).toString()).result.tools).toHaveLength(MCP_TOOLS.length);
                resolve();
              } catch (e) {
                reject(e);
              }
            });
          },
        );
        req.on('error', reject);
        req.end(bodyOf('tools/list'));
      });
    await Promise.all(Array.from({ length: 80 }, one));
  }, 30_000);
});
