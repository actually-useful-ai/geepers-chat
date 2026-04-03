#!/usr/bin/env node

// src/server/server.ts
import express from "express";
import path from "path";
import { fileURLToPath } from "url";

// src/server/html.ts
function getHtml(providers, mode) {
  const firstProvider = providers[0]?.name ?? "xai";
  const availableNames = JSON.stringify(providers.map((p) => p.name));
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Geepers Chat</title>
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: #09090b; }
    #app { height: 100%; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script src="/dist/index.iife.global.js"></script>
  <script>
    (function() {
      var chat = new GChat.ChatUI('#app', {
        gateway: '',
        apiKey: 'local',
        provider: '${firstProvider}',
        theme: 'dark',
      });

      // Filter dropdown to only show available providers
      var available = new Set(${availableNames});
      var select = document.querySelector('.gchat-provider-select');
      if (select) {
        Array.from(select.options).forEach(function(opt) {
          if (!available.has(opt.value)) opt.remove();
        });
      }
    })();
  </script>
</body>
</html>`;
}

// src/server/providers.ts
var OPENAI_COMPAT = {
  openai: { baseURL: "https://api.openai.com/v1", envKeys: ["OPENAI_API_KEY"] },
  xai: { baseURL: "https://api.x.ai/v1", envKeys: ["XAI_API_KEY", "GROK_API_KEY"] },
  groq: { baseURL: "https://api.groq.com/openai/v1", envKeys: ["GROQ_API_KEY"] },
  perplexity: { baseURL: "https://api.perplexity.ai", envKeys: ["PERPLEXITY_API_KEY"] },
  mistral: { baseURL: "https://api.mistral.ai/v1", envKeys: ["MISTRAL_API_KEY"] },
  huggingface: { baseURL: "https://router.huggingface.co/v1", envKeys: ["HF_API_KEY", "HUGGINGFACE_API_KEY"] }
};
async function* streamOpenAICompat(provider, model, messages, apiKey) {
  const { default: OpenAI } = await import("openai");
  const config = OPENAI_COMPAT[provider];
  const client = new OpenAI({ apiKey, baseURL: config.baseURL });
  const stream = await client.chat.completions.create({
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true
  });
  for await (const chunk of stream) {
    const content = chunk.choices[0]?.delta?.content;
    if (content) yield content;
  }
}
async function* streamAnthropic(model, messages, apiKey) {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey });
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  const chatMessages = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
  const stream = client.messages.stream({
    model,
    messages: chatMessages,
    max_tokens: 4096,
    ...systemParts.length ? { system: systemParts.join("\n\n") } : {}
  });
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      yield event.delta.text;
    }
  }
}
async function* streamGemini(model, messages, apiKey) {
  const contents = messages.filter((m) => m.role !== "system").map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  const body = { contents };
  if (systemParts.length) {
    body.systemInstruction = { parts: [{ text: systemParts.join("\n\n") }] };
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`Gemini API error: ${res.status} ${await res.text()}`);
  yield* parseSSEStream(res, (parsed) => {
    return parsed?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  });
}
async function* streamCohere(model, messages, apiKey) {
  const res = await fetch("https://api.cohere.com/v2/chat", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true
    })
  });
  if (!res.ok) throw new Error(`Cohere API error: ${res.status} ${await res.text()}`);
  yield* parseSSEStream(res, (parsed) => {
    if (parsed?.type === "content-delta") {
      return parsed?.delta?.message?.content?.text || "";
    }
    return "";
  });
}
async function* streamOllama(model, messages) {
  const host = process.env.OLLAMA_HOST || "http://localhost:11434";
  const res = await fetch(`${host}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true
    })
  });
  if (!res.ok) throw new Error(`Ollama error: ${res.status} ${await res.text()}`);
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed.message?.content) yield parsed.message.content;
      } catch {
      }
    }
  }
}
async function* parseSSEStream(res, extract) {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6).trim();
      if (data === "[DONE]") return;
      try {
        const parsed = JSON.parse(data);
        const text = extract(parsed);
        if (text) yield text;
      } catch {
      }
    }
  }
}
async function* streamChat(provider, model, messages, apiKey) {
  if (provider in OPENAI_COMPAT) {
    yield* streamOpenAICompat(provider, model, messages, apiKey);
  } else if (provider === "anthropic") {
    yield* streamAnthropic(model, messages, apiKey);
  } else if (provider === "gemini") {
    yield* streamGemini(model, messages, apiKey);
  } else if (provider === "cohere") {
    yield* streamCohere(model, messages, apiKey);
  } else if (provider === "ollama") {
    yield* streamOllama(model, messages);
  } else {
    throw new Error(`Unknown provider: ${provider}`);
  }
}

