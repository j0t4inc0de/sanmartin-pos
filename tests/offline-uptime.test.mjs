import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ops/uptime-worker.js';

test('El monitor avisa solo ante fallos de la API', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ csrfToken: 'qa' }), { status: 200 });
    };
    await worker.scheduled({}, { ALERT_WEBHOOK_URL: 'https://example.invalid/alert' });
    assert.equal(calls.length, 1);
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (!options?.method) throw new Error('Sin conexión');
      return new Response('ok');
    };
    await worker.scheduled({}, { ALERT_WEBHOOK_URL: 'https://example.invalid/alert' });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].options.method, 'POST');
    globalThis.fetch = async (_url, options) => options?.method
      ? new Response('error', { status: 503 })
      : new Response('{}', { status: 503 });
    await assert.rejects(worker.scheduled({}, { ALERT_WEBHOOK_URL: 'https://example.invalid/alert' }), /503/);
    await worker.scheduled({}, {});
  } finally {
    globalThis.fetch = originalFetch;
  }
});
