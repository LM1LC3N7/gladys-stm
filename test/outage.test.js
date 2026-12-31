// -----------------------------------------------------------------------------
// What the devices show and what the scenes hear when a source stops answering:
// "Unknown" / 999 after about three minutes rather than the last values, no bus
// announced once gone, no threshold announced long after it was crossed.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { etatService, interruption } from './helpers/fixtures.js';
import { encodeFeed } from './helpers/gtfsRealtimeEncoder.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { PublishError } from '../src/devices/publish.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  clearOutages,
  LONG_FAILURE_MS,
  OUTAGE_AFTER_MS,
  outageOf,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
import { NO_DATA_SUMMARY, NO_DEPARTURE_MINUTES } from '../src/devices/busStop.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearStmCache } from '../src/api/stm.js';
import { clearTransitousCache } from '../src/api/transitous.js';
import { describeStatus } from '../src/status.js';

const TRIPS = '/tripUpdates';
const TIMETABLE = '/v5/stoptimes';
const STOP = '51234';
const STOP_ID = `stm-bus-stop:${STOP}`;
const OTHER = '52743';
const OTHER_ID = `stm-bus-stop:${OTHER}`;
/** The id of each stop in the feeds. */
const IDS = { [STOP]: STOP, [OTHER]: OTHER };

const RAW = { stops: `${STOP}, ${OTHER}`, language: 'fr', max_departures: 2 };
/** Both ways to read a stop. */
const MODES = {
  'with a key': normalizeConfig({ ...RAW, ...{ stm_api_key: 'k' } }),
  'without a key': normalizeConfig(RAW),
};
const keyed = (settings) => Boolean(settings.stm_api_key);
const config = MODES['with a key'];

function createdGladys() {
  const gladys = createFakeGladys();
  gladys.devices = [STOP, OTHER].map((code) => ({
    external_id: `stm-bus-stop:${code}`,
    name: `Stop ${code}`,
    params: [
      { name: 'stop_code', value: code },
      { name: 'routes', value: '' },
    ],
  }));
  return gladys;
}

const last = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1);
const board = (gladys, id = STOP_ID) => [
  last(gladys, `${id}:departure_1`)?.state,
  last(gladys, `${id}:departure_1_route`)?.text,
  last(gladys, `${id}:departures`)?.text,
];
const thresholdsOf = (gladys) => gladys.sceneEvents.map(({ data }) => data.threshold);

const MINUTE = 60_000;
/** The failures, a minute apart, that make an outage: the last one is 3 minutes after the first. */
const OUTAGE_POLLS = 4;
/** The monotonic clock, which moves by a minute at each poll. */
let polls = 0;
const realNow = performance.now.bind(performance);

/** Poll a device a minute later, its interval elapsed. */
async function poll(gladys, externalId, settings = config) {
  polls += 1;
  clearPollSchedule();
  return pollDevice(gladys, { external_id: externalId }, settings).then(
    () => 'ok',
    (err) => err,
  );
}

/** Forget everything, as a container that starts. */
function restart() {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearStmCache();
  clearTransitousCache();
  clearOutages();
}

beforeEach(() => {
  restart();
  setOutageListener(null);
  mock.method(performance, 'now', () => realNow() + polls * MINUTE);
});
afterEach(() => {
  mock.restoreAll();
  restoreFetch();
  setOutageListener(null);
});

/** The real-time feed with one bus, due in so many minutes. */
function feedWith(minutes, code = STOP) {
  const now = Math.floor(Date.now() / 1000);
  return encodeFeed({
    timestamp: now,
    entities: [
      {
        tripUpdate: {
          trip: { tripId: 'T1', routeId: '24' },
          stopTimeUpdates: [
            { stopSequence: 5, stopId: IDS[code], departure: { time: now + minutes * 60 + 5 } },
          ],
        },
      },
    ],
  });
}

