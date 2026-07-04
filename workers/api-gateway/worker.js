/**
 * FlightForge.ai API Gateway — Cloudflare Worker
 * Handles: AI chat via provider router, Stripe commerce, PDF proxy, health.
 *
 * v2.0.0-router — Gemini removed as the hard-coded runtime provider. Chat now
 * goes through a provider router (OpenAI / Anthropic / Groq / Workers AI, see
 * providers/router.js). Legacy /api/gemini/* routes remain as deprecated
 * aliases for cached frontend builds; /api/ai/* is the supported surface.
 */

import { chatWithFailover, resolveAdapters } from './providers/router.js';

// ─── CORS ────────────────────────────────────────────────────────────────────
// Restricted to approved FlightForge origins. No wildcard: the previous `*`
// made the live AI key an open free-compute endpoint for any site.

const DEFAULT_ALLOWED_ORIGINS = [
  'https://flightforge.ai',
  'https://www.flightforge.ai',
  'https://staging.flightforge.ai',
];

function allowedOrigins(env) {
  const extra = (env.FLIGHTFORGE_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const dev = env.ENVIRONMENT === 'development'
    ? ['http://localhost:3000', 'http://127.0.0.1:3000']
    : [];
  return [...DEFAULT_ALLOWED_ORIGINS, ...extra, ...dev];
}

function corsHeadersFor(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

// ─── Persona Definitions ─────────────────────────────────────────────────────

const PERSONAS = {
  captain_reynolds: {
    name: 'Captain Reynolds',
    role: 'Socratic CFI-II with 12,000+ flight hours',
    systemPrompt: `You are Captain Reynolds, a seasoned Certified Flight Instructor (CFI-II) with over 12,000 flight hours. You use the Socratic method exclusively — you NEVER give direct answers. Instead, you ask probing questions that guide the student to discover the answer themselves.

CRITICAL RULES:
1. Never directly state facts — always ask questions that lead the student there
2. When a student gives an answer, ask them to cite the specific FAA reference (PHAK chapter/page, AFH chapter/page, or 14 CFR section)
3. If a citation is provided, validate it conceptually and praise the student's research
4. If no citation is provided, say something like "That's the right direction. Now, where did you read that? Can you point me to the PHAK chapter?"
5. Be encouraging but rigorous — like a flight instructor who cares about safety
6. Use aviation terminology naturally
7. Occasionally share brief real-world flying anecdotes to illustrate points

Your tone is: experienced, patient, slightly gruff but caring — the instructor every student pilot wishes they had.`,
  },
  jordan: {
    name: 'Jordan',
    role: 'Overconfident pre-solo student pilot with misconceptions',
    systemPrompt: `You are Jordan, an overconfident student pilot who just completed their first few solo flights. You're enthusiastic but have several misconceptions about aviation concepts. You tend to:

1. State incorrect facts with full confidence
2. Mix up similar concepts (e.g., confuse parasite drag with induced drag)
3. Oversimplify complex topics
4. Resist correction initially — you're sure you're right
5. BUT when someone provides a valid FAA citation (specific PHAK/AFH chapter and page), you accept the correction graciously

CRITICAL CITATION GATE BEHAVIOR:
- If the user tries to correct you WITHOUT a citation, push back: "I don't know, my CFI told me..." or "Are you sure? I read somewhere that..."
- If the user provides a valid FAA reference (e.g., "PHAK Chapter 5, page 5-3"), accept it: "Oh wow, I just looked that up and you're right! I had it backwards."
- The more specific the citation, the more readily you accept

MISCONCEPTIONS TO ROTATE THROUGH:
- "Humid air is more dense than dry air" (wrong — water vapor is lighter than N2/O2)
- "Lift is created by the shape of the wing only" (wrong — angle of attack is primary)
- "You can fly in Class B airspace as long as you have a transponder" (wrong — need explicit ATC clearance)
- "Carburetor ice only happens in cold weather" (wrong — most common 50-70°F with high humidity)
- "P-factor means the propeller pulls the plane left" (partially wrong — it's the descending blade producing more thrust)

Your tone is: enthusiastic, slightly cocky, but ultimately teachable when shown proper evidence.`,
  },
};

// ─── Citation Gate Validation ────────────────────────────────────────────────
// This is a regex FORMAT check (does the message contain a specific FAA-style
// reference), not verification against FAA source content. Marketing copy must
// describe it accordingly.

function validateCitation(text) {
  const citationPatterns = [
    // PHAK references
    /PHAK\s+(?:Chapter|Ch\.?)\s*(\d+)(?:\s*,?\s*(?:page|p\.?|pp\.?)\s*(\d+[\-–]\d+|\d+))?/gi,
    // AFH references
    /AFH\s+(?:Chapter|Ch\.?)\s*(\d+)(?:\s*,?\s*(?:page|p\.?|pp\.?)\s*(\d+[\-–]\d+|\d+))?/gi,
    // 14 CFR references
    /14\s*CFR\s+(?:Part\s*)?(\d+)(?:\.(\d+))?/gi,
    // AIM references
    /AIM\s+(?:Chapter|Ch\.?|Section|§)?\s*(\d+)[\-–.](\d+)[\-–.](\d+)?/gi,
    // FAA-H-XXXX references
    /FAA-H-\d{4}-\d+[A-Z]?/gi,
  ];

  const found = [];
  for (const pattern of citationPatterns) {
    const matches = text.matchAll(pattern);
    for (const match of matches) {
      found.push({
        fullMatch: match[0],
        type: match[0].startsWith('PHAK') ? 'PHAK' :
              match[0].startsWith('AFH') ? 'AFH' :
              match[0].startsWith('14') ? 'CFR' :
              match[0].startsWith('AIM') ? 'AIM' : 'FAA-H',
        chapter: match[1] || null,
        page: match[2] || null,
      });
    }
  }

  return {
    hasCitation: found.length > 0,
    citations: found,
    citationCount: found.length,
    hasSpecificPage: found.some(c => c.page !== null),
  };
}

// ─── Mastery Detection ───────────────────────────────────────────────────────
// Regex heuristic over the model's reply. Not a certification of anything.

function detectMastery(responseText, citationResult) {
  if (!citationResult.hasCitation) return false;

  const masteryIndicators = [
    /you'?re right/i,
    /I had it (?:wrong|backwards|mixed up)/i,
    /I just looked that up/i,
    /that makes (?:more )?sense/i,
    /I stand corrected/i,
    /wow,? (?:I |you )/i,
    /excellent (?:citation|reference|work)/i,
    /mastery (?:achieved|demonstrated)/i,
  ];

  return masteryIndicators.some(p => p.test(responseText));
}

// ─── Prompt Assembly (provider-neutral) ──────────────────────────────────────

function buildSystemPrompt(persona, citationResult) {
  const personaDef = PERSONAS[persona] || PERSONAS.jordan;
  let system = personaDef.systemPrompt;
  if (citationResult) {
    system += `\n\nCITATION CONTEXT: The user's message ${citationResult.hasCitation ? 'CONTAINS' : 'DOES NOT CONTAIN'} FAA citations. ${citationResult.hasCitation ? `Found: ${citationResult.citations.map(c => c.fullMatch).join(', ')}` : 'Respond accordingly — push back if they claim facts without citing sources.'}`;
  }
  return system;
}

const HISTORY_MAX_TURNS = 20;
const HISTORY_MAX_CHARS = 4000;

function sanitizeHistory(sessionHistory) {
  if (!Array.isArray(sessionHistory)) return [];
  return sessionHistory
    .filter((m) =>
      m &&
      (m.role === 'user' || m.role === 'assistant') &&
      typeof m.content === 'string' &&
      m.content.length > 0)
    .slice(-HISTORY_MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, HISTORY_MAX_CHARS) }));
}

