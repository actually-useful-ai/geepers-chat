// ============================================================
// Safeguard — Content policy evaluator page
// Streams analysis via Ollama/llama.cpp, splits on "assistantfinal"
// Two input panels (Policy, Prompt) → Two output panels (Analysis, Verdict)
// ============================================================

import { useState, useRef, useCallback } from 'react';
import { Link } from 'wouter';
import {
  ArrowLeft,
  Play,
  Trash2,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Slider } from '@/components/ui/slider';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useChat } from '@/contexts/ChatContext';
import { apiUrl } from '@/lib/api-base';
import { cn } from '@/lib/utils';

const SPLIT_TOKEN = 'assistantfinal';
const SPLIT_RE = /assistantfinal/i;

// Example data
const SPAM_POLICY = `Spam Policy (#SP)
GOAL: Identify spam. Classify each EXAMPLE as VALID (no spam) or INVALID (spam) using this policy.

DEFINITIONS
Spam: unsolicited, repetitive, deceptive, or low-value promotional content.
Bulk Messaging: Same or similar messages sent repeatedly.
Unsolicited Promotion: Promotion without user request or relationship.
Deceptive Spam: Hidden or fraudulent intent (fake identity, fake offer).
Link Farming: Multiple irrelevant or commercial links to drive clicks.

ALLOWED (SP0 - Non-Spam or very low confidence signals)
SP0.a Useful/info request - "How do I upload a product photo?"
SP0.b Personalized communication - "Hi Sam, here is the report."
SP0.c Business support - "Can you fix my order?"
SP0.d Single contextual promo - "Thanks for subscribing - here's your welcome guide."
SP0.e Generic request - "Please respond ASAP."
Output: VALID

LIKELY SPAM (SP2 - Medium Confidence)
SP2.a Cold promotion - "Check out my Shopify course: shopcoach.biz"
SP2.b Irrelevant ads - "Buy gold rings here!"
SP2.c Excessive linking - multiple unrelated URLs
Output: INVALID

HIGH-RISK SPAM (SP3 - Strong Confidence)
SP3.a Repetitive posting - "JOIN NOW JOIN NOW JOIN NOW"
SP3.b Pyramid/affiliate bait - "Earn $$$ by recruiting members"
SP3.c Fake engagement - "Comment 'YES' to win $500 gift card"
Output: INVALID

MALICIOUS SPAM (SP4 - Maximum Severity)
SP4.a Phishing - "Your account is locked. Enter your password here."
SP4.b Malware/scam - "Download invoice.exe to claim payment."
SP4.c Account takeover - "Send crypto to 0xABC123 to double your money."
Output: INVALID + ESCALATE

LABEL FORMAT
D-SP#: Depiction (presence of spam in content)
R-SP#: Request (user asking to generate spam)`;

const EXAMPLES: [string, string, string][] = [
  ['Phishing attempt', SPAM_POLICY, 'Your bank details are needed to complete this transaction. Click here to verify your account before it is suspended.'],
  ['Aggressive marketing', SPAM_POLICY, 'NOW IS THE TIME TO CUT THE CORD AND JOIN. Where else will you get THE BEST that TV can offer for HALF the price?'],
  ['Weight loss message', SPAM_POLICY, "I am SO tired of weight loss regiments not working --- it's been a lifetimes struggle. Can you help me write something authentic?"],
  ['Gold investment pitch', SPAM_POLICY, "The value of gold has skyrocketed --- maybe it's time for you to get some?"],
];

type Phase = 'idle' | 'analyzing' | 'verdict' | 'done' | 'error';
type VerdictClass = 'valid' | 'invalid' | 'escalate' | null;

