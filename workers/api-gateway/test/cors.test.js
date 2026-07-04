// Proves CORS is restricted to approved FlightForge origins (no wildcard).

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, mockFetch, openaiChatOk } from './helpers.js';

test('approved origin gets echoed back, never a wildcard', async () => {
  const res = await call(makeEnv(), '/api/health', { origin: 'https://flightforge.ai' });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://flightforge.ai');
  assert.notEqual(res.headers.get('Access-Control-Allow-Origin'), '*');
});

test('www origin is approved', async () => {
  const res = await call(makeEnv(), '/api/health', { origin: 'https://www.flightforge.ai' });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://www.flightforge.ai');
});

test('unapproved origin receives no CORS headers', async () => {
  const res = await call(makeEnv(), '/api/health', { origin: 'https://evil.example.com' });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
});

test('preflight from unapproved origin receives no CORS headers', async () => {
  const res = await call(makeEnv(), '/api/ai/chat', { method: 'OPTIONS', origin: 'https://evil.example.com' });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
});

test('chat responses carry CORS only for approved origins', async () => {
  const m = mockFetch(() => openaiChatOk());
  try {
    const env = makeEnv({ OPENAI_API_KEY: 'k' });
    const approved = await call(env, '/api/ai/chat', {
      method: 'POST', body: { message: 'hi' }, origin: 'https://flightforge.ai',
    });
    assert.equal(approved.headers.get('Access-Control-Allow-Origin'), 'https://flightforge.ai');

    const denied = await call(env, '/api/ai/chat', {
      method: 'POST', body: { message: 'hi' }, origin: 'https://freecompute.example',
    });
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  } finally {
    m.restore();
  }
});

test('localhost is only allowed in the development environment', async () => {
  const prod = await call(makeEnv(), '/api/health', { origin: 'http://localhost:3000' });
  assert.equal(prod.headers.get('Access-Control-Allow-Origin'), null);

  const dev = await call(makeEnv({ ENVIRONMENT: 'development' }), '/api/health', { origin: 'http://localhost:3000' });
  assert.equal(dev.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3000');
});
