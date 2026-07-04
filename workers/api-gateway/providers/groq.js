/**
 * Groq adapter (OpenAI-compatible Chat Completions API).
 * Very fast low-cost drills: openai/gpt-oss-120b, qwen/qwen3-32b, or Llama 4 Scout.
 */

import { providerFetch, normalizeUpstreamError } from './shared.js';

const GROQ_API_BASE = 'https://api.groq.com/openai/v1';

export function createGroqAdapter(env, model) {
  const apiKey = env.GROQ_API_KEY;
  return {
    name: 'groq',
    model,
    supportsStreaming: true,
    supportsStructuredJson: true,
    supportsAudioInput: false,

    isConfigured: () => Boolean(apiKey),

    async callChat({ system, messages, maxTokens = 1024 }) {
      const body = {
        model,
        max_tokens: maxTokens,
        messages: [{ role: 'system', content: system }, ...messages],
      };
      const { data, latencyMs } = await providerFetch('groq', `${GROQ_API_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
      return { responseText: data.choices?.[0]?.message?.content || '', latencyMs };
    },

    normalizeError: (err) => normalizeUpstreamError('groq', err),

    async healthCheck() {
      try {
        const { latencyMs } = await providerFetch('groq', `${GROQ_API_BASE}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { ok: true, latencyMs };
      } catch (err) {
        return { ok: false, status: normalizeUpstreamError('groq', err).status };
      }
    },
  };
}
