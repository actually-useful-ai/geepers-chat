# ChatCore Tool Calling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add tool calling to @geepers/chat so any consumer (npm widget, CLI server, PyPI wrapper) gets agentic tool execution via the gateway API.

**Architecture:** SSEChat extracts tool_calls from streaming responses alongside text. ChatCore detects tool_calls, executes them via gateway proxy, feeds results back to the model, and recurses up to 5 rounds. Server adds /tools and /tools/execute proxy routes.

**Tech Stack:** TypeScript, @geepers/sse, @geepers/chat, Express, vitest

---

## File Map

| File | Action | Responsibility |
|------|--------|---------------|
| `packages/geepers-chat/src/types/index.ts` | Modify | Add ToolCall, ToolResult, ToolSchema types; extend Message and events |
| `packages/geepers-sse/src/index.ts` | Modify | Extract tool_calls from SSE chunks; add onToolCalls callback |
| `packages/geepers-chat/src/core/tools.ts` | Create | Tool schema fetching (cached), remote execution, error classification |
| `packages/geepers-chat/src/core/ChatCore.ts` | Modify | Tool chain loop in send(), new config fields, tool events |
| `packages/geepers-chat/src/server/tools.ts` | Create | GET /tools + POST /tools/execute proxy routes |
| `packages/geepers-chat/src/server/server.ts` | Modify | Mount tool routes |
| `packages/geepers-chat/src/ui/ChatUI.ts` | Modify | Tool card rendering, event handlers for tool-call/tool-result |
| `packages/geepers-chat/src/ui/ChatUI.css` | Modify | Tool card CSS classes |
| `packages/geepers-chat/src/__tests__/tools.test.ts` | Create | Unit tests for tools module |

---

### Task 1: Types — ToolCall, ToolResult, ToolSchema, extended Message and events

**Files:**
- Modify: `packages/geepers-chat/src/types/index.ts`

- [ ] **Step 1: Add tool types after Message interface (line 40)**

```typescript
// Add after line 40 (after Message interface closing brace)

// ========== Tool Calling ==========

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
  module?: string;
  description: string;
  parameters: { type: string; properties: Record<string, unknown>; required?: string[] };
}
```

- [ ] **Step 2: Extend Message interface (line 29-40)**

Replace the Message interface with:

```typescript
export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: number;
  provider?: Provider;
  toolCalls?: ToolCall[];
  toolName?: string;
  toolResults?: ToolResult[];
}
```

- [ ] **Step 3: Add tool event types (line 63-109)**

Add to ChatEventType union (after 'conversation-change'):

```typescript
export type ChatEventType =
  | 'message'
  | 'stream-chunk'
  | 'stream-start'
  | 'stream-end'
  | 'error'
  | 'conversation-change'
  | 'tool-call'
  | 'tool-result';
```

Add event interfaces after ConversationChangeEvent:

```typescript
export interface ToolCallEvent {
  type: 'tool-call';
  messageId: string;
  toolCall: ToolCall;
}

export interface ToolResultEvent {
  type: 'tool-result';
  messageId: string;
  toolResult: ToolResult;
}
```

Add to ChatEvent union:

```typescript
export type ChatEvent =
  | MessageEvent
  | StreamChunkEvent
  | StreamStartEvent
  | StreamEndEvent
  | ErrorEvent
  | ConversationChangeEvent
  | ToolCallEvent
  | ToolResultEvent;
```

- [ ] **Step 4: Add tool config fields to ChatConfig (line 124)**

Add after `storageKey` field:

```typescript
  /** Enable tool calling. Default false. */
  enableTools?: boolean;

  /** Gateway endpoint for tool operations. Default: gateway + '/tools' */
  toolsEndpoint?: string;

  /** Max recursive tool chain depth. Default 5. */
  maxToolDepth?: number;
```

- [ ] **Step 5: Verify types compile**

