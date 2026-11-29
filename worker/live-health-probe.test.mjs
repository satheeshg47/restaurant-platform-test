import test from 'node:test';
import assert from 'node:assert/strict';

const base = 'https://restaurant-platform-test.iamsatheeshgkotegar.workers.dev';

for (const path of ['/api/health', '/api/ready']) {
  test(`live ${path} returns HTTP 200`, { timeout: 20000 }, async () => {
    const response = await fetch(base + path, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/json' },
    });
    const body = await response.text();
    console.log('LIVE_HEALTH_PROBE', path, 'HTTP', response.status, body);
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}: ${body}`);
  });
}
