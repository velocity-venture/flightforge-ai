// Proves raw upstream vendor errors are sanitized and quota/rate-limit
// failures map to truthful 429/503-style responses.

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, mockFetch, jsonRes } from './helpers.js';

const CHAT = { method: 'POST', body: { message: 'hello' } };
const ENV = () => makeEnv({ OPENAI_API_KEY: 'sk-live-SECRETKEY123' });

test('upstream 429 maps to 429 with a generic message, no vendor payload leak', async () => {
  const m = mockFetch(() => jsonRes(
    { error: { message: 'VENDOR-DETAIL: quota exceeded for key sk-live-SECRETKEY123 on org-9999' } },
    429,
    { 'retry-after': '17' },
  ));
  try {
    const res = await call(ENV(), '/api/ai/chat', CHAT);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('Retry-After'), '17');
    const text = await res.text();
    assert.ok(!text.includes('VENDOR-DETAIL'), 'vendor error text leaked');
    assert.ok(!text.includes('SECRETKEY123'), 'key material leaked');
    assert.ok(!text.includes('org-9999'), 'vendor account id leaked');
  } finally {
    m.restore();
  }
});

test('upstream 500 maps to 503 with a generic message', async () => {
  const m = mockFetch(() => jsonRes({ error: { message: 'internal upstream stack trace xyz' } }, 500));
  try {
    const res = await call(ENV(), '/api/ai/chat', CHAT);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes('stack trace'), 'upstream detail leaked');
  } finally {
    m.restore();
  }
});

test('upstream 401 (bad key) maps to 503 and does not reveal auth state', async () => {
  const m = mockFetch(() => jsonRes({ error: { message: 'Incorrect API key provided: sk-live-SECRETKEY123' } }, 401));
  try {
    const res = await call(ENV(), '/api/ai/chat', CHAT);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes('SECRETKEY123'));
    assert.ok(!text.toLowerCase().includes('api key'), 'auth detail leaked to anonymous caller');
  } finally {
    m.restore();
  }
});

test('network failure maps to 503, error message not echoed', async () => {
  const m = mockFetch(() => { throw new Error('connect ECONNREFUSED internal-host:443'); });
  try {
    const res = await call(ENV(), '/api/ai/chat', CHAT);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes('ECONNREFUSED'));
    assert.ok(!text.includes('internal-host'));
  } finally {
    m.restore();
  }
});

test('no provider configured maps to a truthful 503', async () => {
  const res = await call(makeEnv(), '/api/ai/chat', CHAT);
  assert.equal(res.status, 503);
  const data = await res.json();
  assert.equal(data.error, 'AI service is not configured.');
});