Run: `cd ~/packages/geepers-chat && pnpm check`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
cd ~/packages/geepers-chat
git add src/types/index.ts
git commit -m "feat: add ToolCall, ToolResult, ToolSchema types and tool events"
```

---

### Task 2: @geepers/sse — Extract tool_calls from SSE streams

**Files:**
- Modify: `packages/geepers-sse/src/index.ts`

- [ ] **Step 1: Add ToolCall type and extend SendOptions (lines 37-59)**

Add after ChatMessage interface:

```typescript
export interface SSEToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}
```

Add to SendOptions:

```typescript
export interface SendOptions {
  provider: string;
  model: string;
  messages: ChatMessage[];
  onChunk?: (chunk: string, accumulated: string) => void;
  onDone?: (fullText: string) => void;
  onError?: (error: Error) => void;
  /** Called when tool_calls are detected in the response */
  onToolCalls?: (toolCalls: SSEToolCall[]) => void;
  signal?: AbortSignal;
  extraParams?: Record<string, unknown>;
}
```

- [ ] **Step 2: Add extractToolCalls function (after extractContent, line 88)**

```typescript
function extractToolCalls(parsed: Record<string, unknown>): SSEToolCall[] | null {
  // OpenAI format: choices[0].delta.tool_calls or choices[0].message.tool_calls
  const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
  if (choices?.[0]) {
    const delta = choices[0].delta as Record<string, unknown> | undefined;
    const msg = choices[0].message as Record<string, unknown> | undefined;
    const tcs = (delta?.tool_calls ?? msg?.tool_calls) as SSEToolCall[] | undefined;
    if (tcs?.length) return tcs;
  }

  // Ollama format: message.tool_calls
  const message = parsed.message as Record<string, unknown> | undefined;
  if (message?.tool_calls) {
    return message.tool_calls as SSEToolCall[];
  }

  // Direct tool_calls field
  if (Array.isArray(parsed.tool_calls)) {
    return parsed.tool_calls as SSEToolCall[];
  }

  return null;
}
```

- [ ] **Step 3: Update send() to collect and emit tool_calls (line 110)**

Inside the send method, add `collectedToolCalls` array and check each parsed chunk:

After line 122 (`let fullContent = '';`), add:
```typescript
    let collectedToolCalls: SSEToolCall[] = [];
```

Inside the parsing loop (after `const chunk = extractContent(parsed);` at line 170), add:
```typescript
            // Check for tool calls
            const toolCalls = extractToolCalls(parsed);
            if (toolCalls) {
              collectedToolCalls = [...collectedToolCalls, ...toolCalls];
            }
```

Before `onDone?.(fullContent);` at line 182, add:
```typescript
      if (collectedToolCalls.length > 0) {
        options.onToolCalls?.(collectedToolCalls);
      }
```

- [ ] **Step 4: Export SSEToolCall type**

Update the exports. The `SSEToolCall` type and `SSEChat` class should both be exported.

- [ ] **Step 5: Verify build**

Run: `cd ~/packages/geepers-sse && pnpm check`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
cd ~/packages/geepers-sse
git add src/index.ts
git commit -m "feat: extract tool_calls from SSE streams, add onToolCalls callback"
```

---

### Task 3: Core tools module — fetch schemas, execute, cache

**Files:**
- Create: `packages/geepers-chat/src/core/tools.ts`

- [ ] **Step 1: Create the tools module**