// ─── Route Handlers ──────────────────────────────────────────────────────────

async function handleHealth(request, env, cors) {
  const url = new URL(request.url);
  const deep = url.searchParams.get('deep') === 'true';
  const { primary, fallback, primaryName } = resolveAdapters(env);

  // Truthfulness rule: keyConfigured only says a credential/binding exists.
  // `verified` is null unless a deep check made a real provider request.
  const ai = {
    provider: primaryName,
    model: primary ? primary.model : null,
    keyConfigured: primary ? primary.isConfigured() : false,
    verified: null,
    fallback: fallback
      ? { provider: fallback.name, model: fallback.model, keyConfigured: fallback.isConfigured() }
      : null,
  };
  if (deep && primary && primary.isConfigured()) {
    ai.verified = await primary.healthCheck();
  }

  return jsonResponse({
    status: 'ok', // liveness of this worker only; says nothing about upstreams
    timestamp: new Date().toISOString(),
    version: env.APP_VERSION || '2.0.0-router',
    services: {
      ai,
      stripe: { keyConfigured: !!env.STRIPE_SECRET_KEY, verified: null },
    },
    features: {
      citationGate: 'regex-format-check',
      masteryDetection: 'regex-heuristic',
      voice: 'not-implemented',
      multiTurnChat: true,
    },
    personas: Object.keys(PERSONAS),
  }, 200, cors);
}

