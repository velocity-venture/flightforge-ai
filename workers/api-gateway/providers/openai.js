/**
 * OpenAI adapter (Chat Completions API).
 * Default production tutoring route: gpt-5.4-mini.
 */

import { providerFetch, normalizeUpstreamError } from './shared.js';

const OPENAI_API_BASE = 'https://api.openai.com/v1';

export function createOpenAIAdapter(env, model) {
  const apiKey = env.OPENAI_API_KEY;
  return {
    name: 'openai',
    model,
    supportsStreaming: true,
    supportsStructuredJson: true,
    supportsAudioInput: false,

    isConfigured: () => Boolean(apiKey),

    async callChat({ system, messages, maxTokens = 1024 }) {
      const body = {
        model,
        max_completion_tokens: maxTokens,
        messages: [{ role: 'system', content: system }, ...messages],
      };
      const { data, latencyMs } = await providerFetch('openai', `${OPENAI_API_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
      return { responseText: data.choices?.[0]?.message?.content || '', latencyMs };
    },

    normalizeError: (err) => normalizeUpstreamError('openai', err),

    async healthCheck() {
      // Real request against the models endpoint: free, spends no tokens, and
      // fails on invalid, revoked, or unauthorized keys. Key presence alone is
      // never reported as health.
      try {
        const { latencyMs } = await providerFetch('openai', `${OPENAI_API_BASE}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { ok: true, latencyMs };
      } catch (err) {
        return { ok: false, status: normalizeUpstreamError('openai', err).status };
      }
    },
  };
}