// src/server/gateway.ts
async function proxyToGateway(req, res, gatewayUrl) {
  const apiKey = process.env.GATEWAY_API_KEY || "";
  try {
    const upstream = await fetch(`${gatewayUrl}/llm/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey
      },
      body: JSON.stringify({ ...req.body, stream: true })
    });
    if (!upstream.ok) {
      const text = await upstream.text();
      res.status(upstream.status).json({ error: text });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    const reader = upstream.body?.getReader();
    if (!reader) {
      res.write(`data: ${JSON.stringify({ error: "No response body" })}

`);
      res.end();
      return;
    }
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(decoder.decode(value, { stream: true }));
    }
    res.end();
  } catch (error) {
    res.write(`data: ${JSON.stringify({ error: String(error) })}

`);
    res.end();
  }
}

// src/server/detect.ts
var PROVIDER_ENV_MAP = {
  openai: { keys: ["OPENAI_API_KEY"], label: "OpenAI GPT-5.4", model: "gpt-5.4" },
  anthropic: { keys: ["ANTHROPIC_API_KEY"], label: "Claude Sonnet 4.6", model: "claude-sonnet-4-6" },
  xai: { keys: ["XAI_API_KEY", "GROK_API_KEY"], label: "xAI Grok 4", model: "grok-4" },
  mistral: { keys: ["MISTRAL_API_KEY"], label: "Mistral Large", model: "mistral-large-latest" },
  cohere: { keys: ["COHERE_API_KEY"], label: "Cohere Command R+", model: "command-r-plus-08-2024" },
  gemini: { keys: ["GEMINI_API_KEY"], label: "Google Gemini 2.5", model: "gemini-2.5-flash" },
  perplexity: { keys: ["PERPLEXITY_API_KEY"], label: "Perplexity Sonar Pro", model: "sonar-pro" },
  groq: { keys: ["GROQ_API_KEY"], label: "Groq", model: "llama-3.3-70b-versatile" },
  huggingface: { keys: ["HF_API_KEY", "HUGGINGFACE_API_KEY"], label: "HuggingFace Qwen 3.5", model: "Qwen/Qwen3.5-9B" }
};
function detectProviders() {
  const found = [];
  for (const [name, config] of Object.entries(PROVIDER_ENV_MAP)) {
    for (const envKey of config.keys) {
      if (process.env[envKey]) {
        found.push({
          name,
          label: config.label,
          model: config.model,
          envKey
        });
        break;
      }
    }
  }
  return found;
}
async function checkOllama(host = "http://localhost:11434") {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${host}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    if (res.ok) {
      return { name: "ollama", label: "Ollama (Local)", model: "llama3.2:3b", envKey: "" };
    }
  } catch {
  }
  return null;
}
function resolveApiKey(provider) {
  const config = PROVIDER_ENV_MAP[provider];
  if (!config) return "";
  for (const envKey of config.keys) {
    if (process.env[envKey]) return process.env[envKey];
  }
  return "";
}

// src/server/server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
function createServer(config) {
  const app = express();
  app.use(express.json());
  app.get("/dist/index.iife.global.js", (_req, res) => {
    const iifePath = path.join(__dirname, "index.iife.global.js");
    res.sendFile(iifePath);
  });
  app.get("/", (_req, res) => {
    res.type("html").send(getHtml(config.providers, config.mode));
  });
  app.get("/providers", (_req, res) => {
    res.json(config.providers.map((p) => ({
      name: p.name,
      label: p.label,
      model: p.model
    })));
  });
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      mode: config.mode,
      providers: config.providers.map((p) => p.name)
    });
  });
  app.post("/llm/chat", async (req, res) => {
    const { provider, model, messages } = req.body;
    if (config.mode === "gateway") {
      return proxyToGateway(req, res, config.gatewayUrl);
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    const apiKey = resolveApiKey(provider);
    if (!apiKey && provider !== "ollama") {
      res.write(`data: ${JSON.stringify({ error: `No API key found for ${provider}` })}

`);
      res.end();
      return;
    }
    try {
      for await (const chunk of streamChat(provider, model, messages, apiKey)) {
        res.write(`data: ${JSON.stringify({ content: chunk })}

`);
      }
      res.write(`data: ${JSON.stringify({ done: true })}

`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      res.write(`data: ${JSON.stringify({ error: msg })}

`);
    }
    res.end();
  });
  return app;
}

// src/server/cli.ts
import { exec } from "child_process";
import { platform } from "os";
import net from "net";
function parseArgs() {
  const args = process.argv.slice(2);
  let port = 3456;
  let gateway = null;
  let noOpen = false;
  let host = "127.0.0.1";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--port" && args[i + 1]) {
      port = parseInt(args[++i], 10);
    } else if (arg === "--gateway") {
      gateway = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : "https://api.dr.eamer.dev/v1";
    } else if (arg === "--no-open") {
      noOpen = true;
    } else if (arg === "--host" && args[i + 1]) {
      host = args[++i];
    } else if (arg === "--help" || arg === "-h") {
      console.log(`
  @geepers/chat \u2014 Multi-provider LLM chat

  Usage: npx @geepers/chat [options]

  Options:
    --port <n>       Port to listen on (default: 3456)
    --host <addr>    Bind address (default: 127.0.0.1)
    --gateway [url]  Use gateway mode (default: https://api.dr.eamer.dev/v1)
    --no-open        Don't open browser automatically
    --help           Show this help

  Environment:
    Set provider API keys to enable direct mode:
      OPENAI_API_KEY, ANTHROPIC_API_KEY, XAI_API_KEY,
      MISTRAL_API_KEY, COHERE_API_KEY, GEMINI_API_KEY,
      PERPLEXITY_API_KEY, GROQ_API_KEY, HF_API_KEY

    Or use gateway mode:
      GATEWAY_API_KEY    Key for the gateway API
`);
      process.exit(0);
    }
  }
  return { port, gateway, noOpen, host };
}
function isPortAvailable(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close();
      resolve(true);
    });
    server.listen(port, host);
  });
}
async function findPort(preferred, host) {
  for (let p = preferred; p < preferred + 20; p++) {
    if (await isPortAvailable(p, host)) return p;
  }
  return 0;
}
function openBrowser(url) {
  const os = platform();
  const cmd = os === "darwin" ? "open" : os === "win32" ? "start" : "xdg-open";
  exec(`${cmd} ${url}`, () => {
  });
}
async function main() {
  const opts = parseArgs();
  const providers = detectProviders();
  const ollama = await checkOllama(process.env.OLLAMA_HOST);
  if (ollama) providers.push(ollama);
  const mode = opts.gateway || providers.length === 0 ? "gateway" : "direct";
  const gatewayUrl = opts.gateway || "https://api.dr.eamer.dev/v1";
  const port = await findPort(opts.port, opts.host);
  const config = {
    port,
    host: opts.host,
    mode,
    providers,
    gatewayUrl,
    openBrowser: !opts.noOpen
  };
  const app = createServer(config);
  app.listen(port, opts.host, () => {
    const url = `http://${opts.host === "0.0.0.0" ? "localhost" : opts.host}:${port}`;
    console.log(`
  \x1B[1m@geepers/chat\x1B[0m

  Mode:      ${mode === "direct" ? `Direct (${providers.length} provider${providers.length !== 1 ? "s" : ""})` : `Gateway (${gatewayUrl})`}
  Providers: ${providers.length > 0 ? providers.map((p) => p.name).join(", ") : "none (gateway handles routing)"}
  URL:       ${url}

  Press Ctrl+C to stop
`);
    if (config.openBrowser) openBrowser(url);
  });
}
main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
