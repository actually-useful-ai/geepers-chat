/**
 * @geepers/markdown
 * Markdown renderer for LLM chat output.
 * Wraps marked with syntax highlighting, table support, link sanitization,
 * and optional KaTeX for LaTeX math.
 */
import { marked } from 'marked';
// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------
/**
 * Detect highlight.js at runtime without a hard import — it's a peer dep.
 * Accepts an injected instance (for testing or SSR) or looks on globalThis.
 */
function resolveHljs() {
    if (typeof globalThis !== 'undefined' && globalThis.hljs) {
        return globalThis.hljs;
    }
    // Node.js / bundler environments: attempt dynamic require fallback
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return globalThis.__hljs_instance ?? undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Detect KaTeX at runtime without a hard import.
 */
function resolveKatex() {
    if (typeof globalThis !== 'undefined' && globalThis.katex) {
        return globalThis.katex;
    }
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return globalThis.__katex_instance ?? undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Pre-process text: replace LaTeX delimiters with placeholder tokens
 * so marked doesn't mangle them. We restore them after rendering.
 */
function extractMath(text) {
    const blocks = new Map();
    let idx = 0;
    // Block math first ($$...$$)
    const withBlockPlaceholders = text.replace(/\$\$([\s\S]+?)\$\$/g, (_match, inner) => {
        const key = `__MATH_BLOCK_${idx++}__`;
        blocks.set(key, inner);
        return key;
    });
    // Inline math ($...$) — avoid matching currency like $5 or $USD
    const withInlinePlaceholders = withBlockPlaceholders.replace(/\$([^$\n]+?)\$/g, (_match, inner) => {
        // Skip if it looks like a dollar amount (digit right after $)
        if (/^\d/.test(inner) || /\d$/.test(inner))
            return _match;
        const key = `__MATH_INLINE_${idx++}__`;
        blocks.set(key, inner);
        return key;
    });
    return { processed: withInlinePlaceholders, blocks };
}
/**
 * Replace math placeholders in the rendered HTML with KaTeX output.
 */
function restoreMath(html, blocks, katex) {
    let result = html;
    blocks.forEach((latex, key) => {
        const isBlock = key.startsWith('__MATH_BLOCK_');
        try {
            const rendered = katex.renderToString(latex, {
                displayMode: isBlock,
                throwOnError: false,
                output: 'html',
            });
            result = result.replace(key, rendered);
        }
        catch {
            // Leave the raw LaTeX if KaTeX fails
            result = result.replace(key, isBlock ? `$$${latex}$$` : `$${latex}$`);
        }
    });
    return result;
}
/**
 * Escape HTML entities in a string (used for code fallback).
 */
function escapeHtml(str) {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
/**
 * Strip javascript: scheme and data: URIs from href values.
 */
function sanitizeHref(href) {
    if (!href)
        return null;
    const trimmed = href.trim().toLowerCase();
    if (trimmed.startsWith('javascript:') || trimmed.startsWith('data:'))
        return null;
    return href;
}
// ---------------------------------------------------------------------------
// Renderer factory
// ---------------------------------------------------------------------------
function buildRenderer(opts, hljs) {
    const renderer = new marked.Renderer();
    // Code blocks
    if (opts.highlight) {
        renderer.code = (code, infostring, _escaped) => {
            const language = infostring?.split(/\s+/)[0]?.toLowerCase();
            let highlighted = escapeHtml(code);
            if (hljs) {
                if (language && hljs.getLanguage(language)) {
                    try {
                        highlighted = hljs.highlight(code, { language }).value;
                    }
                    catch {
                        try {
                            highlighted = hljs.highlightAuto(code).value;
                        }
                        catch {
                            // fall through to escaped plain text
                        }
                    }
                }
                else {
                    try {
                        highlighted = hljs.highlightAuto(code).value;
                    }
                    catch {
                        // fall through
                    }
                }
            }
            const langClass = language ? ` class="language-${language}"` : '';
            return `<pre><code${langClass}>${highlighted}</code></pre>\n`;
        };
    }
    // Inline code
    renderer.codespan = (text) => {
        return `<code class="inline-code">${escapeHtml(text)}</code>`;
    };
    // Links — sanitize and open externally
    if (opts.sanitizeLinks) {
        renderer.link = (href, title, text) => {
            const safeHref = sanitizeHref(href);
            if (!safeHref)
                return text;
            const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
            return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer"${titleAttr}>${text}</a>`;
        };
    }
    return renderer;
}
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Render LLM chat output as sanitized HTML.
 *
 * Works in the browser — returns an HTML string you can assign to `innerHTML`.
 * highlight.js and KaTeX are optional peer dependencies; the renderer degrades
 * gracefully when they're not present.
 *
 * @example
 * ```ts
 * import { renderLLMMarkdown } from '@geepers/markdown';
 *
 * el.innerHTML = renderLLMMarkdown(streamedText, { math: true });
 * ```
 */
export function renderLLMMarkdown(text, options = {}) {
    if (!text)
        return '';
    const opts = {
        highlight: options.highlight ?? true,
        tables: options.tables ?? true,
        sanitizeLinks: options.sanitizeLinks ?? true,
        math: options.math ?? false,
        gfm: options.gfm ?? true,
        breaks: options.breaks ?? true,
    };
    // Resolve optional peer deps
    const hljs = opts.highlight ? resolveHljs() : undefined;
    const katex = opts.math ? resolveKatex() : undefined;
    // Pre-process math before marked can mangle it
    let processText = text;
    let mathBlocks;
    if (opts.math && katex) {
        const extracted = extractMath(text);
        processText = extracted.processed;
        mathBlocks = extracted.blocks;
    }
    // Build marked config
    const renderer = buildRenderer(opts, hljs);
    const markedOpts = {
        renderer,
        gfm: opts.gfm,
        breaks: opts.breaks,
    };
    let html;
    try {
        // marked.parse is synchronous when no async extensions are used
        const result = marked.parse(processText, markedOpts);
        html = typeof result === 'string' ? result : String(result);
    }
    catch {
        // Last-resort fallback: plain-text escape
        html = escapeHtml(text).replace(/\n/g, '<br>');
    }
    // Restore math placeholders
    if (opts.math && katex && mathBlocks && mathBlocks.size > 0) {
        html = restoreMath(html, mathBlocks, katex);
    }
    return html;
}
/**
 * Inject a highlight.js instance explicitly — useful in SSR / Node.js
 * environments where globalThis.hljs isn't set.
 *
 * @example
 * ```ts
 * import hljs from 'highlight.js';
 * import { setHighlighter } from '@geepers/markdown';
 * setHighlighter(hljs);
 * ```
 */
export function setHighlighter(instance) {
    globalThis.__hljs_instance = instance;
}
/**
 * Inject a KaTeX instance explicitly.
 *
 * @example
 * ```ts
 * import katex from 'katex';
 * import { setKatex } from '@geepers/markdown';
 * setKatex(katex);
 * ```
 */
export function setKatex(instance) {
    globalThis.__katex_instance = instance;
}
//# sourceMappingURL=index.js.map