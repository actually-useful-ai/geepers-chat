// ============================================================
// llama.cpp (llama-server) Proxy — Server-side relay + process manager
// Routes: /api/llamacpp/*
// Supports: health, models, chat, streaming, GGUF loading, process mgmt
// ============================================================

import type { Express, Request, Response } from 'express';
import { spawn, type ChildProcess } from 'child_process';

const DEFAULT_LLAMACPP_URL = 'http://localhost:8080';
const DEFAULT_TIMEOUT = 120_000;
const LLAMA_SERVER_BIN = process.env.LLAMA_SERVER_BIN || '/opt/homebrew/bin/llama-server';

// Managed llama-server process state
let managedProcess: ChildProcess | null = null;
let managedModel: string | null = null;
let managedPort: number | null = null;
let managedGpuLayers: number | null = null;

/**
 * Get the llama-server URL from request header or env/default.
 */
function getServerUrl(req: Request): string {
  const headerUrl = req.headers['x-llamacpp-url'] as string;
  if (headerUrl) return headerUrl.replace(/\/$/, '');
  return (process.env.LLAMA_SERVER_URL || DEFAULT_LLAMACPP_URL).replace(/\/$/, '');
}

/**
 * Register llama.cpp proxy routes on the Express app.
 */
export function registerLlamaCppProxy(app: Express) {
  // Health check — queries llama-server /health
  app.get('/api/llamacpp/health', async (req: Request, res: Response) => {
    try {
      const url = getServerUrl(req);
      const response = await fetch(`${url}/health`, {
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        res.json({ connected: false, status: response.status, details: text, url });
        return;
      }

      const data = await response.json();
      res.json({ connected: true, status: response.status, url, ...data });
    } catch {
      res.json({
        connected: false,
        status: 0,
        url: getServerUrl(req),
      });
    }
  });

  // List models — queries /v1/models
  app.get('/api/llamacpp/models', async (req: Request, res: Response) => {
    try {
      const url = getServerUrl(req);
      const response = await fetch(`${url}/v1/models`, {
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        res.status(response.status).json({
          error: `llama-server returned ${response.status}`,
          details: text,
        });
        return;
      }

      const data = await response.json();
      res.json(data);
    } catch (err) {
      handleProxyError(err, res);
    }
  });

  // Chat (non-streaming) — /v1/chat/completions
  app.post('/api/llamacpp/chat', async (req: Request, res: Response) => {
    try {
      const url = getServerUrl(req);
      const body = { ...req.body, stream: false };

      const response = await fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        res.status(response.status).json({
          error: `llama-server returned ${response.status}`,
          details: text,
        });
        return;
      }

      const data = await response.json();
      res.json(data);
    } catch (err) {
      handleProxyError(err, res);
    }
  });

  // Chat (streaming) — /v1/chat/completions with SSE
  // llama-server sends OpenAI-compatible SSE: data: {"choices":[{"delta":{"content":"..."}}]}
  // We normalize to the app's internal format for the frontend
  app.post('/api/llamacpp/chat/stream', async (req: Request, res: Response) => {
    try {
      const url = getServerUrl(req);
      const body = { ...req.body, stream: true };

      const response = await fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        res.status(response.status).json({
          error: `llama-server returned ${response.status}`,
          details: text,
        });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      if (!response.body) {
        res.status(500).json({ error: 'No response body from llama-server' });
        return;
      }

      // Parse OpenAI SSE and re-emit as normalized events (same format as dreamer proxy)
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const payload = line.slice(6).trim();
            if (payload === '[DONE]') {
              res.write('data: {"done":true}\n\n');
              continue;
            }
            try {
              const chunk = JSON.parse(payload);
              const delta = chunk.choices?.[0]?.delta;
              if (!delta) continue;

              // Text content
              if (delta.content) {
                res.write(`data: ${JSON.stringify({ content: delta.content })}\n\n`);
              }

              // Tool calls (if llama-server returns them)
              if (delta.tool_calls) {
                for (const tc of delta.tool_calls) {
                  if (tc.function?.name) {
                    res.write(`data: ${JSON.stringify({
                      tool_call: {
                        id: tc.id || `call_${Date.now()}`,
                        index: tc.index ?? 0,
                        name: tc.function.name,
                        arguments: tc.function.arguments || '',
                      },
                    })}\n\n`);
                  } else if (tc.function?.arguments) {
                    res.write(`data: ${JSON.stringify({
                      tool_call_delta: {
                        index: tc.index ?? 0,
                        arguments: tc.function.arguments,
                      },
                    })}\n\n`);
                  }
                }
              }

              // Finish reason
              if (chunk.choices?.[0]?.finish_reason === 'tool_calls') {
                res.write(`data: ${JSON.stringify({ finish_reason: 'tool_calls' })}\n\n`);
              }
            } catch { /* skip unparseable lines */ }
          }
        }
      } catch { /* client disconnected */ }
      finally {
        reader.releaseLock();
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        handleProxyError(err, res);
      }
    }
  });

  // Load model — spawn llama-server with a GGUF file
  app.post('/api/llamacpp/load', async (req: Request, res: Response) => {
    const { modelPath, port = 8080, ngl = -1, contextSize = 4096 } = req.body;

    if (!modelPath) {
      res.status(400).json({ error: 'modelPath is required' });
      return;
    }

    // Kill existing managed process if any
    if (managedProcess) {
      managedProcess.kill('SIGTERM');
      managedProcess = null;
      managedModel = null;
    }

    try {
      const args = [
        '-m', modelPath,
        '--port', String(port),
        '-ngl', String(ngl),
        '-c', String(contextSize),
        '--host', '0.0.0.0',
      ];

      const proc = spawn(LLAMA_SERVER_BIN, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      });

      managedProcess = proc;
      managedModel = modelPath;
      managedPort = port;
      managedGpuLayers = ngl;

      // Wait for server to be ready (poll /health)
      const serverUrl = `http://localhost:${port}`;
      let ready = false;
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 1000));
        try {
          const healthRes = await fetch(`${serverUrl}/health`, {
            signal: AbortSignal.timeout(2000),
          });
          if (healthRes.ok) {
            ready = true;
            break;
          }
        } catch {
          // Not ready yet
        }
      }

      if (!ready) {
        proc.kill('SIGTERM');
        managedProcess = null;
        managedModel = null;
        res.status(504).json({ error: 'llama-server failed to start within 30 seconds' });
        return;
      }

      proc.on('exit', (code) => {
        if (managedProcess === proc) {
          managedProcess = null;
          managedModel = null;
          managedPort = null;
          managedGpuLayers = null;
        }
        console.log(`[llamacpp] llama-server exited with code ${code}`);
      });

      res.json({
        success: true,
        model: modelPath,
        port,
        ngl,
        contextSize,
        url: serverUrl,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start llama-server';
      res.status(500).json({ error: msg });
    }
  });

  // Stop managed llama-server
  app.post('/api/llamacpp/stop', (_req: Request, res: Response) => {
    if (!managedProcess) {
      res.json({ success: true, message: 'No managed process running' });
      return;
    }

    managedProcess.kill('SIGTERM');
    managedProcess = null;
    managedModel = null;
    managedPort = null;
    managedGpuLayers = null;
    res.json({ success: true, message: 'llama-server stopped' });
  });

  // Status — is llama-server running, what model, etc.
  app.get('/api/llamacpp/status', async (req: Request, res: Response) => {
    const url = getServerUrl(req);
    const managed = managedProcess !== null;

    let serverRunning = false;
    let healthData: Record<string, unknown> = {};

    try {
      const healthRes = await fetch(`${url}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (healthRes.ok) {
        serverRunning = true;
        healthData = await healthRes.json() as Record<string, unknown>;
      }
    } catch {
      // Not running
    }

    res.json({
      running: serverRunning,
      managed,
      model: managedModel,
      port: managedPort,
      ngl: managedGpuLayers,
      url,
      ...healthData,
    });
  });
}

/**
 * Handle proxy errors with user-friendly messages.
 */
function handleProxyError(err: unknown, res: Response) {
  const message = err instanceof Error ? err.message : 'Unknown proxy error';

  if (message.includes('timeout') || message.includes('TimeoutError')) {
    res.status(504).json({
      error: 'Connection timed out',
      details: 'Could not reach llama-server. Make sure it is running.',
    });
  } else if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
    res.status(502).json({
      error: 'Cannot connect to llama-server',
      details: 'The server refused the connection. Start llama-server or check the URL.',
    });
  } else {
    res.status(500).json({
      error: 'Proxy error',
      details: message,
    });
  }
}