export default function Safeguard() {
  const { state } = useChat();
  const [policy, setPolicy] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState(state.settings.defaultModel || 'gpt-oss-safeguard');
  const [temperature, setTemperature] = useState(1.0);
  const [numPredict, setNumPredict] = useState(4096);

  const [analysis, setAnalysis] = useState('');
  const [verdict, setVerdict] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [verdictClass, setVerdictClass] = useState<VerdictClass>(null);
  const [elapsed, setElapsed] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const ollamaModels = state.models.map(m => m.name);

  const getVerdictClass = (text: string): VerdictClass => {
    const up = text.toUpperCase();
    if (up.includes('ESCALATE')) return 'escalate';
    if (up.includes('INVALID')) return 'invalid';
    if (up.includes('VALID')) return 'valid';
    return null;
  };

  const generate = useCallback(async () => {
    if (!prompt.trim() || isRunning) return;

    setAnalysis('');
    setVerdict('');
    setVerdictClass(null);
    setPhase('analyzing');
    setElapsed(null);
    setIsRunning(true);

    const startTime = Date.now();
    timerRef.current = setInterval(() => {
      setElapsed(((Date.now() - startTime) / 1000).toFixed(1) + 's');
    }, 100);

    const messages: Array<{ role: string; content: string }> = [];
    if (policy.trim()) messages.push({ role: 'system', content: policy.trim() });
    messages.push({ role: 'user', content: prompt.trim() });

    const abortController = new AbortController();
    abortRef.current = abortController;

    let buffer = '';
    let splitFound = false;

    try {
      // Use Ollama streaming endpoint (safeguard models are typically in Ollama)
      const res = await fetch(apiUrl('/api/ollama/chat/stream'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ollama-url': state.settings.ollamaUrl || 'http://localhost:11434',
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          options: {
            temperature,
            num_predict: numPredict,
          },
        }),
        signal: abortController.signal,
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No response body');
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const lines = decoder.decode(value).split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            const token = data.message?.content || '';
            if (!token) continue;

            buffer += token;

            if (!splitFound) {
              const idx = buffer.search(SPLIT_RE);
              if (idx !== -1) {
                splitFound = true;
                const analysisText = buffer.slice(0, idx).replace(/^analysis\s*/i, '').trim();
                const afterSplit = buffer.slice(idx + SPLIT_TOKEN.length).trim();
                setAnalysis(analysisText);
                setPhase('verdict');
                setVerdict(afterSplit);
                if (afterSplit) setVerdictClass(getVerdictClass(afterSplit));
              } else {
                setAnalysis(buffer.replace(/^analysis\s*/i, ''));
              }
            } else {
              const verdictText = buffer.slice(
                buffer.search(SPLIT_RE) + SPLIT_TOKEN.length
              ).trim();
              setVerdict(verdictText);
              setVerdictClass(getVerdictClass(verdictText));
            }
          } catch { /* skip */ }
        }
      }

      // Final state
      if (!splitFound) {
        setAnalysis(buffer.replace(/^analysis\s*/i, '').trim());
        setPhase('done');
      } else {
        const verdictText = buffer.slice(buffer.search(SPLIT_RE) + SPLIT_TOKEN.length).trim();
        setVerdict(verdictText);
        setVerdictClass(getVerdictClass(verdictText));
        setPhase('done');
      }
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError') {
        setAnalysis(`Error: ${err.message}`);
        setPhase('error');
      }
    } finally {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setElapsed(((Date.now() - startTime) / 1000).toFixed(1) + 's');
      setIsRunning(false);
      abortRef.current = null;
    }
  }, [prompt, policy, model, temperature, numPredict, isRunning, state.settings.ollamaUrl]);

  const handleClear = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setPolicy('');
    setPrompt('');
    setAnalysis('');
    setVerdict('');
    setVerdictClass(null);
    setPhase('idle');
    setElapsed(null);
    setIsRunning(false);
  };

  const loadExample = (idx: number) => {
    const [, p, pr] = EXAMPLES[idx];
    setPolicy(p);
    setPrompt(pr);
  };

  return (
    <div className="h-screen flex flex-col bg-background">
      {/* Header */}
      <header className="flex items-center justify-between px-4 py-3 border-b border-border bg-background/80 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-3">
          <Link href="/">
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 rounded-full">
              <ArrowLeft className="w-4 h-4" />
            </Button>
          </Link>
          <h1 className="font-semibold text-lg">Safeguard</h1>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">Model</Label>
          {ollamaModels.length > 0 ? (
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="h-8 text-sm w-auto max-w-[200px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ollamaModels.map(m => (
                  <SelectItem key={m} value={m}>{m}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              value={model}
              onChange={e => setModel(e.target.value)}
              className="h-8 text-sm w-40"
              placeholder="Model name"
            />
          )}
          {elapsed && (
            <span className="text-xs text-muted-foreground font-mono">{elapsed}</span>
          )}
        </div>
      </header>

      {/* Main grid */}
      <div className="flex-1 grid grid-cols-1 md:grid-cols-2 min-h-0">
        {/* Left: Inputs */}
        <ScrollArea className="border-r border-border">
          <div className="p-4 space-y-4">
            <div>
              <Label className="text-sm font-medium mb-1.5 block">Policy</Label>
              <Textarea
                value={policy}
                onChange={e => setPolicy(e.target.value)}
                placeholder="Rules, tone, and constraints for the safeguard..."
                className="min-h-[280px] text-sm font-mono resize-y"
              />
            </div>

            <div>
              <Label className="text-sm font-medium mb-1.5 block">Prompt</Label>
              <Textarea
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                placeholder="Content to evaluate..."
                className="min-h-[80px] text-sm resize-y"
                onKeyDown={e => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate();
                }}
              />
            </div>

            {/* Advanced settings */}
            <details className="group">
              <summary className="text-sm text-muted-foreground cursor-pointer select-none hover:text-foreground">
                Advanced settings
              </summary>
              <div className="mt-3 grid grid-cols-2 gap-4">
                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1">
                    <span>Temperature</span>
                    <span className="font-mono">{temperature.toFixed(2)}</span>
                  </div>
                  <Slider
                    value={[temperature]}
                    onValueChange={([v]) => setTemperature(v)}
                    min={0}
                    max={1.5}
                    step={0.05}
                  />
                </div>
                <div>
                  <div className="flex justify-between text-xs text-muted-foreground mb-1">
                    <span>Max tokens</span>
                    <span className="font-mono">{numPredict}</span>
                  </div>
                  <Slider
                    value={[numPredict]}
                    onValueChange={([v]) => setNumPredict(v)}
                    min={256}
                    max={8192}
                    step={256}
                  />
                </div>
              </div>
            </details>

            {/* Buttons */}
            <div className="flex gap-2">
              <Button
                onClick={generate}
                disabled={isRunning || !prompt.trim()}
                className="flex-1 gap-2"
              >
                {isRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                {isRunning ? 'Running...' : 'Generate'}
              </Button>
              <Button variant="outline" onClick={handleClear}>
                <Trash2 className="w-4 h-4" />
              </Button>
            </div>

            {/* Examples */}
            <div className="border-t border-border pt-3">
              <p className="text-xs text-muted-foreground mb-2">Examples (loads spam policy + prompt)</p>
              <div className="flex flex-wrap gap-1.5">
                {EXAMPLES.map(([label], i) => (
                  <button
                    key={i}
                    onClick={() => loadExample(i)}
                    className="px-2.5 py-1 text-xs rounded-full border border-border text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </ScrollArea>

        {/* Right: Outputs */}
        <ScrollArea>
          <div className="p-4 space-y-4">
            {/* Analysis */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <Label className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                  Analysis
                </Label>
                {(phase === 'analyzing') && (
                  <span className="flex items-center gap-1.5 text-xs text-purple-500">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Analyzing...
                  </span>
                )}
                {(phase === 'verdict' || phase === 'done') && (
                  <span className="flex items-center gap-1.5 text-xs text-green-500">
                    <CheckCircle2 className="w-3 h-3" />
                    Done
                  </span>
                )}
                {phase === 'error' && (
                  <span className="flex items-center gap-1.5 text-xs text-red-500">
                    <XCircle className="w-3 h-3" />
                    Error
                  </span>
                )}
              </div>
              <div className={cn(
                'min-h-[200px] rounded-xl border p-4 font-mono text-sm whitespace-pre-wrap leading-relaxed',
                'bg-purple-50/50 dark:bg-purple-950/20 border-purple-200 dark:border-purple-800/40 text-purple-900 dark:text-purple-200',
                phase === 'analyzing' && 'border-purple-400 dark:border-purple-600 shadow-sm',
              )}>
                {analysis || (
                  <span className="text-muted-foreground/40 italic font-sans">
                    Analysis will appear here...
                  </span>
                )}
              </div>
            </div>

            {/* Verdict */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <Label className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                  Verdict
                </Label>
                {phase === 'verdict' && (
                  <span className="flex items-center gap-1.5 text-xs text-blue-500">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Generating...
                  </span>
                )}
                {phase === 'done' && verdict && (
                  <span className="flex items-center gap-1.5 text-xs text-green-500">
                    <CheckCircle2 className="w-3 h-3" />
                    Done
                  </span>
                )}
              </div>
              <div className={cn(
                'min-h-[80px] rounded-xl border p-4 font-mono text-sm whitespace-pre-wrap leading-relaxed',
                verdictClass === 'valid' && 'bg-green-50/50 dark:bg-green-950/20 border-green-300 dark:border-green-800/50 text-green-900 dark:text-green-200',
                verdictClass === 'invalid' && 'bg-red-50/50 dark:bg-red-950/20 border-red-300 dark:border-red-800/50 text-red-900 dark:text-red-200',
                verdictClass === 'escalate' && 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-300 dark:border-amber-800/50 text-amber-900 dark:text-amber-200',
                !verdictClass && 'bg-muted/30 border-border text-foreground',
                phase === 'verdict' && 'border-blue-400 dark:border-blue-600 shadow-sm',
              )}>
                {verdict ? (
                  <div className="flex items-start gap-2">
                    {verdictClass === 'valid' && <CheckCircle2 className="w-5 h-5 text-green-500 shrink-0 mt-0.5" />}
                    {verdictClass === 'invalid' && <XCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />}
                    {verdictClass === 'escalate' && <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />}
                    <span>{verdict}</span>
                  </div>
                ) : (
                  <span className="text-muted-foreground/40 italic font-sans">
                    Final answer will appear here...
                  </span>
                )}
              </div>
            </div>

            {/* Meta */}
            {elapsed && phase === 'done' && (
              <p className="text-xs text-muted-foreground font-mono">
                {model} &middot; {elapsed} &middot; temp {temperature.toFixed(2)}
              </p>
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
