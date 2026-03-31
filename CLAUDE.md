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
```

## Architecture

Full-stack TypeScript chat app: **Express + tRPC backend** serving a **React 19 + Vite frontend**. Local-first, supports three LLM backends simultaneously:

1. **Ollama** (local/remote/cloud) — `/api/ollama/*`
2. **llama.cpp** (llama-server, local GGUF models) — `/api/llamacpp/*`
3. **Dreamer** multi-provider proxy (Anthropic, OpenAI, xAI, Gemini, Mistral, Cohere, Perplexity) — `/api/dreamer/*`

Also includes a **Safeguard evaluator** page (`/safeguard`) for content policy evaluation.

### Directory Layout

```
server/_core/index.ts    ← Express entrypoint (registers all routes, serves Vite in dev)
server/routers.ts        ← tRPC router (AppRouter type exported here)
server/ollama-proxy.ts   ← Ollama API relay (CORS bypass for local/remote/cloud)
server/llamacpp-proxy.ts ← llama.cpp (llama-server) proxy + process manager
server/dreamer-proxy.ts  ← Multi-provider LLM proxy with SSE streaming + tool calling
server/_core/vite.ts     ← Vite middleware (dev) / static file serving (prod)

client/src/App.tsx        ← wouter Router (/ = chat, /safeguard = evaluator)
client/src/contexts/ChatContext.tsx  ← All chat state (useReducer), sendMessage logic
client/src/lib/ollama-client.ts      ← Ollama API client
client/src/lib/llamacpp-client.ts    ← llama.cpp API client (same SSE format as dreamer)
client/src/lib/dreamer-client.ts     ← Dreamer multi-provider client
client/src/lib/tool-service.ts       ← Tool registry + execution
client/src/pages/Home.tsx             ← Main chat page
client/src/pages/Safeguard.tsx        ← Content policy evaluator

archive/                  ← Old simple tools (proxy-server.js, safeguard.html, etc.)
```

### Request Flow

1. **tRPC**: `/api/trpc/*` → Express middleware → `server/routers.ts`
2. **Ollama**: `/api/ollama/*` → `server/ollama-proxy.ts` (tags, chat, chat/stream, config, health)
3. **llama.cpp**: `/api/llamacpp/*` → `server/llamacpp-proxy.ts` (health, models, chat, chat/stream, load, stop, status)
4. **Dreamer**: `/api/dreamer/chat/stream` → `server/dreamer-proxy.ts` (SSE streaming with native tool calling)
5. **Providers**: `/api/providers` → lists available providers (ollama, llamacpp, + env-keyed cloud providers)
6. **Tools**: `/api/tools`, `/api/tools/execute`, `/api/tools/schemas` → Dreamer API gateway tool registry

### Three LLM Paths

- **Ollama path**: Client sends to `/api/ollama/chat/stream`. Server relays to Ollama (local, remote, or ollama.com cloud). Supports `<think>` tag parsing for reasoning models.
- **llama.cpp path**: Client sends to `/api/llamacpp/chat/stream`. Server relays to llama-server (OpenAI-compatible SSE). Supports managed process (spawn/kill llama-server with GGUF path, GPU layers, context size).
- **Dreamer path**: Client sends to `/api/dreamer/chat/stream`. When tools are present and provider supports them (Anthropic, OpenAI, xAI, Mistral), the server calls provider APIs directly with native tool calling. Otherwise falls back to the Dreamer gateway at `DREAMER_API_URL`.

### Tool Calling

Tools are fetched from the Dreamer gateway (`/v1/tools`) and cached in-memory. The frontend maintains a tool registry with enable/disable per module. When tools are active:
1. The LLM response may include `tool_calls`
2. The frontend executes each tool via `/api/tools/execute`
3. Results are sent back to the LLM for a follow-up response

### State Management

All chat state lives in `ChatContext` (React Context + useReducer). Conversations and settings persist to `localStorage`. No server-side conversation storage.

## Key Gotchas

- **Vite base path**: `base: "/"` in vite.config.ts. Local-first, no subpath.
- **Port**: 3000 (set in .env). The server auto-increments if the port is busy.
- **Patched dependency**: `wouter@3.7.1` has a local patch in `patches/`. The `package.json` dep is `^3.3.5` but pnpm resolves and patches `3.7.1`.
- **Two entrypoints**: `server/_core/index.ts` is the real entrypoint (dev + prod). `server/index.ts` is a simple static file server fallback (not used in normal operation).
- **Provider keys from env only**: The dreamer proxy never reads API keys from client requests. All provider keys come from `.env`.
- **Model list caching**: Provider model lists are cached in-memory for 5 minutes. Tool schemas cached for 10 minutes.
- **llama-server binary**: Default at `/opt/homebrew/bin/llama-server` (brew install). Override with `LLAMA_SERVER_BIN` env var.
- **Safeguard page**: Uses Ollama streaming directly for the safeguard evaluator. Splits response on `assistantfinal` token to separate Analysis from Verdict.
- **Debug logs (dev only)**: A Vite plugin writes browser console, network, and session replay logs to `.debug-logs/` (auto-trimmed at 1MB). Only active in dev mode.
- **`db:push` script**: Present in package.json (drizzle-kit generate + migrate) but no `db/` schema directory exists yet — database support is scaffolded but not active.
- **Shared types**: `shared/types.ts`, `shared/const.ts`, and `shared/_core/errors.ts` hold cross-boundary types/constants used by both client and server.

## Path Aliases

| Alias | Resolves To |
|-------|-------------|
| `@/*` | `client/src/*` |
| `@shared/*` | `shared/*` |
| `@assets/*` | `attached_assets/*` |

Configured in both `tsconfig.json` (paths) and `vite.config.ts` (resolve.alias).

## UI Stack

React 19, Tailwind CSS 4, shadcn/ui (Radix primitives in `client/src/components/ui/`), wouter for routing, Framer Motion for animations, sonner for toasts, streamdown for markdown rendering.

## Prerequisites

- **Ollama** running locally on port 11434 (for Ollama provider + safeguard)
- **llama-server** (optional) at `/opt/homebrew/bin/llama-server` for GGUF model loading
- **Node.js** 18+ with pnpm