/** The Transitous answer with that bus. */
function timetableWith(minutes, code = STOP) {
  const prefix = 'ca-qc-STM_';
  const place = {
    stopId: `${prefix}${IDS[code]}`,
    departure: new Date(Date.now() + minutes * MINUTE + 5000).toISOString(),
    scheduledDeparture: '2026-12-31T12:00:00Z',
    pickupType: 'NORMAL',
  };
  const tripId = `20261231_12:00_${prefix}T1`;
  return {
    stopTimes: [{ place, tripId, routeId: `${prefix}24`, routeShortName: '24', realTime: true }],
  };
}

const DOWN = { status: 503, body: 'down' };
/** What the source of these settings answers with a bus due in so many minutes. */
const busFor = (settings) => (minutes, code) =>
  keyed(settings) ? feedWith(minutes, code) : timetableWith(minutes, code);

/** Poll a stop, its source giving that answer; the last good read of the feed is not kept. */
function readStop(gladys, answer, settings = config, id = STOP_ID) {
  clearStmCache();
  stubFetch(keyed(settings) ? { [TRIPS]: answer, [TIMETABLE]: DOWN } : { [TIMETABLE]: answer });
  return poll(gladys, id, settings);
}

test('an outage takes three failures in a row, and three minutes since the first', () => {
  const failure = (key, now) => recordReadFailure(key, null, now);
  const no = { entered: false, inOutage: false, long: false };
  // Every 30 seconds: a hole of a minute and a half is not one.
  for (let now = 0; now < OUTAGE_AFTER_MS; now += 30_000) assert.deepEqual(failure('a', now), no);
  assert.deepEqual(failure('a', 180_000), { entered: true, inOutage: true, long: false });
  const later = { entered: false, inOutage: true };
  assert.deepEqual(failure('a', LONG_FAILURE_MS - 1), { ...later, long: false });
  assert.deepEqual(failure('a', LONG_FAILURE_MS), { ...later, long: true });

  // Two failures are not one, however far apart: the third is.
  failure('b', 0);
  assert.deepEqual(failure('b', LONG_FAILURE_MS), no);
  assert.equal(failure('b', LONG_FAILURE_MS + 1).entered, true);

  // A good read starts the count again.
  for (const now of [0, 1]) failure('c', now);
  assert.equal(failure('c', OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(recordReadSuccess('c'), false);
  for (const now of [0, 1]) failure('c', OUTAGE_AFTER_MS + now);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS).entered, true);
  assert.equal(recordReadSuccess('c'), true);
});

test('the cause shown is the one the outage started with', () => {
  const cause = (en) => ({ userMessage: { en, fr: en } });
  recordReadFailure('a', cause('first'), 0);
  recordReadFailure('a', cause('second'), 1);
  recordReadFailure('a', cause('third'), OUTAGE_AFTER_MS);
  recordReadFailure('a', cause('fourth'), LONG_FAILURE_MS);
  recordReadFailure('b', null, 0);
  assert.deepEqual(outageOf(['b', 'a']), { keys: ['a'], ...cause('third') });
});

test('a listener that fails does not break the reads', async () => {
  for (const listener of [
    () => {
      throw new Error('no');
    },
    () => Promise.reject(new Error('no')),
  ]) {
    clearOutages();
    setOutageListener(listener);
    for (const now of [0, 1, OUTAGE_AFTER_MS]) recordReadFailure('a', null, now);
    assert.deepEqual(outageOf(['a']).keys, ['a']);
    await new Promise((resolve) => setImmediate(resolve));
  }
});