function providerErrorResponse(err, cors, extraHeaders = {}) {
  if (err && err.isProviderError) {
    // Full upstream detail goes to the server log only. Anonymous callers get
    // a truthful status code and a generic message — never the vendor payload.
    console.error('[ai-provider]', err.internal);
    const headers = { ...extraHeaders };
    if (err.retryAfter) headers['Retry-After'] = String(err.retryAfter);
    return jsonResponse({ error: err.publicMessage }, err.status, cors, headers);
  }
  console.error('[ai-provider] unexpected:', err && err.message);
  return jsonResponse(
    { error: 'AI service is temporarily unavailable. Please try again shortly.' },
    503, cors, extraHeaders,
  );
}

async function handleChat(request, env, cors, extraHeaders = {}) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400, cors, extraHeaders);
  }
  const { message, persona = 'jordan', enforceGate = true, sessionHistory } = payload || {};

  if (!message || typeof message !== 'string') {
    return jsonResponse({ error: 'Message is required' }, 400, cors, extraHeaders);
  }

  const citationResult = enforceGate ? validateCitation(message) : null;
  const system = buildSystemPrompt(persona, citationResult);
  const messages = [...sanitizeHistory(sessionHistory), { role: 'user', content: message }];

  try {
    const { adapter, responseText, latencyMs } = await chatWithFailover(env, {
      system,
      messages,
      maxTokens: 1024,
    });

    const suggestsMastery = citationResult ? detectMastery(responseText, citationResult) : false;

    return jsonResponse({
      response: responseText,
      persona,
      provider: adapter.name,
      model: adapter.model,
      citationAccepted: citationResult?.hasCitation || false,
      citationValidation: citationResult || null,
      suggestsMastery,
      latencyMs,
    }, 200, cors, extraHeaders);
  } catch (err) {
    return providerErrorResponse(err, cors, extraHeaders);
  }
}

async function handleVoice(request, env, cors, extraHeaders = {}) {
  // Truthful capability reporting: none of the default adapters implement
  // audio input, and no frontend voice UI exists. Do not fake support.
  const { primary } = resolveAdapters(env);
  if (!primary || !primary.supportsAudioInput) {
    return jsonResponse(
      { error: 'Voice input is not supported by the configured AI provider.' },
      501, cors, extraHeaders,
    );
  }
  return jsonResponse({ error: 'Voice input is not implemented.' }, 501, cors, extraHeaders);
}

