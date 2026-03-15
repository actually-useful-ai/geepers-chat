# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development (Express + Vite HMR)
pnpm dev                    # tsx watch on server/_core/index.ts

# Production build (client + server)
pnpm build                  # vite build + esbuild server bundle → dist/

# Start production server
pnpm start                  # node dist/index.js (reads .env)

# Type checking
pnpm check                  # tsc --noEmit

# Tests (vitest, server-only)
pnpm test                   # vitest run
# Single test:
npx vitest run server/ollama-proxy.test.ts

# Formatting
pnpm format                 # prettier --write .

# Database migrations
pnpm db:push                # drizzle-kit generate && drizzle-kit migrate
```

## Architecture

Full-stack TypeScript chat app: **Express + tRPC backend** serving a **React 19 + Vite frontend**. Supports two LLM backends simultaneously: **Ollama** (local/cloud) and a multi-provider **Dreamer proxy** (Anthropic, OpenAI, xAI, Gemini, Mistral, Cohere, Perplexity).

### Directory Layout

```
server/_core/index.ts    ← Express entrypoint (registers all routes, serves Vite in dev)
server/routers.ts        ← tRPC router (AppRouter type exported here)
server/dreamer-proxy.ts  ← Multi-provider LLM proxy with SSE streaming + tool calling
server/ollama-proxy.ts   ← Ollama API relay (CORS bypass for local/remote/cloud)
server/db.ts             ← Drizzle ORM queries (lazy MySQL connection)
server/_core/trpc.ts     ← tRPC init, publicProcedure/protectedProcedure/adminProcedure
server/_core/context.ts  ← tRPC context (authenticates request → User | null)
server/_core/oauth.ts    ← OAuth callback at /api/oauth/callback
server/_core/vite.ts     ← Vite middleware (dev) / static file serving (prod)
server/_core/sdk.ts      ← Auth SDK (JWT session tokens)

client/src/App.tsx        ← wouter Router, base path from BASE_URL
client/src/contexts/ChatContext.tsx  ← All chat state (useReducer), sendMessage logic
client/src/lib/ollama-client.ts      ← Ollama API client
client/src/lib/dreamer-client.ts     ← Dreamer multi-provider client
client/src/lib/tool-service.ts       ← Tool registry + execution
client/src/lib/trpc.ts               ← tRPC React client (imports AppRouter type)

shared/                   ← Code shared between client and server
shared/const.ts           ← COOKIE_NAME, error messages, timeouts
shared/types.ts           ← Re-exports from drizzle/schema + shared errors

drizzle/schema.ts         ← MySQL schema (users table)
drizzle/                  ← Generated migrations
```

### Request Flow

1. **tRPC**: `/api/trpc/*` → Express middleware → `server/routers.ts` (auth.me, auth.logout, system)
2. **Ollama**: `/api/ollama/*` → `server/ollama-proxy.ts` (tags, chat, chat/stream, config, health)
3. **Dreamer**: `/api/dreamer/chat/stream` → `server/dreamer-proxy.ts` (SSE streaming with native tool calling)
4. **Providers**: `/api/providers` → lists available providers based on env keys
5. **Tools**: `/api/tools`, `/api/tools/execute`, `/api/tools/schemas` → Dreamer API gateway tool registry
6. **OAuth**: `/api/oauth/callback` → exchanges code, upserts user, sets session cookie

### Two LLM Paths

- **Ollama path**: Client sends to `/api/ollama/chat/stream`. Server relays to Ollama (local, remote, or ollama.com cloud). Supports `<think>` tag parsing for reasoning models.
- **Dreamer path**: Client sends to `/api/dreamer/chat/stream`. When tools are present and provider supports them (Anthropic, OpenAI, xAI, Mistral), the server calls provider APIs directly with native tool calling. Otherwise falls back to the Dreamer gateway at `DREAMER_API_URL`.

### Tool Calling

Tools are fetched from the Dreamer gateway (`/v1/tools`) and cached in-memory. The frontend maintains a tool registry with enable/disable per module. When tools are active:
1. The LLM response may include `tool_calls`
2. The frontend executes each tool via `/api/tools/execute`
3. Results are sent back to the LLM for a follow-up response

### State Management

All chat state lives in `ChatContext` (React Context + useReducer). Conversations and settings persist to `localStorage`. No server-side conversation storage.

## Key Gotchas

- **Vite base path**: `base: "/io/ollama/"` in vite.config.ts. Caddy routes `/io/ollama/*` → port 3460. The wouter Router reads `BASE_URL` to strip this prefix.
- **Port**: 3460 (set in .env). The server auto-increments if the port is busy.
- **MySQL via Drizzle**: Only service in `~/servers/` using MySQL (not SQLite). `DATABASE_URL` env var required for DB features; server runs without it (lazy connection).
- **Patched dependency**: `wouter@3.7.1` has a local patch in `patches/`.
- **Two entrypoints**: `server/_core/index.ts` is the real entrypoint (dev + prod). `server/index.ts` is a simple static file server fallback (not used in normal operation).
- **Provider keys from env only**: The dreamer proxy never reads API keys from client requests. All provider keys come from `.env`.
- **Model list caching**: Provider model lists are cached in-memory for 5 minutes. Tool schemas cached for 10 minutes.
- **Separate git repo**: This is `lukeslp/geepers-chat`, independent from the parent `~/servers/` repo.

## Path Aliases

| Alias | Resolves To |
|-------|-------------|
| `@/*` | `client/src/*` |
| `@shared/*` | `shared/*` |
| `@assets/*` | `attached_assets/*` |

Configured in both `tsconfig.json` (paths) and `vite.config.ts` (resolve.alias).

## UI Stack

React 19, Tailwind CSS 4, shadcn/ui (Radix primitives in `client/src/components/ui/`), wouter for routing, Framer Motion for animations, sonner for toasts, streamdown for markdown rendering.
