// Single source of truth for the docs navigation. The website sidebar
// (docs-nav.tsx) and the docs search both read this, and it is published at
// /api/docs-nav so the dashboard's Docs menu mirrors it automatically — add a
// page here and it appears in every docs surface.

export interface DocsNavItem {
  href: string;
  label: string;
  /** Stable icon key; each surface maps it to its own icon set. */
  icon: string;
  /** Extra terms the docs search should match for this page. */
  keywords?: string[];
}

export const DOCS_NAV_ITEMS: DocsNavItem[] = [
  { href: "/docs", label: "Overview", icon: "book", keywords: ["getting started", "intro", "quickstart"] },
  { href: "/docs/quickstart", label: "Quickstart", icon: "book", keywords: ["getting started", "first project", "create project", "tutorial", "hello world"] },
  { href: "/docs/data-engine", label: "Data Engine", icon: "database", keywords: ["nosql", "documents", "collections", "json", "tables", "sql"] },
  { href: "/docs/document-stores", label: "Collections vs Entities", icon: "database", keywords: ["nosql collection", "entity", "data engine", "documents", "jsonb", "compare", "which one", "difference"] },
  { href: "/docs/connect", label: "Connect", icon: "link", keywords: ["database url", "postgres", "psql", "pgadmin", "dbeaver", "connection string", "direct"] },
  { href: "/docs/realtime", label: "Realtime", icon: "radio", keywords: ["subscribe", "live", "events", "insert", "update", "delete", "websocket", "sse"] },
  { href: "/docs/auth", label: "Authentication", icon: "key", keywords: ["signup", "signin", "login", "password", "oauth", "google", "github", "magic link", "verify email", "reset password", "users", "session"] },
  { href: "/docs/storage", label: "Storage", icon: "harddrive", keywords: ["files", "buckets", "upload", "download", "folder", "public", "signed url", "s3", "objects", "avatars", "assets"] },
  { href: "/docs/flows", label: "Flows", icon: "code", keywords: ["automation", "workflow", "trigger", "actions", "http request", "webhook", "runs", "background jobs"] },
  { href: "/docs/ai", label: "AI / Embeddings", icon: "bot", keywords: ["embeddings", "vector", "pgvector", "semantic search", "rag", "retrieval", "openai", "ollama", "cohere", "openrouter", "gemini", "voyage", "mistral", "namespace"] },
  { href: "/docs/integrations", label: "Integrations", icon: "link", keywords: ["github", "vercel", "deployments", "commits", "environment variables", "sync env", "repository"] },
  { href: "/docs/branches", label: "Branches", icon: "database", keywords: ["preview branch", "staging", "copy", "schema", "migration", "pull request", "environment"] },
  { href: "/docs/backups", label: "Backups & PITR", icon: "harddrive", keywords: ["backup", "restore", "point in time", "pitr", "recovery", "wal", "snapshot", "undo"] },
  { href: "/docs/pricing-and-limits", label: "Pricing & Limits", icon: "book", keywords: ["pricing", "price", "plan", "plans", "limits", "disk", "storage", "gb", "mb", "unlimited", "ram", "cpu", "compute", "region", "location", "ip", "host", "billing", "free", "pro", "business", "legacy", "quota"] },
  { href: "/docs/api", label: "API Reference", icon: "server", keywords: ["rest", "endpoints", "http", "rpc", "query"] },
  { href: "/docs/sdk", label: "SDK", icon: "code", keywords: ["javascript", "typescript", "client", "bf.from", "auth", "storage"] },
  { href: "/docs/cli", label: "CLI", icon: "terminal", keywords: ["command line", "bf", "basefyio init", "link", "migrate", "login"] },
  { href: "/docs/api-tokens", label: "API Tokens", icon: "key", keywords: ["bf_pat", "personal access token", "scopes", "permissions", "automation", "ci", "management api", "team restriction"] },
  { href: "/docs/mcp", label: "MCP Server", icon: "bot", keywords: ["model context protocol", "ai agent", "llm", "claude", "cursor", "tools", "api token", "bf_pat"] },
  { href: "/docs/advisors", label: "Advisors", icon: "shield", keywords: ["advisor", "lint", "security check", "performance", "slow queries", "pg_stat_statements", "index", "rls disabled", "security definer", "security invoker", "view", "primary key"] },
  { href: "/docs/security", label: "Security & RLS", icon: "shield", keywords: ["row level security", "policies", "auth", "permissions", "rls", "api keys"] },
  { href: "/docs/self-hosting", label: "Self-Hosting", icon: "cloud", keywords: ["docker", "compose", "deploy", "self host", "on premise"] },
];
