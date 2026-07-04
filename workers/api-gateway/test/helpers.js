import worker from '../worker.js';

export function makeEnv(overrides = {}) {
  return { ENVIRONMENT: 'production', APP_VERSION: 'test', ...overrides };
}

export async function call(env, path, { method = 'GET', body, origin } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (origin) headers['Origin'] = origin;
  const request = new Request(`https://flightforge.ai${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return worker.fetch(request, env);
}

/**
 * Replace globalThis.fetch with a mock. handler(url, init, callIndex) must
 * return a Response. Always call restore() in a finally block.
 */
export function mockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const record = { url: String(url), init };
    calls.push(record);
    return handler(record.url, init, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

export function jsonRes(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function openaiChatOk(text = 'Roger that, student.') {
  return jsonRes({ choices: [{ message: { content: text } }] });
}

export function groqChatOk(text = 'Groq here.') {
  return jsonRes({ choices: [{ message: { content: text } }] });
}

export function anthropicChatOk(text = 'Cleared for takeoff.') {
  return jsonRes({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
}
