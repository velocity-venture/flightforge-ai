/**
 * Shared provider plumbing: upstream fetch wrapper and error normalization.
 *
 * Rule: raw upstream payloads (vendor error bodies, key fragments, quota
 * details) never reach anonymous callers. They live on ProviderHttpError.body
 * for server-side logging only; normalizeUpstreamError() produces the
 * client-facing shape.
 */

export class ProviderHttpError extends Error {
  constructor(providerName, status, body, retryAfter = null) {
    super(`${providerName} upstream HTTP ${status}`);
    this.name = 'ProviderHttpError';
    this.providerName = providerName;
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

function truncate(str, max = 500) {
  if (typeof str !== 'string') return str;
  return str.length > max ? `${str.slice(0, max)}…` : str;
}

/**
 * Map an upstream failure to a truthful, sanitized client response shape.
 *
 * - upstream 429            -> 429 (provider rate limited; retryable)
 * - upstream 401/403        -> 503 (our misconfiguration, not the caller's business)
 * - upstream 5xx/529/network-> 503 (provider down; retryable)
 * - upstream 400/404/413    -> 502 (request rejected; not retryable)
 *
 * `internal` is for console logging only. `publicMessage` is all a caller sees.
 */
export function normalizeUpstreamError(providerName, err) {
  const internal = err instanceof ProviderHttpError
    ? `${providerName} HTTP ${err.status}: ${truncate(JSON.stringify(err.body))}`
    : `${providerName}: ${err?.message || 'unknown error'}`;

  let status = 503;
  let publicMessage = 'AI service is temporarily unavailable. Please try again shortly.';
  let retryable = true;
  let retryAfter = null;

  if (err instanceof ProviderHttpError) {
    retryAfter = err.retryAfter;
    if (err.status === 429) {
      status = 429;
      publicMessage = 'The AI service is receiving too many requests. Please try again in a moment.';
    } else if (err.status === 400 || err.status === 404 || err.status === 413) {
      status = 502;
      publicMessage = 'The AI request could not be processed.';
      retryable = false;
    }
    // 401/403 (bad or revoked key) and 5xx/529 fall through to the 503 default.
  }

  return { isProviderError: true, provider: providerName, status, publicMessage, retryable, retryAfter, internal };
}

/** Fetch wrapper that times the call and throws ProviderHttpError on non-2xx. */
export async function providerFetch(providerName, url, init) {
  const start = Date.now();
  const resp = await fetch(url, init);
  const latencyMs = Date.now() - start;
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    throw new ProviderHttpError(providerName, resp.status, body, resp.headers.get('retry-after'));
  }
  return { data: await resp.json(), latencyMs };
}
