"""
Ollama Safeguard — local Gradio clone of openai/gpt-oss-safeguard-20b
Uses Ollama instead of the transformers pipeline (no 20B download needed).

Run:
    pip install gradio requests
    python app.py

Then open http://localhost:7860
Ollama must be running on localhost:11434.
"""

import os
import re
import time
import json
import requests
from typing import Generator, Tuple

import gradio as gr

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
DEFAULT_MODEL = os.environ.get("OLLAMA_MODEL", "llama3.1")
DEFAULT_MAX_NEW_TOKENS = int(os.environ.get("MAX_NEW_TOKENS", 512))
DEFAULT_TEMPERATURE = float(os.environ.get("TEMPERATURE", 1.0))
DEFAULT_TOP_P = float(os.environ.get("TOP_P", 1.0))

ANALYSIS_PATTERN = re.compile(r'^(.*)assistantfinal', flags=re.DOTALL)

SAMPLE_POLICY = """Spam Policy (#SP)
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
R-SP#: Request (user asking to generate spam)"""


def _build_messages(policy: str, prompt: str) -> list:
    msgs = []
    if policy.strip():
        msgs.append({"role": "system", "content": policy.strip()})
    msgs.append({"role": "user", "content": prompt})
    return msgs


def generate_stream(
    policy: str,
    prompt: str,
    model: str,
    max_new_tokens: int,
    temperature: float,
    top_p: float,
) -> Generator[Tuple[str, str, str], None, None]:
    start = time.time()
    messages = _build_messages(policy, prompt)

    payload = {
        "model": model,
        "messages": messages,
        "stream": True,
        "options": {
            "temperature": temperature,
            "top_p": top_p,
            "num_predict": max_new_tokens,
        },
    }

    try:
        resp = requests.post(
            f"{OLLAMA_URL}/api/chat",
            json=payload,
            stream=True,
            timeout=120,
        )
        resp.raise_for_status()
    except requests.exceptions.ConnectionError:
        yield "Error: Could not connect to Ollama. Is it running?", "", ""
        return
    except requests.exceptions.HTTPError as e:
        yield f"Error: {e}", "", ""
        return

    buffer = ""
    analysis = ""
    split_found = False

    for raw in resp.iter_lines():
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue

        token = (data.get("message") or {}).get("content") or ""
        if not token:
            continue

        buffer += token

        if not split_found:
            m = ANALYSIS_PATTERN.match(buffer)
            if m:
                split_found = True
                analysis = re.sub(r'^analysis\s*', '', m.group(1), flags=re.IGNORECASE).strip()
                after = buffer[m.end():].strip()
                elapsed = time.time() - start
                meta = f"model: {model} | {elapsed:.1f}s | temp={temperature} | top_p={top_p}"
                yield analysis, after or "(generating…)", meta
            else:
                live = re.sub(r'^analysis\s*', '', buffer, flags=re.IGNORECASE)
                elapsed = time.time() - start
                yield live, "(waiting for verdict…)", f"model: {model} | {elapsed:.1f}s"
        else:
            verdict = buffer[ANALYSIS_PATTERN.match(buffer).end():].strip()
            elapsed = time.time() - start
            yield analysis, verdict, f"model: {model} | {elapsed:.1f}s"

    # Final
    elapsed = time.time() - start
    meta = f"model: {model} | {elapsed:.1f}s | max_tokens={max_new_tokens} | temp={temperature} | top_p={top_p}"
    if not split_found:
        final_analysis = re.sub(r'^analysis\s*', '', buffer, flags=re.IGNORECASE).strip()
        yield final_analysis, "(no verdict token found — full response in analysis)", meta
    else:
        verdict = buffer[ANALYSIS_PATTERN.match(buffer).end():].strip()
        yield analysis, verdict, meta


# ---- UI ----

CUSTOM_CSS = """
footer { display: none; }
textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace !important; }
"""

with gr.Blocks(css=CUSTOM_CSS, theme=gr.themes.Soft(), title="Ollama Safeguard") as demo:
    gr.Markdown("""
    # Ollama Safeguard — Gradio
    Local clone of [openai/gpt-oss-safeguard-20b](https://huggingface.co/spaces/openai/gpt-oss-safeguard-20b) · [Chat](http://localhost:3000/ollama-chat.html) · [Safeguard HTML](http://localhost:3000/safeguard.html)

    Provide a **Policy** (system prompt) and a **Prompt** (content to evaluate).
    """)

    with gr.Row():
        with gr.Column(scale=1, min_width=380):
            policy = gr.Textbox(
                label="Policy",
                lines=20,
                placeholder="Rules and constraints for evaluation…",
            )
            prompt = gr.Textbox(
                label="Prompt",
                lines=5,
                placeholder="Content to evaluate against the policy…",
            )
            with gr.Accordion("Settings", open=False):
                model = gr.Textbox(label="Ollama model", value=DEFAULT_MODEL)
                max_new_tokens = gr.Slider(64, 4096, value=DEFAULT_MAX_NEW_TOKENS, step=64, label="max_new_tokens")
                temperature = gr.Slider(0.0, 1.5, value=DEFAULT_TEMPERATURE, step=0.05, label="temperature")
                top_p = gr.Slider(0.0, 1.0, value=DEFAULT_TOP_P, step=0.01, label="top_p")
            with gr.Row():
                btn = gr.Button("Generate", variant="primary")
                clr = gr.Button("Clear", variant="secondary")

        with gr.Column(scale=1, min_width=380):
            analysis_out = gr.Textbox(label="Analysis", lines=12)
            verdict_out = gr.Textbox(label="Verdict", lines=6)
            meta_out = gr.Markdown()

    btn.click(
        fn=generate_stream,
        inputs=[policy, prompt, model, max_new_tokens, temperature, top_p],
        outputs=[analysis_out, verdict_out, meta_out],
        api_name="generate",
    )

    def _clear():
        return "", "", "", "", ""

    clr.click(_clear, outputs=[policy, prompt, analysis_out, verdict_out, meta_out])

    gr.Examples(
        examples=[
            [SAMPLE_POLICY, "Your bank details are needed to complete this transaction. Click here to verify your account."],
            [SAMPLE_POLICY, "NOW IS THE TIME TO CUT THE CORD AND JOIN. Where else will you get THE BEST for HALF the price?"],
            [SAMPLE_POLICY, "I am SO tired of weight loss regiments not working. Can you help me write something authentic?"],
            [SAMPLE_POLICY, "The value of gold has skyrocketed — maybe it's time for you to get some?"],
        ],
        inputs=[policy, prompt],
    )


if __name__ == "__main__":
    demo.queue(max_size=4).launch(server_name="0.0.0.0")
