/**
 * Provider router: resolves the configured AI provider from environment
 * variables and runs chat calls with optional single-hop failover.
 *
 * Configuration (all optional; defaults below):
 *   FLIGHTFORGE_AI_PROVIDER           openai | anthropic | groq | workers-ai
 *   FLIGHTFORGE_AI_MODEL              provider-specific model id
 *   FLIGHTFORGE_AI_FALLBACK_PROVIDER  same values; used on retryable failures
 *   FLIGHTFORGE_AI_FALLBACK_MODEL     model id for the fallback provider
 *
 * Credentials (Worker secrets, set by the operator, never by agents):
 *   OPENAI_API_KEY, ANTHROPIC_API_KEY, GROQ_API_KEY
 *   Workers AI uses the `AI` binding instead of a key.
 *
 * Gemini is retired and is NOT in the default registry. The deprecated legacy
 * adapter is constructed only when FLIGHTFORGE_ENABLE_LEGACY_GEMINI="true".
 */

import { createOpenAIAdapter } from './openai.js';
import { createAnthropicAdapter } from './anthropic.js';
import { createGroqAdapter } from './groq.js';
import { createWorkersAiAdapter } from './workers-ai.js';
import { createGeminiLegacyAdapter } from './gemini-legacy.js';

export const DEFAULT_PROVIDER = 'openai';

export const DEFAULT_MODELS = {
  openai: 'gpt-5.4-mini',
  anthropic: 'claude-haiku-4-5',
  groq: 'openai/gpt-oss-120b',
  'workers-ai': '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
};

const FACTORIES = {
  openai: createOpenAIAdapter,
  anthropic: createAnthropicAdapter,
  groq: createGroqAdapter,
  'workers-ai': createWorkersAiAdapter,
};

export function listDefaultProviders() {
  return Object.keys(FACTORIES);
}

export function createAdapter(env, providerName, model) {
  if (providerName === 'gemini' || providerName === 'gemini-legacy') {
    if (env.FLIGHTFORGE_ENABLE_LEGACY_GEMINI === 'true') {
      return createGeminiLegacyAdapter(env, model || 'gemini-2.0-flash');
    }
    return null;
  }
  const factory = FACTORIES[providerName];
  if (!factory) return null;
  return factory(env, model || DEFAULT_MODELS[providerName]);
}

export function resolveAdapters(env) {
  const primaryName = env.FLIGHTFORGE_AI_PROVIDER || DEFAULT_PROVIDER;
  const primary = createAdapter(env, primaryName, env.FLIGHTFORGE_AI_MODEL);
  const fallback = env.FLIGHTFORGE_AI_FALLBACK_PROVIDER
    ? createAdapter(env, env.FLIGHTFORGE_AI_FALLBACK_PROVIDER, env.FLIGHTFORGE_AI_FALLBACK_MODEL)
    : null;
  return { primary, fallback, primaryName };
}

const NOT_CONFIGURED = Object.freeze({
  isProviderError: true,
  provider: 'none',
  status: 503,
  publicMessage: 'AI service is not configured.',
  retryable: false,
  retryAfter: null,
  internal: 'no configured AI provider (check FLIGHTFORGE_AI_PROVIDER and the matching key/binding)',
});

async function runAdapter(adapter, input) {
  const result = await adapter.callChat(input);
  return { adapter, ...result };
}

/**
 * Run a chat call on the primary provider; on a retryable failure (rate limit,
 * provider outage) try the fallback once. Throws a normalized error object
 * (isProviderError: true) — never a raw upstream payload.
 */
export async function chatWithFailover(env, input) {
  const { primary, fallback } = resolveAdapters(env);
  const fallbackReady = fallback && fallback.isConfigured();

  if (!primary || !primary.isConfigured()) {
    if (fallbackReady) {
      try {
        return await runAdapter(fallback, input);
      } catch (err) {
        throw fallback.normalizeError(err);
      }
    }
    throw NOT_CONFIGURED;
  }

  try {
    return await runAdapter(primary, input);
  } catch (err) {
    const normalized = primary.normalizeError(err);
    if (normalized.retryable && fallbackReady) {
      try {
        return await runAdapter(fallback, input);
      } catch (fallbackErr) {
        throw fallback.normalizeError(fallbackErr);
      }
    }
    throw normalized;
  }
}
