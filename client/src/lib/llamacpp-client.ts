// ============================================================
// llama.cpp Client — Frontend API client for llama-server
// All requests go through /api/llamacpp/* on our server
// Uses the same SSE normalized format as dreamer-client
// ============================================================

import type { AppSettings } from './types';
import type { DreamerStreamEvent } from './dreamer-client';
import { apiUrl } from './api-base';

export interface LlamaCppConfig {
  baseUrl?: string;
  ngl?: number;
  modelPath?: string;
  contextSize?: number;
}

export interface LlamaCppModel {
  id: string;
  object: string;
  owned_by: string;
}

export interface LlamaCppStatus {
  running: boolean;
  managed: boolean;
  model: string | null;
  port: number | null;
  ngl: number | null;
  url: string;
}

export class LlamaCppClient {
  private serverUrl: string;
  private ngl: number;
  private modelPath: string;
  private contextSize: number;

  constructor() {
    this.serverUrl = 'http://localhost:8080';
    this.ngl = -1;
    this.modelPath = '';
    this.contextSize = 4096;
  }

  configure(config: LlamaCppConfig) {
    if (config.baseUrl !== undefined) this.serverUrl = config.baseUrl.replace(/\/$/, '');
    if (config.ngl !== undefined) this.ngl = config.ngl;
    if (config.modelPath !== undefined) this.modelPath = config.modelPath;
    if (config.contextSize !== undefined) this.contextSize = config.contextSize;
  }

  private getHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-llamacpp-url': this.serverUrl,
    };
  }

  async checkConnection(): Promise<boolean> {
    try {
      const res = await fetch(apiUrl('/api/llamacpp/health'), {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const data = await res.json();
      return data.connected === true;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<LlamaCppModel[]> {
    try {
      const res = await fetch(apiUrl('/api/llamacpp/models'), {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.data || [];
    } catch {
      return [];
    }
  }

  async getStatus(): Promise<LlamaCppStatus> {
    try {
      const res = await fetch(apiUrl('/api/llamacpp/status'), {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error('Failed to get status');
      return await res.json();
    } catch {
      return { running: false, managed: false, model: null, port: null, ngl: null, url: this.serverUrl };
    }
  }

  async loadModel(modelPath: string, options?: { port?: number; ngl?: number; contextSize?: number }): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await fetch(apiUrl('/api/llamacpp/load'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelPath,
          port: options?.port || 8080,
          ngl: options?.ngl ?? this.ngl,
          contextSize: options?.contextSize ?? this.contextSize,
        }),
      });
      const data = await res.json();
      if (!res.ok) return { success: false, error: data.error };
      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to load model' };
    }
  }

  async stopServer(): Promise<void> {
    await fetch(apiUrl('/api/llamacpp/stop'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }).catch(() => {});
  }

  /**
   * Stream chat using the normalized SSE format (same as dreamer-client).
   * This allows ChatContext to handle llamacpp streaming identically to dreamer.
   */
  async *streamChat(
    messages: Array<{ role: string; content: string }>,
    options: {
      model?: string;
      temperature?: number;
      maxTokens?: number;
    },
    signal?: AbortSignal,
  ): AsyncGenerator<DreamerStreamEvent> {
    const body = {
      model: options.model || 'default',
      messages,
      temperature: options.temperature,
      max_tokens: options.maxTokens,
    };

    const res = await fetch(apiUrl('/api/llamacpp/chat/stream'), {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(data.error || data.details || `llama-server error (${res.status})`);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('No response body');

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
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const json = trimmed.slice(6);
          if (!json) continue;
          try {
            yield JSON.parse(json);
          } catch {
            // Skip malformed
          }
        }
      }

      if (buffer.trim().startsWith('data: ')) {
        try {
          yield JSON.parse(buffer.trim().slice(6));
        } catch {
          // Skip
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Build an OpenAI-compatible chat request from the app's message format.
   */
  buildMessages(
    messages: Array<{ role: string; content: string; images?: string[] }>,
    settings: AppSettings,
  ): Array<{ role: string; content: string }> {
    const result: Array<{ role: string; content: string }> = [];

    if (settings.systemPrompt) {
      result.push({ role: 'system', content: settings.systemPrompt });
    }

    for (const m of messages) {
      if (m.role === 'system') continue;
      result.push({ role: m.role, content: m.content });
    }

    return result;
  }
}

// Singleton client
export const llamaCppClient = new LlamaCppClient();
