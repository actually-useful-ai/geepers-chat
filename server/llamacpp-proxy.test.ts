import { describe, expect, it, beforeEach, afterEach } from "vitest";
import express from "express";
import { registerLlamaCppProxy } from "./llamacpp-proxy";
import http from "http";

// We test the proxy by intercepting upstream calls at a real mock server,
// just like the ollama-proxy tests — no global fetch mocking needed.

function createMockLlamaServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, () => {
      const port = (server.address() as any).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => server.close(),
      });
    });
  });
}

function startProxy(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const app = express();
    app.use(express.json());
    registerLlamaCppProxy(app);
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => server.close(),
      });
    });
  });
}

describe("llamacpp-proxy", () => {
  let proxy: { url: string; close: () => void };

  beforeEach(async () => {
    proxy = await startProxy();
  });

  afterEach(() => {
    proxy.close();
  });

  // ------------------------------------------------------------------ health

  describe("GET /api/llamacpp/health", () => {
    it("returns connected:true when llama-server is reachable", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        expect(req.url).toBe("/health");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/health`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        expect(response.ok).toBe(true);
        const data = await response.json();
        expect(data.connected).toBe(true);
        expect(data.url).toBe(mockServer.url);
        expect(data.status).toBe("ok");
      } finally {
        mockServer.close();
      }
    });

    it("returns connected:false when llama-server is unreachable", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/health`, {
        headers: { "x-llamacpp-url": "http://127.0.0.1:19998" }, // nothing listening
      });

      const data = await response.json();
      expect(data.connected).toBe(false);
      expect(data.status).toBe(0);
    });

    it("returns connected:false when upstream returns non-ok", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "loading" }));
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/health`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        const data = await response.json();
        expect(data.connected).toBe(false);
        expect(data.status).toBe(503);
      } finally {
        mockServer.close();
      }
    });
  });

  // ------------------------------------------------------------------ models

  describe("GET /api/llamacpp/models", () => {
    it("proxies to /v1/models and returns model list", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        expect(req.url).toBe("/v1/models");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "llama-3-8b", object: "model" }],
          }),
        );
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/models`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        expect(response.ok).toBe(true);
        const data = await response.json();
        expect(data.data).toHaveLength(1);
        expect(data.data[0].id).toBe("llama-3-8b");
      } finally {
        mockServer.close();
      }
    });

    it("forwards upstream error status when models endpoint fails", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("Service Unavailable");
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/models`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        expect(response.status).toBe(503);
        const data = await response.json();
        expect(data.error).toContain("503");
      } finally {
        mockServer.close();
      }
    });

    it("returns 502 when llama-server is unreachable", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/models`, {
        headers: { "x-llamacpp-url": "http://127.0.0.1:19997" },
      });

      expect(response.status).toBe(502);
      const data = await response.json();
      expect(data.error).toBeTruthy();
    });
  });

  // ------------------------------------------------------------------ chat (non-streaming)

  describe("POST /api/llamacpp/chat", () => {
    it("proxies to /v1/chat/completions with stream:false and returns response", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        expect(req.method).toBe("POST");
        expect(req.url).toBe("/v1/chat/completions");

        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          const parsed = JSON.parse(body);
          expect(parsed.stream).toBe(false);
          expect(parsed.model).toBe("llama-3-8b");

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-123",
              object: "chat.completion",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "Hello there!" },
                  finish_reason: "stop",
                },
              ],
            }),
          );
        });
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/chat`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "llama-3-8b",
            messages: [{ role: "user", content: "Hi" }],
          }),
        });

        expect(response.ok).toBe(true);
        const data = await response.json();
        expect(data.choices[0].message.content).toBe("Hello there!");
      } finally {
        mockServer.close();
      }
    });

    it("forces stream:false even when client sends stream:true", async () => {
      let receivedBody: any;
      const mockServer = await createMockLlamaServer((req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          receivedBody = JSON.parse(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" } }],
            }),
          );
        });
      });

      try {
        await fetch(`${proxy.url}/api/llamacpp/chat`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "llama-3-8b",
            messages: [],
            stream: true, // client requests streaming — proxy must override
          }),
        });

        expect(receivedBody.stream).toBe(false);
      } finally {
        mockServer.close();
      }
    });

    it("forwards upstream error status for chat failures", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(422, { "Content-Type": "text/plain" });
        res.end("Unprocessable Entity");
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/chat`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model: "llama-3-8b", messages: [] }),
        });

        expect(response.status).toBe(422);
        const data = await response.json();
        expect(data.error).toContain("422");
      } finally {
        mockServer.close();
      }
    });
  });

  // ------------------------------------------------------------------ chat/stream (SSE)

  describe("POST /api/llamacpp/chat/stream", () => {
    it("parses OpenAI SSE from upstream and re-emits normalized events", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        expect(req.method).toBe("POST");
        expect(req.url).toBe("/v1/chat/completions");

        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          const parsed = JSON.parse(body);
          expect(parsed.stream).toBe(true);

          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            'data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}\n\n',
          );
          res.write(
            'data: {"choices":[{"delta":{"content":"lo!"},"finish_reason":null}]}\n\n',
          );
          res.write("data: [DONE]\n\n");
          res.end();
        });
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/chat/stream`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "llama-3-8b",
            messages: [{ role: "user", content: "Hi" }],
          }),
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain(
          "text/event-stream",
        );

        const text = await response.text();
        const lines = text
          .split("\n")
          .filter((l) => l.startsWith("data: "))
          .map((l) => JSON.parse(l.slice(6)));

        // Two content chunks + one done marker
        expect(lines).toHaveLength(3);
        expect(lines[0]).toEqual({ content: "Hel" });
        expect(lines[1]).toEqual({ content: "lo!" });
        expect(lines[2]).toEqual({ done: true });
      } finally {
        mockServer.close();
      }
    });

    it("emits tool_call events when upstream includes tool_calls in delta", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        // First delta: tool call with name
        res.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_abc","index":0,"function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
        );
        // Second delta: arguments fragment
        res.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"Paris\\"}"}}]},"finish_reason":null}]}\n\n',
        );
        // Finish reason chunk
        res.write(
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
        );
        res.write("data: [DONE]\n\n");
        res.end();
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/chat/stream`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model: "llama-3-8b", messages: [] }),
        });

        const text = await response.text();
        const events = text
          .split("\n")
          .filter((l) => l.startsWith("data: "))
          .map((l) => JSON.parse(l.slice(6)));

        const toolCallEvent = events.find((e) => e.tool_call);
        expect(toolCallEvent).toBeDefined();
        expect(toolCallEvent.tool_call.name).toBe("get_weather");
        expect(toolCallEvent.tool_call.id).toBe("call_abc");

        const argsDelta = events.find((e) => e.tool_call_delta);
        expect(argsDelta).toBeDefined();
        expect(argsDelta.tool_call_delta.arguments).toContain("Paris");

        const finishEvent = events.find((e) => e.finish_reason === "tool_calls");
        expect(finishEvent).toBeDefined();

        const doneEvent = events.find((e) => e.done === true);
        expect(doneEvent).toBeDefined();
      } finally {
        mockServer.close();
      }
    });

    it("returns upstream error status when stream request fails", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "internal error" }));
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/chat/stream`, {
          method: "POST",
          headers: {
            "x-llamacpp-url": mockServer.url,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model: "llama-3-8b", messages: [] }),
        });

        expect(response.status).toBe(500);
        const data = await response.json();
        expect(data.error).toContain("500");
      } finally {
        mockServer.close();
      }
    });
  });

  // ------------------------------------------------------------------ load

  describe("POST /api/llamacpp/load", () => {
    it("returns 400 when modelPath is missing", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/load`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain("modelPath");
    });

    it("returns 400 when body is empty", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/load`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port: 8080 }), // no modelPath
      });

      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain("modelPath");
    });
  });

  // ------------------------------------------------------------------ stop

  describe("POST /api/llamacpp/stop", () => {
    it("returns success when no managed process is running", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      expect(response.ok).toBe(true);
      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.message).toMatch(/No managed process/i);
    });
  });

  // ------------------------------------------------------------------ status

  describe("GET /api/llamacpp/status", () => {
    it("returns running:true and health data when server is reachable", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        expect(req.url).toBe("/health");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", slots_idle: 1 }));
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/status`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        expect(response.ok).toBe(true);
        const data = await response.json();
        expect(data.running).toBe(true);
        expect(data.managed).toBe(false); // no process spawned in tests
        expect(data.url).toBe(mockServer.url);
        expect(data.slots_idle).toBe(1); // health data merged into response
      } finally {
        mockServer.close();
      }
    });

    it("returns running:false when llama-server is unreachable", async () => {
      const response = await fetch(`${proxy.url}/api/llamacpp/status`, {
        headers: { "x-llamacpp-url": "http://127.0.0.1:19996" },
      });

      expect(response.ok).toBe(true);
      const data = await response.json();
      expect(data.running).toBe(false);
      expect(data.managed).toBe(false);
      expect(data.model).toBeNull();
    });

    it("uses x-llamacpp-url header to determine the server url", async () => {
      const mockServer = await createMockLlamaServer((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
      });

      try {
        const response = await fetch(`${proxy.url}/api/llamacpp/status`, {
          headers: { "x-llamacpp-url": mockServer.url },
        });

        const data = await response.json();
        expect(data.url).toBe(mockServer.url);
      } finally {
        mockServer.close();
      }
    });
  });
});
