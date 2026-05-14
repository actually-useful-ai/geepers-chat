# geepers-chat

A local-first chat interface that talks to Ollama, llama.cpp, and seven cloud providers — all from one UI.

![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9+-blue.svg)
![Node.js](https://img.shields.io/badge/node-18+-green.svg)
![pnpm](https://img.shields.io/badge/pnpm-10+-orange.svg)

## What it does

I built this because I wanted a single chat app that could switch between a local Ollama model, a raw GGUF file loaded through llama-server, and cloud providers like Claude or GPT-4 — without juggling five different tabs or giving API keys to someone else's server.

The result is a full-stack TypeScript app: Express + tRPC on the backend, React 19 + Vite on the frontend. All conversation history lives in localStorage. No accounts, no cloud sync, no database required to get started.

## Features

- Connects to **three LLM backends simultaneously** — switch between them mid-session
- Streams responses with live reasoning display (supports `<think>` tag parsing for reasoning models)
- Tool calling through the Dreamer gateway: web search, image generation, TTS, and more
- **Safeguard evaluator** at `/safeguard` — runs content policy analysis with split Analysis/Verdict display
- Manages llama-server as a child process: load any GGUF, configure GPU layers and context size from the UI
- All settings and conversations persist to localStorage — works offline, no backend storage needed
- Cloud providers activate automatically when their API key is present in `.env`

## LLM Backends

| Backend | What it connects to | Notes |
|---------|---------------------|-------|
| **Ollama** | Local Ollama at `localhost:11434` or `ollama.com` cloud | Supports API key auth, reasoning tag parsing |
| **llama.cpp** | Local llama-server (GGUF files) | Server spawned and managed in-process |
| **Dreamer** | Anthropic, OpenAI, xAI, Gemini, Mistral, Cohere, Perplexity | Keys from `.env` only; native tool calling for supported providers |

## Quick Start

**Prerequisites:**
- Node.js 18+ with pnpm
- [Ollama](https://ollama.com) running locally (for the Ollama provider)
- llama-server optional (`brew install llama.cpp`)

```bash
git clone https://github.com/lukeslp/geepers-chat.git
cd geepers-chat
pnpm install

# Copy and edit environment variables
cp .env.example .env

pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) and you're in.

## Configuration

Create a `.env` file in the project root. Every key is optional — only the backends with keys present will appear in the provider list.

```env
PORT=3000

# Ollama cloud auth (ollama.com — two-part key workaround)
OLLAMA_KEY_ID=yourKeyId
OLLAMA_KEY_SECRET=yourKeySecret

# Cloud providers via Dreamer proxy
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
XAI_API_KEY=...
GEMINI_API_KEY=...
MISTRAL_API_KEY=...
COHERE_API_KEY=...
PERPLEXITY_API_KEY=...

# Dreamer gateway (tool calling, multi-provider routing)
DREAMER_API_URL=https://api.dr.eamer.dev/v1
DREAMER_API_KEY=...

# llama.cpp
LLAMA_SERVER_BIN=/opt/homebrew/bin/llama-server  # default
LLAMA_SERVER_URL=http://localhost:8080            # default
```

Local Ollama needs no key. Cloud providers appear in the UI the moment their key is present.

## Tool Calling

When a Dreamer-backed conversation has tools enabled, the flow is:

1. The LLM decides to call a tool and returns `tool_calls` in its response
2. The frontend executes the tool via `/api/tools/execute` (web search, image gen, TTS, etc.)
3. Results go back to the LLM and it continues the response

Tools come from the Dreamer gateway's tool registry (`/v1/tools`) and are cached for 10 minutes. The tool panel in the sidebar lets you enable or disable individual tool modules per session. Native tool calling is supported for Anthropic, OpenAI, xAI, and Mistral; other providers fall back to the Dreamer gateway.

## Safeguard Evaluator

The `/safeguard` page is a standalone content policy evaluator. Paste a policy and a prompt, run the evaluation, and get a split view: streaming Analysis on the left, color-coded Verdict (`VALID` / `INVALID` / `ESCALATE`) on the right. It runs over Ollama directly and splits the output on the `assistantfinal` token.

## Development Commands

```bash
pnpm dev       # Express + Vite HMR (tsx watch)
pnpm build     # Vite client build + esbuild server bundle → dist/
pnpm start     # Run production build (node dist/index.js)
pnpm check     # TypeScript type check (tsc --noEmit)
pnpm test      # Vitest (server-side tests only)
pnpm format    # Prettier
```

Tests live alongside the server files. Run a single file with:

```bash
npx vitest run server/ollama-proxy.test.ts
```

## Tech Stack

**Backend:** Node.js, Express, tRPC, TypeScript, tsx, esbuild
**Frontend:** React 19, Vite, Tailwind CSS 4, shadcn/ui (Radix), wouter, Framer Motion, sonner, streamdown
**Testing:** Vitest
**Tooling:** pnpm, Prettier, drizzle-kit (schema scaffolded, not active)

## Project Layout

```
server/_core/index.ts     Express entrypoint
server/ollama-proxy.ts    Ollama relay + CORS bypass
server/llamacpp-proxy.ts  llama-server proxy + process manager
server/dreamer-proxy.ts   Multi-provider proxy, SSE streaming, tool calling
server/routers.ts         tRPC router

client/src/App.tsx                    Router (/ chat, /safeguard evaluator)
client/src/contexts/ChatContext.tsx   All chat state (useReducer + localStorage)
client/src/lib/ollama-client.ts       Ollama API client
client/src/lib/llamacpp-client.ts     llama.cpp API client
client/src/lib/dreamer-client.ts      Dreamer multi-provider client
client/src/lib/tool-service.ts        Tool registry + execution
```

## Author

**Luke Sleeman (lukeslp)**
- Website: [lukeslp.com](https://lukeslp.com)
- Bluesky: [@lukeslp.com](https://bsky.app/profile/lukeslp.com)

## License

MIT License — see [LICENSE](LICENSE) for details.
