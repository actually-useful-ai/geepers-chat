# Tool Calling for @geepers/chat ChatCore

**Date**: 2026-04-03
**Status**: Final
**Packages**: @geepers/chat, @geepers/sse
**Target**: @geepers/chat 3.0.0, @geepers/sse 1.1.0

## Problem

ChatCore streams text from 10 LLM providers but discards tool_calls entirely. All 5 streaming families (OpenAI-compat, Anthropic, Gemini, Cohere, Ollama) strip tool calls from responses. There's no tool execution, no agentic loop, no tool result rendering.

## Architecture

```
User message → ChatCore.send()
  → SSEChat.send() with tool schemas in extraParams
  → Provider streams response (text + tool_calls)
  → If tool_calls present:
      → ChatCore emits 'tool-call' events
      → Executes each via POST /tools/execute (gateway proxy)
      → Emits 'tool-result' events
      → Appends assistant (with tool_calls) + tool results to messages
      → Recurses send() (depth + 1, max 5)
  → Final text response
  → ChatCore emits 'stream-end'
```

Tool execution is server-side only. Client POSTs to the @geepers/chat server, which proxies to the gateway API.

## Changes by File

### @geepers/sse (v1.1.0)

**src/index.ts — extractContent() (line 65)**
Currently returns string. Extend to return `{ text: string; toolCalls?: ToolCall[] }` by checking:
- `parsed.choices[0].delta.tool_calls` (OpenAI format)
- `parsed.message.tool_calls` (Ollama format)
- `parsed.delta.tool_calls` (generic)

**src/index.ts — SendOptions (line 42)**
Add: `onToolCall?: (toolCall: ToolCall) => void`

**src/index.ts — send() (line 110)**
When tool_calls detected in parsed chunk, call `onToolCall` callback. Accumulate tool_calls alongside text.

### @geepers/chat

**src/types/index.ts (line 29)**
```typescript
export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface ToolResult {
  toolName: string;
  result: string;
  status: 'running' | 'success' | 'error';
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// Extend Message:
export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: number;
  provider?: Provider;
  toolCalls?: ToolCall[];     // NEW
  toolName?: string;          // NEW — for tool-role messages
  toolResults?: ToolResult[]; // NEW
}

// Extend events:
export type ChatEventType =
  | 'message' | 'stream-chunk' | 'stream-start' | 'stream-end'
  | 'error' | 'conversation-change'
  | 'tool-call' | 'tool-result' | 'tool-chain'; // NEW
```

**src/core/ChatCore.ts — new config fields**
```typescript
interface ChatConfig {
  // existing...
  enableTools?: boolean;      // default false
  toolsEndpoint?: string;     // default: gateway + '/tools'
  maxToolDepth?: number;      // default 5
}
```

**src/core/ChatCore.ts — send() method (line 189)**
After SSE stream completes and tool_calls are present:
1. Emit `tool-call` event for each
2. Execute all tools in parallel via `_executeTools()`
3. Emit `tool-result` event for each
4. Build follow-up messages (assistant with tool_calls + tool results)
5. Recurse with depth tracking (max 5)

New private methods:
- `_executeTools(toolCalls: ToolCall[]): Promise<ToolResult[]>`
- `_executeToolRemote(name: string, args: Record<string, unknown>): Promise<string>`
- `_fetchToolSchemas(): Promise<ToolSchema[]>` (cached, 5min TTL)

**src/core/tools.ts — NEW FILE (~150 lines)**
Adapted from geepers-chat-demo's tool-service.ts:
- `fetchToolSchemas(endpoint, apiKey)` — with TTL cache
- `executeTool(endpoint, apiKey, name, args)` — POST + error classification
- `isToolError(result)` — string prefix check
- `formatToolResult(name, result)` — domain-specific summary extraction

**src/server/tools.ts — NEW FILE (~60 lines)**
Two Express routes:
- `GET /tools` — proxy to `gatewayUrl + '/v1/tools'`
- `POST /tools/execute` — accepts `{ name, arguments }`, proxies to `gatewayUrl + '/v1/tools/' + name`

**src/server/server.ts (line 49)**
Mount tools routes: `mountToolRoutes(app, config)`

**src/server/providers.ts (lines 30-189)**
Each of the 5 streaming families needs to yield tool_calls alongside text:
- OpenAI-compat (line 48): extract `chunk.choices[0].delta.tool_calls`
- Anthropic (line 74): extract tool_use content blocks
- Gemini (line 111): extract `functionCall` parts
- Cohere (line 139): extract tool call deltas
- Ollama (line 185): extract `parsed.message.tool_calls`

Yield format changes from `string` to `{ text?: string; toolCalls?: ToolCall[] }`.

**src/ui/ChatUI.ts (line 360)**
New `renderToolCard(toolCall, status, result?)` method. Inserts DOM elements:
```html
<div class="gchat-tool-card gchat-tool-{status}">
  <span class="gchat-tool-name">{name}</span>
  <span class="gchat-tool-status">{Running.../Done/Error}</span>
  <details class="gchat-tool-details">
    <summary>{summary}</summary>
    {formatted result}
  </details>
</div>
```

Wire new events in `wireEvents()`:
- `tool-call`: append running card
- `tool-result`: update card to success/error with result

**src/ui/ChatUI.css**
New classes: `.gchat-tool-card`, `.gchat-tool-running` (pulse), `.gchat-tool-success` (green), `.gchat-tool-error` (red), `.gchat-tool-name`, `.gchat-tool-details`. ~40 lines.

### PyPI package (geepers-chat-py)

After npm build:
1. Copy `dist/index.iife.global.js` to `geepers_chat/static/`
2. Add `/tools` and `/tools/execute` routes to `server.py`
3. Version bump to 1.1.0

## Files Summary

| Package | File | Action | Est. lines |
|---------|------|--------|------------|
| @geepers/sse | src/index.ts | Modify extractContent, SendOptions, send | ~30 |
| @geepers/chat | src/types/index.ts | Add ToolCall, ToolResult, ToolSchema, extend Message + events | ~30 |
| @geepers/chat | src/core/ChatCore.ts | Tool loop in send(), new private methods, config | ~80 |
| @geepers/chat | src/core/tools.ts | NEW — fetch schemas, execute, format, cache | ~150 |
| @geepers/chat | src/server/tools.ts | NEW — /tools and /tools/execute routes | ~60 |
| @geepers/chat | src/server/server.ts | Mount tool routes | ~5 |
| @geepers/chat | src/server/providers.ts | Extract tool_calls in all 5 families | ~50 |
| @geepers/chat | src/ui/ChatUI.ts | Tool card rendering, event wiring | ~60 |
| @geepers/chat | src/ui/ChatUI.css | Tool card styles | ~40 |

## Testing

**Unit (vitest):**
- tools.ts: schema fetch + cache, execution, error handling
- ChatCore: tool chain with mocked SSE + mocked endpoint

**Manual:**
1. `npx @geepers/chat --gateway` → ask "what's the weather in Tokyo"
2. Tool card appears → model synthesizes result
3. Ask something requiring 2+ tools → both execute, model uses both
4. IIFE: load in plain HTML, verify tools work
5. PyPI: `python -m geepers_chat --gateway` → same tool test

## Migration

Opt-in via `enableTools: true`. Omitting it gives identical v2.x behavior.
Version 3.0.0 because Message type gains new optional fields (additive but semver-significant).

## Out of Scope

- Vision/image upload
- Media generation
- Think-tag parsing
- Builtin client-side tools (server-only execution)
- Research orchestration (future swarm tool)