```typescript
/**
 * Tool operations — schema fetching (cached), remote execution, error handling.
 * Adapted from geepers-chat-demo/client/src/lib/tool-service.ts
 */

import type { ToolSchema, ToolResult } from '../types/index.js';

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

let cachedSchemas: ToolSchema[] | null = null;
let cacheTimestamp = 0;

/**
 * Fetch available tool schemas from the server. Results are cached for 5 minutes.
 */
export async function fetchToolSchemas(
  endpoint: string,
  apiKey: string,
): Promise<ToolSchema[]> {
  if (cachedSchemas && Date.now() - cacheTimestamp < CACHE_TTL) {
    return cachedSchemas;
  }

  try {
    const res = await fetch(endpoint, {
      headers: apiKey ? { 'X-API-Key': apiKey } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return cachedSchemas ?? [];

    const data = (await res.json()) as { tools?: ToolSchema[] };
    cachedSchemas = data.tools ?? [];
    cacheTimestamp = Date.now();
    return cachedSchemas;
  } catch {
    return cachedSchemas ?? [];
  }
}

/**
 * Execute a single tool via the server endpoint.
 * Returns a string result (JSON stringified if non-string).
 */
export async function executeTool(
  endpoint: string,
  apiKey: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-API-Key': apiKey } : {}),
      },
      body: JSON.stringify({ name, arguments: args }),
      signal: AbortSignal.timeout(30_000),
    });

    let data: Record<string, unknown>;
    try {
      data = await res.json();
    } catch {
      return `Error: invalid response from tool server`;
    }

    if (!res.ok) {
      const detail = data.error || data.details || `HTTP ${res.status}`;
      return `Error: ${detail}`;
    }

    const result = data.result ?? data;
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown error';
    if (msg.includes('timeout') || msg.includes('TimeoutError')) {
      return `Error: tool request timed out`;
    }
    if (msg.includes('fetch failed') || msg.includes('ECONNREFUSED')) {
      return `Error: can't reach tool server`;
    }
    return `Error: ${msg}`;
  }
}

/**
 * Check if a tool result string indicates an error.
 */
export function isToolError(result: string): boolean {
  return result.startsWith('Error:');
}
```

- [ ] **Step 2: Verify it compiles**

Run: `cd ~/packages/geepers-chat && pnpm check`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
cd ~/packages/geepers-chat
git add src/core/tools.ts
git commit -m "feat: tool schema fetching, execution, and error handling module"
```

---

### Task 4: ChatCore — tool chain loop in send()

**Files:**
- Modify: `packages/geepers-chat/src/core/ChatCore.ts`

- [ ] **Step 1: Add imports**

Add to existing imports at top:

```typescript
import { fetchToolSchemas, executeTool, isToolError } from './tools.js';
import type { ToolCall, ToolResult, ToolCallEvent, ToolResultEvent } from '../types/index.js';
```

Also import `SSEToolCall` from @geepers/sse:

```typescript
import type { SSEToolCall } from '@geepers/sse';
```

- [ ] **Step 2: Add tool-related private fields (after line 101)**

```typescript
  /** Cached tool schemas (fetched once, refreshed every 5 min) */
  private _toolSchemas: import('../types/index.js').ToolSchema[] = [];
```

- [ ] **Step 3: Refactor send() to support tool chaining**

Replace the current `send()` method (lines 189-283) with a version that:
1. Accepts an optional `depth` parameter (default 0)
2. Fetches tool schemas on first call if enableTools is true
3. Passes `tools` in extraParams to SSE
4. Collects tool_calls via the new onToolCalls callback
5. After stream ends, if tool_calls present and depth < maxToolDepth:
   - Emits tool-call events
   - Executes tools in parallel
   - Emits tool-result events
   - Adds assistant message (with toolCalls) and tool result messages to history
   - Recurses

