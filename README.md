# geepers-chat

A local-first streaming chat interface for Ollama and cloud providers through the Dreamer gateway. Conversations and settings live in the browser's localStorage.

## What it does

I built this because I wanted a single chat app that could switch between a local Ollama model and cloud providers without juggling different tabs. The app uses Express and tRPC on the backend, React 19 and Vite on the frontend. No account or database is required for the chat interface.

- Connect to local or remote Ollama, or Ollama Cloud.
- Stream responses with live reasoning display and `<think>` tag parsing.
- Use the Dreamer gateway's tool registry and execution endpoints for tool calling.
- Keep conversations and settings in localStorage, with no cloud sync.

## Quick start

Use Node.js 20.19+ within the 20.x series, or Node.js 22.12+ (the runtime range in the locked Vite 7 package), and pnpm. The package manifest pins pnpm 10.4.1.

```bash
git clone https://github.com/actually-useful-ai/geepers-chat.git
cd geepers-chat
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

Open http://127.0.0.1:3000. The server tries the next 19 ports if the configured port is busy; check its startup message for the selected port.

For local chat, run Ollama separately, select Local in Settings, and set the URL to `http://localhost:11434` and the model to one installed in Ollama. The initial UI defaults to Ollama Cloud, which requires a key. Local Ollama needs no key.

## Configuration

Copy `.env.example` to `.env` in the project root and fill in only the values needed. The server loads it with `dotenv/config`.

| Variable | Purpose |
|----------|---------|
| `PORT` | Preferred server port, default `3000` |
| `OLLAMA_API_KEY` | Optional server-side Ollama Cloud key |
| `OLLAMA_KEY_ID`, `OLLAMA_KEY_SECRET` | Alternative two-part Ollama key; both parts take precedence over `OLLAMA_API_KEY` |
| `DREAMER_API_URL` | Gateway origin, such as `https://api.dr.eamer.dev`, without `/v1`; unset defaults to `http://localhost:5200` |
| `DREAMER_API_KEY` | Gateway key required for ordinary cloud chat and tool execution |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`, `PERPLEXITY_API_KEY` | Optional provider keys used for model discovery and some direct tool-enabled requests |

Provider keys make providers appear in the selector, but do not by themselves enable ordinary cloud chat. Requests without tools use `${DREAMER_API_URL}/v1/llm/chat` and require a working gateway with access to the requested provider. Direct streaming is used only when the request includes tools and a provider key for Anthropic, OpenAI, xAI, or Mistral. Other requests use the gateway. Supplying a URL ending in `/v1` would produce duplicate `/v1` segments.

Tool schemas come from the gateway's `/v1/tools` endpoint and are cached for 10 minutes. The frontend executes selected tools through `/api/tools/execute` and sends results back to the model. Available tools depend on the gateway deployment.

The server binds to `127.0.0.1`. Remote access requires a reverse proxy that authenticates users before forwarding **all** requests, including `/api/*`. The app's chat proxies have no built-in access control. The OAuth scaffold does not protect these endpoints. Keep the development server local.

The server's Ollama key is sent only to the `https://ollama.com` origin. For another authenticated Ollama server, supply its key explicitly in Settings. Ollama proxy requests reject redirects so credentials cannot follow a redirect to another target.

## Build and deployment

```bash
pnpm build
pnpm start
```

The build writes the client to `dist/public/` and the server to `dist/index.js`. Alternatively, `bash start.sh` starts the production bundle from the script's directory. Set `GEEPERS_CHAT_DIR` to use a different application directory.

The frontend defaults to `/`, matching Express's `/api/*` routes for standalone use. For a deployment under a prefix:

```bash
VITE_BASE_PATH=/io/chat/ pnpm build
pnpm start
```

The authenticated reverse proxy must strip `/io/chat` before forwarding requests to Express, including API requests and static assets. The prefix is compiled into the client, so changing it requires rebuilding.

## Current limits

- The llama.cpp proxy, process manager, and client are unfinished integration work. The running server does not register their routes, and the chat context does not use the client.
- The Safeguard component is retained in source but has no frontend route. `/safeguard` is not available in the running app.
- The older demos in `archive/` are separate from the current app and build. Their maintenance status is undecided.
- LocalStorage is specific to the browser and origin. Clearing site data removes saved conversations and settings. Do not treat it as encrypted storage.
- Cloud chat and gateway tools require external services. Only local Ollama chat can operate without internet access after dependencies and models are installed.
- Database and OAuth files are scaffolding, not prerequisites for local chat.

## Development commands

```bash
pnpm dev       # Express + Vite HMR (tsx watch)
pnpm build     # Vite client build + esbuild server bundle
pnpm start     # Run the production build
pnpm check     # TypeScript type check
pnpm test      # Server tests; external API suites skipped by default
pnpm format    # Prettier
```

Tests live alongside the server files. Run a single file with:

```bash
pnpm exec vitest run server/ollama-proxy.test.ts
```

Credential-dependent external API suites are opt-in and make real requests. With the required credentials already exported in the shell:

```bash
RUN_EXTERNAL_API_TESTS=1 pnpm exec vitest run server/dreamer-api.test.ts server/ollama-key.test.ts
```

## Project layout

```text
server/_core/index.ts                Express entrypoint
server/ollama-proxy.ts               Ollama relay
server/dreamer-proxy.ts              Multi-provider streaming and tool endpoints
server/routers.ts                    tRPC router
client/src/App.tsx                   Frontend router
client/src/contexts/ChatContext.tsx   Chat state and localStorage persistence
client/src/lib/ollama-client.ts       Ollama API client
client/src/lib/dreamer-client.ts      Multi-provider client
client/src/lib/tool-service.ts       Tool registry and execution
archive/                            Earlier standalone demos
```

## License

MIT. See [LICENSE](LICENSE). The UI components in `client/src/components/ui/` use shadcn/ui patterns and Radix primitives; these are third-party components. Bundled icons come from Lucide. Existing upstream notices remain with their respective code and packages.