for (const [mode, settings] of Object.entries(MODES)) {
  const bus = busFor(settings);
  const read = (gladys, answer, id) => readStop(gladys, answer, settings, id);

  test(`${mode}: a source that keeps failing leaves 999 and "no data", then the stop recovers`, async () => {
    const gladys = createdGladys();
    let reports = 0;
    setOutageListener(() => {
      reports += 1;
    });
    assert.equal(await read(gladys, bus(2)), 'ok');
    const before = board(gladys);
    assert.deepEqual(before.slice(0, 2), [2, '24']);
    // Two minutes: the last values stand (one timeout must not blank a board).
    for (let i = 1; i < OUTAGE_POLLS; i += 1)
      assert.ok((await read(gladys, DOWN)) instanceof Error);
    assert.deepEqual(board(gladys), before);
    assert.equal(reports, 0);
    // Three: unknown everywhere, and the status line told.
    await read(gladys, DOWN);
    assert.deepEqual(board(gladys), [NO_DEPARTURE_MINUTES, '', NO_DATA_SUMMARY.fr]);
    assert.equal(last(gladys, `${STOP_ID}:departure_2`).state, NO_DEPARTURE_MINUTES);
    assert.equal(reports, 1);
    const published = gladys.published.length;
    await read(gladys, DOWN);
    assert.equal(gladys.published.length, published, 'the unknown states are published once');

    assert.equal(await read(gladys, bus(2)), 'ok');
    assert.deepEqual(board(gladys), before);
    assert.equal(reports, 2);
  });

  test(`${mode}: the status line says it, one stop then all of them`, async () => {
    const gladys = createdGladys();
    const down = async (id) => {
      for (let i = 0; i < OUTAGE_POLLS; i += 1) await read(gladys, DOWN, id);
      return describeStatus(gladys, settings);
    };
    assert.equal(describeStatus(gladys, settings).connected, true);
    const one = await down(STOP_ID);
    assert.equal(one.connected, true, 'the other stop still reads');
    assert.match(
      one.message.fr,
      /ne peuvent pas être lues.* 1 appareil affiche « Inconnu » ou 999/,
    );
    assert.match(one.message.en, /cannot be read.* 1 device shows “Unknown” or 999/);
    assert.deepEqual(board(gladys, OTHER_ID), [undefined, undefined, undefined]);

    // Several devices, then none left.
    const both = await down(OTHER_ID);
    assert.equal(both.connected, false);
    assert.match(both.message.fr, /Tous les appareils affichent/);
    assert.match(both.message.en, /Every device shows/);
    for (const text of Object.values(both.message)) assert.doesNotMatch(text, /\d+ min/);

    assert.equal(await read(gladys, bus(2)), 'ok');
    assert.equal(await read(gladys, bus(2, OTHER), OTHER_ID), 'ok');
    const back = describeStatus(gladys, settings);
    assert.equal(back.connected, true);
    assert.doesNotMatch(back.message.fr, /999/);
  });

  test(`${mode}: a hole of 5 minutes loses no approach, a longer one announces none late`, async () => {
    // A bus due in 12 minutes, then 4 after the hole: 10 and 5 are crossed in it.
    for (const [failures, expected] of [
      [3, ['5', '10', '3']],
      [5, ['5', '10', '3']],
      [6, ['3']],
    ]) {
      restart();
      const gladys = createdGladys();
      await read(gladys, bus(12));
      for (let i = 0; i < failures; i += 1) await read(gladys, DOWN);
      await read(gladys, bus(4));
      await read(gladys, bus(3));
      assert.deepEqual(thresholdsOf(gladys), expected, `${failures} failures`);
    }
  });

  test(`${mode}: Gladys refusing the states is no outage of the source`, async () => {
    const gladys = createdGladys();
    const accept = gladys.publishStates;
    const refuse = async () => {
      throw new Error('Gladys is restarting');
    };
    gladys.publishStates = refuse;
    const key = STOP_ID;
    for (let i = 0; i < 2 * OUTAGE_POLLS; i += 1) {
      const err = await read(gladys, bus(9));
      assert.ok(err instanceof PublishError);
      assert.equal(err.message, 'Gladys is restarting');
    }
    assert.deepEqual(outageOf([key]).keys, []);
    // Refusing the unknown states does not hide why the read failed.
    for (let i = 0; i < OUTAGE_POLLS; i += 1) {
      assert.ok(!((await read(gladys, DOWN)) instanceof PublishError));
    }
    assert.deepEqual(outageOf([key]).keys, [key]);
    // Taking them again, it gets them at the next failed read.
    gladys.publishStates = accept;
    await read(gladys, DOWN);
    assert.deepEqual(board(gladys), [NO_DEPARTURE_MINUTES, '', NO_DATA_SUMMARY.fr]);
    // The source answers again: its outage is over, whatever Gladys does.
    gladys.publishStates = refuse;
    assert.ok((await read(gladys, bus(9))) instanceof PublishError);
    assert.deepEqual(outageOf([key]).keys, []);
  });

  test(`${mode}: a bus gone during a failure is not announced when the source is back`, async () => {
    for (const failures of [1, 3]) {
      restart();
      const gladys = createdGladys();
      await read(gladys, bus(3));
      for (let i = 0; i < failures; i += 1) await read(gladys, DOWN);
      // Still on the board for two reads after it left.
      assert.equal(await read(gladys, bus(-0.2)), 'ok');
      assert.equal(board(gladys)[0], 0);
      assert.equal(await read(gladys, bus(-0.3)), 'ok');
      assert.deepEqual(thresholdsOf(gladys), [], `${failures} failures`);
    }
  });

  test(`${mode}: a bus due now, or seen again since the failure, is still announced`, async () => {
    for (const minutes of [[0], [3, -0.2]]) {
      restart();
      const gladys = createdGladys();
      await read(gladys, bus(3));
      await read(gladys, DOWN);
      for (const wait of minutes) assert.equal(await read(gladys, bus(wait)), 'ok');
      assert.deepEqual(thresholdsOf(gladys), ['1', '2'], `${minutes}`);
    }
  });

  test(`${mode}: a bus gone while Gladys refused the states is not announced`, async () => {
    const gladys = createdGladys();
    const accept = gladys.publishStates;
    await read(gladys, bus(3));
    gladys.publishStates = async () => {
      throw new Error('Gladys is restarting');
    };
    assert.ok((await read(gladys, bus(2))) instanceof PublishError);
    gladys.publishStates = accept;
    assert.equal(await read(gladys, bus(-0.2)), 'ok');
    assert.deepEqual(thresholdsOf(gladys), []);
  });
}