```typescript
  async send(content: string): Promise<void> {
    if (this._isStreaming) {
      throw new Error('A stream is already in progress. Call stop() first.');
    }
    if (!content.trim()) return;

    // Add user message
    const userMessage = this._addMessage('user', content);
    this.emitter.emit({ type: 'message', message: userMessage });

    // Fetch tool schemas if tools enabled (cached)
    const maxDepth = this.config.maxToolDepth ?? 5;
    if (this.config.enableTools && this._toolSchemas.length === 0) {
      const toolsUrl = this.config.toolsEndpoint
        ?? `${this.config.gateway}/tools`;
      this._toolSchemas = await fetchToolSchemas(toolsUrl, this._resolveApiKey());
    }

    await this._streamAndChain(0, maxDepth);
  }

  private async _streamAndChain(depth: number, maxDepth: number): Promise<void> {
    // Create assistant placeholder
    const assistantId = generateMessageId();
    const assistantPlaceholder: Message = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: now(),
      provider: this._provider,
    };
    this._messages.push(assistantPlaceholder);

    this._isStreaming = true;
    this._abortController = new AbortController();

    if (depth === 0) {
      this.emitter.emit({ type: 'stream-start', messageId: assistantId });
      this.config.onStreamStart?.(assistantId);
    }

    // Build API messages
    const apiMessages: SSEChatMessage[] = [];
    if (this._systemPrompt.trim()) {
      apiMessages.push({ role: 'system', content: this._systemPrompt.trim() });
    }
    for (const m of this._messages) {
      if (m.id === assistantId) continue;
      if (m.role === 'system') continue;
      const apiMsg: Record<string, unknown> = { role: m.role, content: m.content };
      if (m.toolCalls?.length) apiMsg.tool_calls = m.toolCalls;
      if (m.toolName) apiMsg.tool_name = m.toolName;
      apiMessages.push(apiMsg as SSEChatMessage);
    }

    // Build extra params with tool schemas
    const extraParams: Record<string, unknown> = {};
    if (this.config.enableTools && this._toolSchemas.length > 0 && depth < maxDepth - 1) {
      extraParams.tools = this._toolSchemas.map(t => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }

    let accumulated = '';
    let collectedToolCalls: ToolCall[] = [];

    try {
      await this.sseClient.send({
        provider: this._provider,
        model: this._model,
        messages: apiMessages,
        signal: this._abortController.signal,
        extraParams,

        onChunk: (chunk: string, acc: string) => {
          accumulated = acc;
          assistantPlaceholder.content = acc;
          this.emitter.emit({
            type: 'stream-chunk',
            chunk,
            accumulated: acc,
            messageId: assistantId,
          });
        },

        onDone: (fullText: string) => {
          assistantPlaceholder.content = fullText;
          assistantPlaceholder.timestamp = now();
          accumulated = fullText;
        },

        onToolCalls: (toolCalls: SSEToolCall[]) => {
          collectedToolCalls = toolCalls as ToolCall[];
        },

        onError: (error: Error) => {
          this.emitter.emit({ type: 'error', error });
          this.config.onError?.(error);
        },
      });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.emitter.emit({ type: 'error', error: err });
        this.config.onError?.(err);
      }
    }

    // Tool chain: if tool calls present and not at max depth, execute and recurse
    if (collectedToolCalls.length > 0 && depth < maxDepth - 1) {
      assistantPlaceholder.toolCalls = collectedToolCalls;

      // Execute tools
      const execEndpoint = this.config.toolsEndpoint
        ? this.config.toolsEndpoint.replace(/\/tools$/, '/tools/execute')
        : `${this.config.gateway}/tools/execute`;
      const apiKey = this._resolveApiKey();

      const results: ToolResult[] = [];
      for (const tc of collectedToolCalls) {
        // Emit tool-call event
        this.emitter.emit({ type: 'tool-call', messageId: assistantId, toolCall: tc } as ToolCallEvent);

        const result = await executeTool(execEndpoint, apiKey, tc.function.name, tc.function.arguments);
        const toolResult: ToolResult = {
          toolName: tc.function.name,
          result,
          status: isToolError(result) ? 'error' : 'success',
        };
        results.push(toolResult);

        // Add tool result as a message
        const toolMsg: Message = {
          id: generateMessageId(),
          role: 'assistant' as MessageRole,
          content: result,
          timestamp: now(),
          toolName: tc.function.name,
          toolResults: [toolResult],
        };
        this._messages.push(toolMsg);

        // Emit tool-result event
        this.emitter.emit({ type: 'tool-result', messageId: toolMsg.id, toolResult } as ToolResultEvent);
      }

      // Recurse for follow-up
      this._isStreaming = false;
      this._abortController = null;
      await this._streamAndChain(depth + 1, maxDepth);
      return;
    }

    // Final — no more tools
    this._isStreaming = false;
    this._abortController = null;

    const finalMessage: Message = { ...assistantPlaceholder, content: accumulated || assistantPlaceholder.content };
    assistantPlaceholder.content = finalMessage.content;

    this.emitter.emit({ type: 'stream-end', message: assistantPlaceholder });
    this.config.onStreamEnd?.(assistantPlaceholder);
    this.config.onMessage?.(assistantPlaceholder);

    this._saveCurrentConversation();
  }
```

