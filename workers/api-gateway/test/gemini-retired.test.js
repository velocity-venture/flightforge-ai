// Proves Gemini is no longer hard-coded as the runtime provider.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, mockFetch, openaiChatOk } from './helpers.js';
import { createAdapter, listDefaultProviders, resolveAdapters } from '../providers/router.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('worker.js contains no Gemini runtime references', () => {
  const src = readFileSync(path.join(here, '..', 'worker.js'), 'utf8');
  assert.ok(!src.includes('generativelanguage.googleapis.com'), 'Gemini API base found in worker.js');
  assert.ok(!src.includes('GEMINI_API_KEY'), 'Gemini key reference found in worker.js');
  assert.ok(!src.includes('callGemini'), 'callGemini found in worker.js');
  assert.ok(!src.includes("GEMINI_MODEL"), 'GEMINI_MODEL constant found in worker.js');
});

test('gemini is not in the default provider registry', () => {
  assert.ok(!listDefaultProviders().includes('gemini'));
  assert.ok(!listDefaultProviders().includes('gemini-legacy'));
  // Even asking for it by name yields nothing without the legacy flag.
  assert.equal(createAdapter(makeEnv({ GEMINI_API_KEY: 'k' }), 'gemini'), null);
});

test('default provider resolution never selects gemini', () => {
  const { primary, primaryName } = resolveAdapters(makeEnv());
  assert.notEqual(primaryName, 'gemini');
  assert.ok(primary === null || primary.name !== 'gemini-legacy');
});

test('legacy gemini adapter exists only behind the explicit flag and is marked deprecated', () => {
  const adapter = createAdapter(
    makeEnv({ FLIGHTFORGE_ENABLE_LEGACY_GEMINI: 'true', GEMINI_API_KEY: 'k' }),
    'gemini',
  );
  assert.ok(adapter, 'legacy adapter should construct when explicitly enabled');
  assert.equal(adapter.deprecated, true);
});

test('/api/ai/chat routes to the configured provider, not Gemini', async () => {
  const m = mockFetch((url) => {
    assert.ok(!url.includes('generativelanguage'), `Gemini was called: ${url}`);
    return openaiChatOk();
  });
  try {
    const res = await call(makeEnv({ OPENAI_API_KEY: 'k' }), '/api/ai/chat', {
      method: 'POST',
      body: { message: 'What creates lift?', persona: 'captain_reynolds' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.provider, 'openai');
    assert.ok(m.calls[0].url.startsWith('https://api.openai.com/'));
  } finally {
    m.restore();
  }
});

test('legacy /api/gemini/chat is a deprecated alias served by the router, not Gemini', async () => {
  const m = mockFetch((url) => {
    assert.ok(!url.includes('generativelanguage'), `Gemini was called: ${url}`);
    return openaiChatOk();
  });
  try {
    const res = await call(makeEnv({ OPENAI_API_KEY: 'k' }), '/api/gemini/chat', {
      method: 'POST',
      body: { message: 'hello' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Deprecation'), 'true');
    assert.equal(res.headers.get('X-Deprecated-Use'), '/api/ai/chat');
    const data = await res.json();
    assert.equal(data.provider, 'openai');
  } finally {
    m.restore();
  }
});

test('/api/gemini/stream is removed (410)', async () => {
  const res = await call(makeEnv(), '/api/gemini/stream', { method: 'GET' });
  assert.equal(res.status, 410);
});

test('/api/ai/voice reports unsupported truthfully (501), no fake voice claim', async () => {
  const res = await call(makeEnv({ OPENAI_API_KEY: 'k' }), '/api/ai/voice', {
    method: 'POST',
    body: { audioBase64: 'AAAA' },
  });
  assert.equal(res.status, 501);
});
