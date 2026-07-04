// Proves the fallback provider route works and non-retryable errors do not
// trigger failover.

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, mockFetch, jsonRes, groqChatOk } from './helpers.js';

const ENV = () => makeEnv({
  OPENAI_API_KEY: 'k1',
  GROQ_API_KEY: 'k2',
  FLIGHTFORGE_AI_FALLBACK_PROVIDER: 'groq',
  FLIGHTFORGE_AI_FALLBACK_MODEL: 'qwen/qwen3-32b',
});

test('retryable primary failure fails over to the fallback provider', async () => {
  const m = mockFetch((url) => {
    if (url.startsWith('https://api.openai.com/')) {
      return jsonRes({ error: { message: 'upstream down' } }, 500);
    }
    assert.ok(url.startsWith('https://api.groq.com/'));
    return groqChatOk('Fallback says hello.');
  });
  try {
    const res = await call(ENV(), '/api/ai/chat', { method: 'POST', body: { message: 'hi' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.provider, 'groq');
    assert.equal(data.model, 'qwen/qwen3-32b');
    assert.equal(m.calls.length, 2);
  } finally {
    m.restore();
  }
});

test('non-retryable primary failure (400) does not fail over', async () => {
  const m = mockFetch(() => jsonRes({ error: { message: 'bad request' } }, 400));
  try {
    const res = await call(ENV(), '/api/ai/chat', { method: 'POST', body: { message: 'hi' } });
    assert.equal(res.status, 502);
    assert.equal(m.calls.length, 1, 'must not retry a non-retryable failure');
  } finally {
    m.restore();
  }
});

test('unconfigured primary with configured fallback still serves', async () => {
  const m = mockFetch((url) => {
    assert.ok(url.startsWith('https://api.groq.com/'));
    return groqChatOk();
  });
  try {
    const env = makeEnv({
      GROQ_API_KEY: 'k2',
      FLIGHTFORGE_AI_FALLBACK_PROVIDER: 'groq',
    });
    const res = await call(env, '/api/ai/chat', { method: 'POST', body: { message: 'hi' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.provider, 'groq');
  } finally {
    m.restore();
  }
});
