// -----------------------------------------------------------------------------
// The wiring of index.js: a device entering or leaving an outage sends the status
// line again, a saved configuration forgets the outages. The SDK class is the real
// one, without its network calls.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GladysIntegration } from '@gladysassistant/integration-sdk';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { stopRefreshLoop } from '../src/devices/refreshLoop.js';
import { outageOf, recordReadFailure, recordReadSuccess } from '../src/devices/outage.js';

test('the status line follows the outages, a saved configuration forgets them', async (t) => {
  process.env.GLADYS_HOST_API_URL ??= 'http://127.0.0.1:9';
  process.env.GLADYS_INTEGRATION_TOKEN ??= 'test-token';
  process.env.GLADYS_INTEGRATION_SELECTOR ??= 'test';
  let saveConfig;
  const statuses = [];
  const sdk = GladysIntegration.prototype;
  t.mock.method(sdk, 'connect', async () => {});
  t.mock.method(sdk, 'handleShutdown', () => {});
  t.mock.method(sdk, 'getHouses', async () => []);
  t.mock.method(sdk, 'publishDiscoveredDevices', async () => {});
  t.mock.method(sdk, 'setConnectionStatus', async (connected) => statuses.push(connected));
  t.mock.method(sdk, 'onConfigUpdated', (handler) => (saveConfig = handler));
  t.after(() => stopRefreshLoop());
  t.after(() => restoreFetch());
  stubFetch({ '/': { status: 503, body: 'down' } });
  await import('../index.js');

  const fail = () => {
    for (const now of [0, 1, 200_000]) recordReadFailure('a', null, now);
  };
  fail();
  assert.equal(statuses.length, 1, 'entering');
  recordReadSuccess('a');
  assert.equal(statuses.length, 2, 'leaving');
  fail();
  await saveConfig({
    stops: '51234',
    stm_api_key: 'k',
    watch_metro: false,
    nearby_stops: 0,
    nearby_bus_stops: 0,
  });
  assert.deepEqual(outageOf(['a']).keys, []);
});