- [ ] **Step 4: Update MessageRole to include 'tool' for tool result messages**

In types/index.ts, update:
```typescript
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';
```

And in the API messages loop in _streamAndChain, handle tool role messages properly.

- [ ] **Step 5: Verify it compiles**

Run: `cd ~/packages/geepers-chat && pnpm check`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
cd ~/packages/geepers-chat
git add src/core/ChatCore.ts src/types/index.ts
git commit -m "feat: tool chain loop in ChatCore.send() with recursive execution"
```

---

### Task 5: Server tool routes — /tools and /tools/execute proxy

**Files:**
- Create: `packages/geepers-chat/src/server/tools.ts`
- Modify: `packages/geepers-chat/src/server/server.ts`

- [ ] **Step 1: Create server/tools.ts**

```typescript
/** Tool proxy routes for @geepers/chat server mode */

import type { Express, Request, Response } from 'express';
import type { ServerConfig } from './types.js';

export function mountToolRoutes(app: Express, config: ServerConfig): void {
  const gatewayUrl = config.gatewayUrl || 'https://api.dr.eamer.dev/v1';
  const apiKey = process.env.GATEWAY_API_KEY || '';

  // List available tools
  app.get('/tools', async (_req: Request, res: Response) => {
    try {
      const upstream = await fetch(`${gatewayUrl}/tools`, {
        headers: apiKey ? { 'X-API-Key': apiKey } : {},
        signal: AbortSignal.timeout(10_000),
      });

      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `Gateway returned ${upstream.status}` });
        return;
      }

      const data = await upstream.json();
      res.json(data);
    } catch (err) {
      res.status(502).json({ error: 'Cannot reach tool gateway' });
    }
  });

  // Execute a tool
  app.post('/tools/execute', async (req: Request, res: Response) => {
    const { name, arguments: args } = req.body || {};

    if (!name) {
      res.status(400).json({ error: 'Tool name required' });
      return;
    }

    try {
      const upstream = await fetch(`${gatewayUrl}/tools/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { 'X-API-Key': apiKey } : {}),
        },
        body: JSON.stringify(args || {}),
        signal: AbortSignal.timeout(30_000),
      });

      if (!upstream.ok) {
        const text = await upstream.text().catch(() => '');
        res.status(upstream.status).json({
          error: `Gateway returned ${upstream.status}`,
          details: text.slice(0, 200),
        });
        return;
      }

      const data = await upstream.json();
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('timeout')) {
        res.status(504).json({ error: 'Tool execution timed out' });
      } else {
        res.status(502).json({ error: 'Cannot reach tool gateway' });
      }
    }
  });
}
```

- [ ] **Step 2: Mount tool routes in server.ts**

Add import:
```typescript
import { mountToolRoutes } from './tools.js';
```

Add after `app.use(express.json());` (line 17):
```typescript
  // Tool proxy routes (gateway mode or direct mode — tools always proxy)
  mountToolRoutes(app, config);
```

- [ ] **Step 3: Verify build**

Run: `cd ~/packages/geepers-chat && pnpm check`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
cd ~/packages/geepers-chat
git add src/server/tools.ts src/server/server.ts
git commit -m "feat: add /tools and /tools/execute proxy routes"
```

---

### Task 6: ChatUI — tool card rendering and event wiring

**Files:**
- Modify: `packages/geepers-chat/src/ui/ChatUI.ts`
- Modify: `packages/geepers-chat/src/ui/ChatUI.css`

- [ ] **Step 1: Add tool card rendering method to ChatUI**

Add after `finalizeMessage()` method:

```typescript
  private appendToolCard(toolName: string, status: 'running' | 'success' | 'error', result?: string): HTMLElement {
    const card = document.createElement('div');
    card.className = `gchat-tool-card gchat-tool-${status}`;
    card.dataset['toolName'] = toolName;

    const label = toolName.replace(/_/g, ' ').replace(/^(get|search|fetch)\s/, '');

    const header = document.createElement('div');
    header.className = 'gchat-tool-header';

    const nameEl = document.createElement('span');
    nameEl.className = 'gchat-tool-name';
    nameEl.textContent = label.charAt(0).toUpperCase() + label.slice(1);
    header.appendChild(nameEl);

    const statusEl = document.createElement('span');
    statusEl.className = 'gchat-tool-status';
    statusEl.textContent = status === 'running' ? 'Running...' : status === 'error' ? 'Error' : 'Done';
    header.appendChild(statusEl);

    card.appendChild(header);

    if (result && status !== 'running') {
      const details = document.createElement('details');
      details.className = 'gchat-tool-details';
      const summary = document.createElement('summary');
      // Show first 100 chars as summary
      const preview = result.length > 100 ? result.slice(0, 100) + '...' : result;
      summary.textContent = preview;
      details.appendChild(summary);
      const full = document.createElement('pre');
      full.className = 'gchat-tool-full';
      full.textContent = result;
      details.appendChild(full);
      card.appendChild(details);
    }

    this.messagesEl.appendChild(card);
    this.scrollToBottom();
    return card;
  }

  private updateToolCard(toolName: string, status: 'success' | 'error', result: string): void {
    const card = this.messagesEl.querySelector<HTMLElement>(`[data-tool-name="${toolName}"].gchat-tool-running`);
    if (!card) return;

    card.className = `gchat-tool-card gchat-tool-${status}`;
    const statusEl = card.querySelector<HTMLElement>('.gchat-tool-status');
    if (statusEl) statusEl.textContent = status === 'error' ? 'Error' : 'Done';

    // Add result details
    if (result) {
      const details = document.createElement('details');
      details.className = 'gchat-tool-details';
      const summary = document.createElement('summary');
      const preview = result.length > 100 ? result.slice(0, 100) + '...' : result;
      summary.textContent = preview;
      details.appendChild(summary);
      const full = document.createElement('pre');
      full.className = 'gchat-tool-full';
      full.textContent = result;
      details.appendChild(full);
      card.appendChild(details);
    }
  }
```

- [ ] **Step 2: Wire tool events in wireEvents()**

Add to wireEvents() after the 'conversation-change' handler:

```typescript
    this.core.on<ToolCallEvent>('tool-call', e => {
      this.appendToolCard(e.toolCall.function.name, 'running');
    });

    this.core.on<ToolResultEvent>('tool-result', e => {
      this.updateToolCard(e.toolResult.toolName, e.toolResult.status, e.toolResult.result);
    });
```

Import the event types at the top of ChatUI.ts:
```typescript
import type { ToolCallEvent, ToolResultEvent } from '../types/index.js';
```

- [ ] **Step 3: Add tool card CSS to ChatUI.css**

Append to the end of ChatUI.css:

```css
/* ========== Tool Cards ========== */
.gchat-tool-card {
  margin: 0.5rem 1rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--gchat-radius-sm, 6px);
  border: 1px solid var(--gchat-border);
  font-size: 0.8125rem;
}
.gchat-tool-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.gchat-tool-name {
  font-weight: 600;
  color: var(--gchat-text-0);
}
.gchat-tool-status {
  font-size: 0.75rem;
  color: var(--gchat-text-2);
}
.gchat-tool-running {
  border-color: var(--gchat-accent);
  animation: gchat-pulse 1.5s ease-in-out infinite;
}
.gchat-tool-success {
  border-color: #22c55e;
}
.gchat-tool-error {
  border-color: var(--gchat-error);
}
.gchat-tool-details {
  margin-top: 0.375rem;
}
.gchat-tool-details summary {
  cursor: pointer;
  color: var(--gchat-text-1);
  font-size: 0.75rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gchat-tool-full {
  margin-top: 0.25rem;
  padding: 0.5rem;
  background: var(--gchat-bg-1);
  border-radius: var(--gchat-radius-sm, 6px);
  font-size: 0.75rem;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow-y: auto;
}
@keyframes gchat-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}
```

- [ ] **Step 4: Regenerate styles.ts from CSS**

Run: `cd ~/packages/geepers-chat && node -e "const fs=require('fs'); const css=fs.readFileSync('src/ui/ChatUI.css','utf8'); fs.writeFileSync('src/ui/styles.ts', '/** Auto-generated from ChatUI.css — do not edit directly. */\nexport const STYLES = \`\n' + css + '\`;\n')"`

- [ ] **Step 5: Verify build**

Run: `cd ~/packages/geepers-chat && pnpm check`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
cd ~/packages/geepers-chat
git add src/ui/ChatUI.ts src/ui/ChatUI.css src/ui/styles.ts
git commit -m "feat: tool card rendering in ChatUI with CSS and event wiring"
```

---

### Task 7: Build, test end-to-end, publish

**Files:**
- Modify: `packages/geepers-chat/package.json` (version bump)

- [ ] **Step 1: Update package.json version**

Change version from `"2.1.1"` to `"3.0.0"`.

- [ ] **Step 2: Update index.ts exports**

In `src/index.ts`, ensure new types are exported:
```typescript
export type { ToolCall, ToolResult, ToolSchema, ToolCallEvent, ToolResultEvent } from './types/index.js';
```

- [ ] **Step 3: Full build**

Run:
```bash
cd ~/packages/geepers-chat
pnpm check
pnpm build
```

Expected: All three outputs (ESM, CJS, IIFE) build successfully.

- [ ] **Step 4: Test with CLI server**

```bash
# Set gateway key
export GATEWAY_API_KEY=sk_432373238984ddb590e94ddc072d274f902a8dc9b6f1e1bdd8d4be59e2560949

# Run the CLI
node dist/cli.js --gateway --no-open --port 4567
```

In another terminal:
```bash
# Check tools endpoint
curl -s http://localhost:4567/tools | python3 -c "import sys,json; d=json.load(sys.stdin); print(f'{d.get(\"count\",0)} tools')"

# Check tool execution
curl -s -X POST http://localhost:4567/tools/execute \
  -H "Content-Type: application/json" \
  -d '{"name":"weather_get_current","arguments":{"location":"Tokyo"}}' | head -c 200
```

- [ ] **Step 5: Test in browser**

Open `http://localhost:4567` and:
1. Type "what's the weather in Tokyo"
2. Verify tool card appears (running → done)
3. Model synthesizes the weather result

- [ ] **Step 6: Commit and tag**

```bash
cd ~/packages/geepers-chat
git add -A
git commit -m "feat: @geepers/chat@3.0.0 — tool calling in ChatCore"
git tag v3.0.0
```

- [ ] **Step 7: Publish to npm**

```bash
cd ~/packages/geepers-chat
npm publish --access public
```

- [ ] **Step 8: Update PyPI bundle**

```bash
cp ~/packages/geepers-chat/dist/index.iife.global.js ~/packages/geepers-chat-py/geepers_chat/static/
```

---

## Verification Checklist

- [ ] `pnpm check` passes in both @geepers/sse and @geepers/chat
- [ ] `pnpm build` produces ESM, CJS, IIFE bundles
- [ ] `npx @geepers/chat --gateway` shows tools available
- [ ] Weather query triggers tool card → model synthesizes result
- [ ] Multi-tool query (e.g., "compare weather in Tokyo and NYC") chains 2+ tools
- [ ] `enableTools: false` (default) gives identical v2.x behavior
- [ ] IIFE bundle loads in plain HTML page and tools work
