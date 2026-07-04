// Proves health checks are truthful: key presence is reported as
// configuration, never as health; deep health makes a real provider request.

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, mockFetch, jsonRes } from './helpers.js';

test('shallow health reports configuration only, never verified health', async () => {
  const res = await call(makeEnv({ OPENAI_API_KEY: 'k', STRIPE_SECRET_KEY: 'sk' }), '/api/health');
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.services.ai.keyConfigured, true);
  assert.equal(data.services.ai.verified, null, 'key presence must not imply verified health');
  assert.equal(data.services.stripe.keyConfigured, true);
  assert.equal(data.services.stripe.verified, null);
});

test('health payload carries no Gemini fields', async () => {
  const res = await call(makeEnv({ OPENAI_API_KEY: 'k' }), '/api/health');
  const text = await res.text();
  assert.ok(!text.toLowerCase().includes('gemini'), 'health payload still mentions gemini');
});

test('deep health makes a real provider request and reports success', async () => {
  const m = mockFetch((url) => {
    assert.ok(url.startsWith('https://api.openai.com/v1/models'), `unexpected health URL: ${url}`);
    return jsonRes({ data: [] });
  });
  try {
    const res = await call(makeEnv({ OPENAI_API_KEY: 'k' }), '/api/health?deep=true');
    const data = await res.json();
    assert.equal(m.calls.length, 1, 'deep health must actually call the provider');
    assert.equal(data.services.ai.verified.ok, true);
  } finally {
    m.restore();
  }
});

test('deep health reports failure when the key exists but the provider rejects it', async () => {
  const m = mockFetch(() => jsonRes({ error: { message: 'invalid api key' } }, 401));
  try {
    const res = await call(makeEnv({ OPENAI_API_KEY: 'revoked-key' }), '/api/health?deep=true');
    const data = await res.json();
    assert.equal(data.services.ai.keyConfigured, true);
    assert.equal(data.services.ai.verified.ok, false, 'a configured-but-rejected key must not be healthy');
  } finally {
    m.restore();
  }
});

test('health does not overclaim features', async () => {
  const res = await call(makeEnv(), '/api/health');
  const data = await res.json();
  assert.equal(data.features.voice, 'not-implemented');
  assert.equal(data.features.citationGate, 'regex-format-check');
});