test('a later estimate says that the bus has not left after all: it is announced', async () => {
  const gladys = createdGladys();
  for (const answer of [feedWith(3), DOWN, feedWith(-0.2), feedWith(0.5)]) {
    await readStop(gladys, answer);
  }
  assert.deepEqual(thresholdsOf(gladys), ['1', '2']);
});

test('a threshold already announced is not announced again after a long outage', async () => {
  const gladys = createdGladys();
  await readStop(gladys, feedWith(11));
  await readStop(gladys, feedWith(9));
  for (let i = 0; i < 6; i += 1) await readStop(gladys, DOWN);
  for (const minutes of [12, 9]) await readStop(gladys, feedWith(minutes));
  assert.deepEqual(thresholdsOf(gladys), ['10']);
});

test('an empty answer is a failed read, not "no upcoming departure"', async () => {
  const gladys = createdGladys();
  await readStop(gladys, feedWith(9));
  assert.match((await readStop(gladys, new Uint8Array(0))).message, /empty feed/);
  assert.equal(board(gladys)[0], 9);
});

const LINES_ID = 'stm-metro:network';
const lineOf = (gladys) =>
  ['status', 'message'].map((key) => last(gladys, `${LINES_ID}:line_1_${key}`)?.text);
const lineEventsOf = (gladys) => gladys.sceneEvents.map(({ data }) => `${data.line} ${data.event}`);
const DISRUPTED = etatService([interruption('1')]);
const NORMAL = etatService();

function readLines(gladys, answer) {
  stubFetch({ ['/etatservice']: answer });
  return poll(gladys, LINES_ID);
}

