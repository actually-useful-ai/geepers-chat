/**
 * @geepers/markdown
 * Markdown renderer for LLM chat output.
 * Wraps marked with syntax highlighting, table support, link sanitization,
 * and optional KaTeX for LaTeX math.
 */
export interface RenderOptions {
    /**
     * Enable syntax highlighting via highlight.js.
     * Requires highlight.js to be installed and available at runtime.
     * Default: true (gracefully degrades when hljs not present)
     */
    highlight?: boolean;
    /**
     * Enable table rendering.
     * Default: true
     */
    tables?: boolean;
    /**
     * Sanitize links — force target="_blank" and rel="noopener noreferrer"
     * on all anchor tags, and strip javascript: hrefs.
     * Default: true
     */
    sanitizeLinks?: boolean;
    /**
     * Enable KaTeX rendering for LaTeX math blocks.
     * Inline math: $...$ — Block math: $$...$$
     * Requires katex to be installed and available at runtime.
     * Default: false
     */
    math?: boolean;
    /**
     * Enable GitHub Flavored Markdown (tables, strikethrough, task lists).
     * Default: true
     */
    gfm?: boolean;
    /**
     * Convert single newlines to <br> tags.
     * Matches the soft-wrap behavior most chat UIs expect.
     * Default: true
     */
    breaks?: boolean;
}
interface HljsLike {
    highlight(code: string, opts: {
        language: string;
    }): {
        value: string;
    };
    highlightAuto(code: string): {
        value: string;
    };
    getLanguage(lang: string): unknown;
}
interface KatexLike {
    renderToString(latex: string, opts: {
        displayMode: boolean;
        throwOnError: boolean;
        output: string;
    }): string;
}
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
export declare function renderLLMMarkdown(text: string, options?: RenderOptions): string;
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
export declare function setHighlighter(instance: HljsLike): void;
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
export declare function setKatex(instance: KatexLike): void;
export type { HljsLike, KatexLike };
//# sourceMappingURL=index.d.ts.map