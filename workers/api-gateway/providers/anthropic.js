/**
 * Anthropic adapter (Messages API).
 * Fast cost-controlled tutoring: claude-haiku-4-5. Premium reasoning: claude-sonnet-4-6.
 */

import { providerFetch, normalizeUpstreamError } from './shared.js';

const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

export function createAnthropicAdapter(env, model) {
  const apiKey = env.ANTHROPIC_API_KEY;
  return {
    name: 'anthropic',
    model,
    supportsStreaming: true,
    supportsStructuredJson: true,
    supportsAudioInput: false,

    isConfigured: () => Boolean(apiKey),

    async callChat({ system, messages, maxTokens = 1024 }) {
      // The Messages API requires the first message to have role "user".
      // Our frontend history opens with the assistant greeting, so drop
      // leading non-user turns.
      const trimmed = [...messages];
      while (trimmed.length && trimmed[0].role !== 'user') trimmed.shift();
      if (!trimmed.length) throw new Error('no user message to send');

      const body = {
        model,
        max_tokens: maxTokens,
        system,
        messages: trimmed,
      };
      const { data, latencyMs } = await providerFetch('anthropic', `${ANTHROPIC_API_BASE}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
      });

      if (data.stop_reason === 'refusal') {
        return { responseText: "I can't help with that request. Let's get back to your flight training.", latencyMs };
      }
      const responseText = (data.content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      return { responseText, latencyMs };
    },

    normalizeError: (err) => normalizeUpstreamError('anthropic', err),

    async healthCheck() {
      // Real request against the models endpoint: free, spends no tokens, and
      // fails on invalid, revoked, or unauthorized keys.
      try {
        const { latencyMs } = await providerFetch('anthropic', `${ANTHROPIC_API_BASE}/models`, {
          headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        });
        return { ok: true, latencyMs };
      } catch (err) {
        return { ok: false, status: normalizeUpstreamError('anthropic', err).status };
      }
    },
  };
}
