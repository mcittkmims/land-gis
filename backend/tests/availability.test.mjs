// Run with node --test backend/tests/availability.test.mjs on Node 22.18+.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyReset } from '../src/availability.ts';
import { responseFailure, asFailure } from '../../frontend/src/failures.ts';
import proxy from '../../domain-proxy/index.js';

test('only daily D1 capacity errors get a UTC midnight reset', () => {
  const now = Date.parse('2026-12-31T23:59:59Z');
  const cause = new Error('Daily row read limit exceeded');
  assert.equal(dailyReset(new Error('D1_ERROR', { cause }), now), now + 1000);
  assert.equal(dailyReset(new Error('D1 daily write quota exceeded'), now), now + 1000);
  for (const message of ['D1 storage limit exceeded', 'database overloaded', 'query limit reached', 'D1 daily storage limit']) {
    assert.equal(dailyReset(new Error(message)), undefined);
  }
});

test('retry timing supports HTTP dates and relative seconds', async () => {
  const reset = 'Fri, 01 Jan 2027 00:00:00 GMT';
  const quota = await responseFailure(Response.json({ code: 'DAILY_CAPACITY' },
    { status: 503, headers: { 'Retry-After': reset } }));
  assert.equal(quota.kind, 'capacity');
  assert.equal(quota.retryAt, Date.parse(reset));
  const now = Date.now();
  const rate = await responseFailure(new Response(null, { status: 429, headers: { 'Retry-After': '45' } }));
  assert.equal(rate.kind, 'rate');
  assert.ok(rate.retryAt >= now + 45000 && rate.retryAt <= Date.now() + 45000);
});

test('technical errors stay private and only missing plot responses imply removal', async () => {
  for (const [status, expected] of [[401, 'session'], [403, 'verification'], [404, 'removed'],
    [410, 'removed'], [500, 'unavailable'], [503, 'unavailable'], [524, 'timeout'], [418, 'unexpected']]) {
    const failure = await responseFailure(new Response('<html>internal details</html>', { status }), true);
    assert.equal(failure.kind, expected);
    assert.doesNotMatch(failure.message, /internal/);
  }
  assert.equal((await responseFailure(new Response(null, { status: 404 }))).kind, 'unexpected');
  assert.equal(asFailure(new DOMException('timeout', 'TimeoutError')).kind, 'timeout');
  assert.equal((await responseFailure(Response.json({code:'MAINTENANCE'}, {status:503}))).kind, 'maintenance');
});

test('domain fallback serves standalone HTML only for documents and preserves API responses', async t => {
  const request = path => new Request('https://land.chillguys.studio' + path, {
    headers: { Accept: 'text/html', 'CF-Connecting-IP': '192.0.2.1' },
  });
  const env = { DOMAIN_TOKEN: 'test' };
  const upstream = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const doc = await proxy.fetch(request('/listings'), env);
  assert.equal(doc.status, 503);
  assert.match(await doc.text(), /Land GIS is temporarily unavailable/);
  const api = await proxy.fetch(request('/api/listings'), env);
  assert.deepEqual(await api.json(), { code: 'UNAVAILABLE' });
  upstream.mock.mockImplementation(async () => Response.json({ code: 'DAILY_CAPACITY' }, { status: 503 }));
  assert.deepEqual(await (await proxy.fetch(request('/api/listings'), env)).json(), { code: 'DAILY_CAPACITY' });
  assert.match(await (await proxy.fetch(request('/plot/1'), env)).text(), /Land GIS is temporarily unavailable/);
});