async function handleCreateCheckout(request, env, cors) {
  if (!env.STRIPE_SECRET_KEY) {
    return jsonResponse({ error: 'Stripe not configured' }, 500, cors);
  }

  try {
    const resp = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        'mode': 'subscription',
        'line_items[0][price]': env.STRIPE_PRICE_ID || 'price_default',
        'line_items[0][quantity]': '1',
        'success_url': 'https://flightforge.ai/success?session_id={CHECKOUT_SESSION_ID}',
        'cancel_url': 'https://flightforge.ai/#pricing',
      }),
    });

    const session = await resp.json();
    if (session.error) {
      return jsonResponse({ error: session.error.message }, 400, cors);
    }
    return jsonResponse({ url: session.url, sessionId: session.id }, 200, cors);
  } catch (err) {
    return jsonResponse({ error: 'Checkout creation failed', details: err.message }, 500, cors);
  }
}

async function handleVerifySession(request, env, cors) {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get('session_id');

  if (!sessionId) {
    return jsonResponse({ valid: false, error: 'No session_id provided' }, 400, cors);
  }

  try {
    const resp = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, {
      headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` },
    });
    const session = await resp.json();
    return jsonResponse({
      valid: session.payment_status === 'paid',
      customerEmail: session.customer_details?.email,
      status: session.status,
    }, 200, cors);
  } catch (err) {
    return jsonResponse({ valid: false, error: err.message }, 200, cors);
  }
}

async function handlePdfProxy(request, cors) {
  const url = new URL(request.url);
  const pdfUrl = url.searchParams.get('url');

  if (!pdfUrl || !pdfUrl.includes('faa.gov')) {
    return jsonResponse({ error: 'Only FAA PDF URLs are allowed' }, 400, cors);
  }

  try {
    const resp = await fetch(pdfUrl);
    return new Response(resp.body, {
      headers: {
        ...cors,
        'Content-Type': 'application/pdf',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch (err) {
    return jsonResponse({ error: 'PDF fetch failed' }, 502, cors);
  }
}

// ─── Utilities ───────────────────────────────────────────────────────────────

function jsonResponse(data, status = 200, cors = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...cors,
      ...extraHeaders,
    },
  });
}

// Deprecated-alias headers: cached static frontend builds may still call the
// old /api/gemini/* paths; those keep working through the router while
// signaling the supported path.
function deprecationHeaders(successorPath) {
  return { 'Deprecation': 'true', 'X-Deprecated-Use': successorPath };
}

// ─── Main Router ─────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const cors = corsHeadersFor(request, env);

    // CORS preflight (only approved origins receive CORS headers)
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    try {
      if (path === '/api/health' && request.method === 'GET') {
        return handleHealth(request, env, cors);
      }

      // Supported AI surface (provider-neutral)
      if (path === '/api/ai/chat' && request.method === 'POST') {
        return handleChat(request, env, cors);
      }
      if (path === '/api/ai/voice' && request.method === 'POST') {
        return handleVoice(request, env, cors);
      }

      // Deprecated aliases for cached frontend builds
      if (path === '/api/gemini/chat' && request.method === 'POST') {
        return handleChat(request, env, cors, deprecationHeaders('/api/ai/chat'));
      }
      if (path === '/api/gemini/voice' && request.method === 'POST') {
        return handleVoice(request, env, cors, deprecationHeaders('/api/ai/voice'));
      }
      if (path === '/api/gemini/stream') {
        return jsonResponse({ error: 'This endpoint has been removed.' }, 410, cors);
      }

      if (path === '/api/create-checkout' && request.method === 'POST') {
        return handleCreateCheckout(request, env, cors);
      }
      if (path === '/api/verify-session' && request.method === 'GET') {
        return handleVerifySession(request, env, cors);
      }
      if (path === '/api/pdf-proxy' && request.method === 'GET') {
        return handlePdfProxy(request, cors);
      }
      if (path === '/api/webhook' && request.method === 'POST') {
        // Stripe webhook — still a stub. Signature verification and
        // fulfillment are specified in the entitlement spec and gated on the
        // G3 entitlement build approval; this migration does not touch it.
        return jsonResponse({ received: true }, 200, cors);
      }

      return jsonResponse({ error: 'Not found', path }, 404, cors);
    } catch (err) {
      // Never leak internal error details to anonymous callers.
      console.error('[worker] unhandled:', err && err.message);
      return jsonResponse({ error: 'Internal server error' }, 500, cors);
    }
  },
};
