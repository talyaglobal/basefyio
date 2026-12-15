'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Bot, Check, Copy, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { CreatedApiToken } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { McpSetupBlocks, MCP_READ_ONLY_SCOPES, MCP_TOKEN_ENV, MCP_TOOL_SCOPES, mcpServerUrl } from '@/components/mcp-setup';

/** One paste for an AI agent: it reads the token from the environment, so the prompt is safe to share. */
function agentPrompt(): string {
  return [
    `Connect to the basefyio MCP server so you can work with my basefyio projects.`,
    ``,
    `- Server URL: ${mcpServerUrl()}`,
    `- Transport: HTTP`,
    `- Auth header: Authorization: Bearer \${${MCP_TOKEN_ENV}}`,
    `- The token is in the environment variable ${MCP_TOKEN_ENV}. Never print it or write it to a file.`,
    ``,
    `For Claude Code run:`,
    `claude mcp add --transport http basefyio ${mcpServerUrl()} --header "Authorization: Bearer \${${MCP_TOKEN_ENV}}"`,
    ``,
    `After connecting, list the tools you can use and tell me which projects you can see.`,
  ].join('\n');
}

export function McpConnect() {
  const [write, setWrite] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);

  const create = async () => {
    setCreating(true);
    try {
      const res = await api.apiTokens.create({
        name: write ? 'mcp-agent-write' : 'mcp-agent',
        scopes: write ? MCP_TOOL_SCOPES : MCP_READ_ONLY_SCOPES,
      });
      setCreated(res);
    } catch (e: any) {
      toast.error(e?.message || 'Could not create the token');
    } finally {
      setCreating(false);
    }
  };

  const copy = (text: string, done: (v: boolean) => void) => {
    navigator.clipboard.writeText(text);
    done(true);
    setTimeout(() => done(false), 1500);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="flex items-center gap-2 text-display text-foreground">
          <Bot className="h-5 w-5 text-primary" /> MCP
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Let an AI agent (Claude Code, Cursor and others) work with your basefyio projects. Create a token, then paste
          the prompt into your agent.
        </p>
      </div>

      <div className="space-y-3 rounded-md border bg-card p-4" data-tour="mcp-create">
        <p className="text-sm font-semibold">1. Create an agent token</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {[
            { v: false, title: 'Read only', text: 'The agent can look at data, schema and settings. It cannot change anything.' },
            { v: true, title: 'Read and write', text: 'The agent can also change data and run SQL that writes.' },
          ].map((o) => (
            <button
              key={o.title}
              type="button"
              onClick={() => setWrite(o.v)}
              aria-pressed={write === o.v}
              disabled={!!created}
              className={`flex-1 rounded-lg border p-3 text-left text-sm transition ${
                write === o.v ? 'border-primary bg-selected' : 'hover:bg-accent'
              }`}
            >
              <span className="font-medium">{o.title}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{o.text}</span>
            </button>
          ))}
        </div>
        {created ? (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              Shown once. Save it as {MCP_TOKEN_ENV} in your project&apos;s environment.
            </p>
            <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
              <code className="min-w-0 flex-1 truncate text-xs">{created.token}</code>
              <Button aria-label="Copy token" size="sm" variant="outline" onClick={() => copy(created.token, setCopiedToken)}>
                {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>
        ) : (
          <Button onClick={create} disabled={creating}>
            {creating && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Create token
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Manage or revoke it any time under <Link href="/dashboard/account/api-tokens" className="underline">API Tokens</Link>.
        </p>
      </div>

      <div className="space-y-3 rounded-md border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold">2. Paste this into your agent</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => copy(agentPrompt(), setCopiedPrompt)}
            data-tour="mcp-copy-prompt"
          >
            {copiedPrompt ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
            {copiedPrompt ? 'Copied' : 'Copy prompt'}
          </Button>
        </div>
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-md border bg-muted/50 p-3 text-xs leading-relaxed">
          <code>{agentPrompt()}</code>
        </pre>
      </div>

      <McpSetupBlocks />
    </div>
  );
}
