/**
 * DEPRECATED — Gemini legacy adapter. DO NOT USE FOR NEW WORK.
 *
 * Gemini is retired as FlightForge's runtime provider (operator directive,
 * 2026-07-04). This adapter exists only as a compatibility escape hatch and is
 * DISABLED BY DEFAULT: it is not in the default provider registry, and the
 * router only constructs it when the environment explicitly sets
 * FLIGHTFORGE_ENABLE_LEGACY_GEMINI="true".
 *
 * Do not restore Gemini quota. Do not treat Gemini quota as a blocker to
 * resolve. Plan of record is to delete this file once the provider router has
 * run in production for one release cycle.
 */

import { providerFetch, normalizeUpstreamError } from './shared.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function createGeminiLegacyAdapter(env, model) {
  const apiKey = env.GEMINI_API_KEY;
  return {
    name: 'gemini-legacy',
    model,
    deprecated: true,
    supportsStreaming: false,
    supportsStructuredJson: false,
    supportsAudioInput: false,

    isConfigured: () => Boolean(apiKey),

    async callChat({ system, messages, maxTokens = 1024 }) {
      const contents = messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      const body = {
        system_instruction: { parts: [{ text: system }] },
        contents,
        generationConfig: { maxOutputTokens: maxTokens },
      };
      const { data, latencyMs } = await providerFetch(
        'gemini-legacy',
        `${GEMINI_API_BASE}/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      return { responseText: data.candidates?.[0]?.content?.parts?.[0]?.text || '', latencyMs };
    },

    normalizeError: (err) => normalizeUpstreamError('gemini-legacy', err),

    async healthCheck() {
      try {
        const { latencyMs } = await providerFetch(
          'gemini-legacy',
          `${GEMINI_API_BASE}/models?key=${apiKey}`,
          { method: 'GET' },
        );
        return { ok: true, latencyMs };
      } catch (err) {
        return { ok: false, status: normalizeUpstreamError('gemini-legacy', err).status };
      }
    },
  };
}
