import { describe, expect, it } from 'vitest';
import { MCP_READ_ONLY_SCOPES, MCP_TOOL_SCOPES } from '@/components/mcp-setup';

describe('MCP token presets', () => {
  it('offer the Functions read tools to the read-only preset and nothing that writes', () => {
    expect(MCP_READ_ONLY_SCOPES).toContain('functions:read');
    expect(MCP_READ_ONLY_SCOPES.some((s) => s.endsWith(':write') || s.endsWith(':run'))).toBe(false);
  });

  it('offer the log tool to both presets', () => {
    expect(MCP_READ_ONLY_SCOPES).toContain('logs:read');
    expect(MCP_TOOL_SCOPES).toContain('logs:read');
  });

  it('offer the Functions tools to the full preset', () => {
    expect(MCP_TOOL_SCOPES).toEqual(expect.arrayContaining(['functions:read', 'functions:write']));
  });

  it('keep the read-only preset inside the full one', () => {
    for (const s of MCP_READ_ONLY_SCOPES) expect(MCP_TOOL_SCOPES).toContain(s);
  });
});