test('a line that changes during an outage is announced once, at the first good read', async () => {
  for (const [before, after, expected] of [
    [NORMAL, DISRUPTED, ['1 disrupted']],
    [DISRUPTED, NORMAL, ['1 restored']],
    [DISRUPTED, DISRUPTED, []],
    [NORMAL, NORMAL, []],
  ]) {
    for (const failures of [OUTAGE_POLLS, 30]) {
      restart();
      const gladys = createdGladys();
      await readLines(gladys, before);
      const known = lineOf(gladys);
      for (let i = 1; i < OUTAGE_POLLS; i += 1) await readLines(gladys, DOWN);
      assert.deepEqual(lineOf(gladys), known);
      for (let i = OUTAGE_POLLS; i <= failures; i += 1) {
        assert.match((await readLines(gladys, DOWN)).message, /503/);
      }
      assert.deepEqual(lineOf(gladys), ['Inconnu', '']);
      for (let i = 0; i < 3; i += 1) assert.equal(await readLines(gladys, after), 'ok');
      assert.deepEqual(lineEventsOf(gladys), expected);
    }
  }
});

test('a line missing from the messages for a while is compared with its last known status', async () => {
  for (const [after, expected] of [
    [NORMAL, ['1 restored']],
    [DISRUPTED, []],
  ]) {
    restart();
    const gladys = createdGladys();
    await readLines(gladys, DISRUPTED);
    for (let i = 0; i < 2; i += 1) assert.equal(await readLines(gladys, { alerts: [] }), 'ok');
    assert.equal(lineOf(gladys)[0], 'Inconnu');
    for (let i = 0; i < 2; i += 1) await readLines(gladys, after);
    assert.deepEqual(lineEventsOf(gladys), expected);
  }
});

test('the status line gives the cause, then what is left to add', () => {
  const cause = { en: 'The source refuses.', fr: 'La source refuse.' };
  const wait = {
    en: `${cause.en} Every device shows “Unknown” or 999 until the next good read.`,
    fr: `${cause.fr} Tous les appareils affichent « Inconnu » ou 999 jusqu’à la prochaine bonne lecture.`,
  };
  for (const now of [0, 1, OUTAGE_AFTER_MS]) {
    recordReadFailure(STOP_ID, { userMessage: cause }, now);
  }
  const gladys = createdGladys();
  gladys.devices.pop();
  // Nothing left to add, then the other stop, not created: it does not count as one that reads.
  const statusOf = (stops) =>
    describeStatus(
      gladys,
      normalizeConfig({ stops, stm_api_key: 'k', watch_metro: false, language: 'fr' }),
    );
  assert.deepEqual(statusOf(STOP), { connected: false, message: wait });
  const waiting = statusOf(`${STOP}, ${OTHER}`);
  assert.equal(waiting.connected, false);
  assert.ok(waiting.message.en.startsWith(`${wait.en} Ready: `), waiting.message.en);
  assert.ok(waiting.message.fr.startsWith(`${wait.fr} Prêt : `), waiting.message.fr);
});

test('a bike station, whose counts have no "unknown", keeps them and is no outage', async () => {
  const gladys = createdGladys();
  const id = 'bixi-station:3';
  const settings = normalizeConfig({ bixi_stations: '3' });
  stubFetch({ '/': DOWN });
  for (let i = 0; i < 2 * OUTAGE_POLLS; i += 1) {
    assert.match((await poll(gladys, id, settings)).message, /503/);
  }
  assert.deepEqual(gladys.published, []);
  assert.deepEqual(outageOf([id]).keys, []);
});

test('a line never seen before is not news', async () => {
  const gladys = createdGladys();
  for (const answer of [{ alerts: [] }, { alerts: [] }, DISRUPTED]) {
    assert.equal(await readLines(gladys, answer), 'ok');
  }
  assert.equal(lineOf(gladys)[0], 'Perturbé');
  assert.deepEqual(gladys.sceneEvents, []);
});
