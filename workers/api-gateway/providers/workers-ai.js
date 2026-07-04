/**
 * Cloudflare Workers AI adapter (native `env.AI` binding, no API key).
 * Edge-native option: @cf/meta/llama-3.3-70b-instruct-fp8-fast or Llama 4 Scout.
 * Use only if deployment simplicity outweighs quality concerns.
 */

import { normalizeUpstreamError } from './shared.js';

export function createWorkersAiAdapter(env, model) {
  const binding = env.AI;
  return {
    name: 'workers-ai',
    model,
    supportsStreaming: true,
    supportsStructuredJson: false,
    supportsAudioInput: false,

    isConfigured: () => Boolean(binding),

    async callChat({ system, messages, maxTokens = 1024 }) {
      const start = Date.now();
      const data = await binding.run(model, {
        messages: [{ role: 'system', content: system }, ...messages],
        max_tokens: maxTokens,
      });
      return { responseText: data?.response || '', latencyMs: Date.now() - start };
    },

    normalizeError: (err) => normalizeUpstreamError('workers-ai', err),

    async healthCheck() {
      // A true Workers AI health check would spend inference (there is no free
      // models-list call on the binding), so this adapter never claims verified
      // health. ok: null means "binding present, not exercised".
      return {
        ok: null,
        note: 'workers-ai binding present but not exercised; deep health does not spend inference',
        configured: Boolean(binding),
      };
    },
  };
}
