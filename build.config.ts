/**
 * tsup build configuration for @geepers/chat
 *
 * Produces three outputs:
 *   dist/index.js       — ESM (tree-shakeable, primary)
 *   dist/index.cjs      — CommonJS (Node.js require() compatibility)
 *   dist/index.iife.js  — IIFE bundle (window.GChat for <script> tag use)
 *
 * Declaration files (.d.ts) are emitted alongside each output.
 */

import { defineConfig } from 'tsup';

export default defineConfig([
  // ESM + CJS (shared source, dual output)
  {
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    clean: true,
    splitting: false,
    treeshake: true,
    target: 'es2020',
    outDir: 'dist',
    // Treat @geepers/* as external so consumers control versions
    external: ['@geepers/sse', '@geepers/markdown'],
  },

  // IIFE — bundles all dependencies for <script> tag use
  {
    entry: { 'index.iife': 'src/index.ts' },
    format: ['iife'],
    globalName: 'GChat',
    dts: false,
    sourcemap: true,
    splitting: false,
    treeshake: true,
    target: 'es2020',
    outDir: 'dist',
    // Bundle dependencies for standalone IIFE
    noExternal: ['@geepers/sse', '@geepers/markdown'],
  },

  // CLI — server mode entry point (npx @geepers/chat)
  {
    entry: { cli: 'src/server/cli.ts' },
    format: ['esm'],
    dts: false,
    sourcemap: false,
    splitting: false,
    target: 'node18',
    platform: 'node',
    outDir: 'dist',
    external: ['express', 'openai', '@anthropic-ai/sdk'],
  },
]);
