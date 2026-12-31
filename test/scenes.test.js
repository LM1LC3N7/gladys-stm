// -----------------------------------------------------------------------------
// Scene triggers (computed between two polls) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { etatService, interruption, stopTimesPayload } from './helpers/fixtures.js';
import { encodeFeed } from './helpers/gtfsRealtimeEncoder.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  bixiStationEvents,
  clearSceneMemory,
  departureCrossings,
  metroEvents,
  publishSceneEvents,
  SCENE_TRIGGERS,
} from '../src/scenes/triggers.js';
import { scheduledDepartures } from '../src/api/transitous.js';
import { DEVICE_TYPE as BIKE_TYPE } from '../src/devices/bixiStation.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearStmCache, TRIP_UPDATES_PATH } from '../src/api/stm.js';
import { ETAT_SERVICE_PATH, METRO_STATUS } from '../src/api/metro.js';

const config = normalizeConfig({ stm_api_key: 'k', stops: '52743' });

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearStmCache();
});
afterEach(() => restoreFetch());

const NOW = Date.UTC(2027, 0, 5, 11) / 1000;
const bus = (run, minutes) => ({
  run,
  passage: run,
  route: 'R',
  minutes,
  time: NOW + minutes * 60,
});

/** The thresholds that fire, read after read. */
const crossed = (...boards) => {
  const passages = [];
  return boards.map((board) =>
    departureCrossings(passages, board, NOW).map(({ threshold }) => threshold),
  );
};

test('a bus is followed by its passage: every threshold it crosses fires once', () => {
  assert.deepEqual(crossed([bus('A', 11)], [bus('A', 4)]), [[], [5, 10]]);
  assert.deepEqual(crossed([bus('A', 6)], [bus('A', 5)]), [[], [5]]);
  // The next bus taking the place of the one that left is not a crossing.
  assert.deepEqual(crossed([bus('A', 1)], [bus('B', 9)]), [[], []]);
  // A bus appearing on the board did not approach; put off, then it does.
  assert.deepEqual(crossed([], [bus('A', 2)], [bus('A', 4)], [bus('A', 3)]), [[], [], [], [3]]);
  // Without a trip it cannot be followed.
  assert.deepEqual(crossed([bus(undefined, 11)], [bus(undefined, 4)]), [[], []]);
});

test('an estimate going back and forth, or missing once, is one bus', () => {
  assert.deepEqual(crossed([bus('A', 6)], [bus('A', 5)], [bus('A', 6)], [bus('A', 5)]), [
    [],
    [5],
    [],
    [],
  ]);
  assert.deepEqual(crossed([bus('A', 6)], [], [bus('A', 4)]), [[], [], [5]]);
});

test('the same trip on another day is another bus', () => {
  const at = (minutes, now) => ({ ...bus('A', minutes), time: now + minutes * 60 });
  const passages = [];
  const read = (now, ...minutes) =>
    departureCrossings(
      passages,
      minutes.map((wait) => at(wait, now)),
      now,
    ).map(({ threshold }) => threshold);
  // Today's and tomorrow's, listed together.
  assert.deepEqual(read(NOW, 6, 1446), []);
  assert.deepEqual(read(NOW + 60, 5, 1445), [5]);
  assert.deepEqual(read(NOW + 120, 4, 1444), []);
  assert.equal(passages.length, 2);
  // A day later, tomorrow's is the one that approached.
  assert.deepEqual(read(NOW + 86_400, 6), [10, 15]);
  assert.deepEqual(read(NOW + 86_460, 5), [5]);
  // The one of the day before is forgotten.
  assert.equal(passages.length, 1);
});

test('metro events: one per line whose status changed, unknown is a hole', () => {
  const lines = (statuses) =>
    Object.entries(statuses).map(([id, status]) => ({
      id,
      status,
      message: '',
      name: { en: id, fr: id },
    }));
  const { NORMAL, DISRUPTED, NOTICE, UNKNOWN } = METRO_STATUS;
  assert.deepEqual(
    metroEvents(
      { lines: lines({ 1: NORMAL, 2: DISRUPTED, 4: NORMAL, 5: DISRUPTED }) },
      { lines: lines({ 1: DISRUPTED, 2: NORMAL, 4: NOTICE, 5: UNKNOWN }) },
    ).map(({ line, event }) => [line.id, event]),
    [
      ['1', 'disrupted'],
      ['2', 'restored'],
      ['4', 'notice'],
    ],
  );
});

test('a station leaving and coming back to the feed is one event each way', () => {
  const live = { bikes: 3, docks: 4, installed: true };
  const removed = { bikes: 0, docks: 0, installed: false, absent: true };
  assert.deepEqual(bixiStationEvents(live, removed), ['out_of_service']);
  assert.deepEqual(bixiStationEvents(removed, removed), []);
  assert.deepEqual(bixiStationEvents(removed, live), ['back_in_service']);
  // Already out of service before it was removed: nothing new to announce.
  assert.deepEqual(bixiStationEvents({ ...live, installed: false }, removed), []);
});

test('BIXI events', () => {
  assert.deepEqual(bixiStationEvents({ bikes: 2, docks: 0 }, { bikes: 0, docks: 2 }), [
    'no_bike',
    'docks_back',
  ]);
  assert.deepEqual(bixiStationEvents({ installed: true }, { installed: false }), [
    'out_of_service',
  ]);
  assert.deepEqual(bixiStationEvents({}, { bikes: 0 }), []);
});

test('the metro trigger fires on the second poll, never on the first', async () => {
  const gladys = createFakeGladys();
  stubFetch({ [ETAT_SERVICE_PATH]: etatService() });
  await pollDevice(gladys, { external_id: 'stm-metro:network' }, config);
  assert.deepEqual(gladys.sceneEvents, []);

  restoreFetch();
  stubFetch({ [ETAT_SERVICE_PATH]: etatService([interruption('2')]) });
  clearPollSchedule();
  await pollDevice(gladys, { external_id: 'stm-metro:network' }, config);
  assert.equal(gladys.sceneEvents.length, 1);
  assert.equal(gladys.sceneEvents[0].key, SCENE_TRIGGERS.METRO_STATUS_CHANGED);
  assert.deepEqual(
    { ...gladys.sceneEvents[0].data, message: undefined },
    { line: '2', line_name: 'Ligne orange', event: 'disrupted', message: undefined },
  );
});

test('the departure trigger carries the stop device and the threshold as a string', async () => {
  const gladys = createFakeGladys();
  const now = Math.floor(Date.now() / 1000);
  const feedAt = (seconds) =>
    encodeFeed({
      entities: [
        {
          tripUpdate: {
            trip: { tripId: 'T1', routeId: '24' },
            stopTimeUpdates: [{ stopId: '52743', departure: { time: now + seconds } }],
          },
        },
      ],
    });
  stubFetch({ [TRIP_UPDATES_PATH]: feedAt(7 * 60 + 30) });
  await pollDevice(gladys, { external_id: 'stm-bus-stop:52743' }, config);
  restoreFetch();
  stubFetch({ [TRIP_UPDATES_PATH]: feedAt(4 * 60 + 30) });
  clearPollSchedule();
  clearStmCache();
  await pollDevice(gladys, { external_id: 'stm-bus-stop:52743' }, config);

  assert.deepEqual(gladys.sceneEvents, [
    {
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: 'stm-bus-stop:52743',
        stop_name: 'Bus – arrêt 52743',
        route: '24',
        threshold: '5',
        minutes: 4,
      },
    },
  ]);
});

/** The thresholds a stop fires from a timetable payload, read every minute. */
async function timetableThresholds(entries, minutes, overrides, late = 0) {
  const start = NOW * 1000;
  const payload = stopTimesPayload(start, entries);
  payload.stopTimes.forEach((entry, index) => {
    const { pole, scheduled, ...rest } = overrides[index];
    if (pole) entry.place.stopId = `ca-qc-STM_${pole}`;
    if (scheduled === false) delete entry.place.scheduledDeparture;
    Object.assign(entry, rest);
  });
  const passages = [];
  const fired = [];
  for (let minute = 0; minute <= minutes; minute += 1) {
    const now = start + minute * 60_000;
    // The bus loses `late` seconds a minute on its timetable.
    for (const [index, { place }] of payload.stopTimes.entries()) {
      const due = start + entries[index].minutes * 60_000 + minute * late * 1000;
      place.departure = new Date(due).toISOString();
    }
    restoreFetch();
    stubFetch({ '/v5/stoptimes': payload });
    const departures = await scheduledDepartures({ id: '52743', routes: [] }, { now });
    fired.push(...departureCrossings(passages, departures, now / 1000));
  }
  restoreFetch();
  return fired.map(({ threshold }) => threshold);
}

test('a trip calling twice at the pole fires once per call', async () => {
  const trip = { tripId: '20270105_06:32_ca-qc-STM_302248466', pole: '52743' };
  const once = [15, 10, 5, 3, 2, 1];
  const calls = [{ minutes: 17.5 }, { minutes: 47.5 }];
  assert.deepEqual(await timetableThresholds(calls, 17, [trip, trip]), once);
  assert.deepEqual(await timetableThresholds(calls, 50, [trip, trip]), [...once, ...once]);
  // A bus getting later and later keeps its passage.
  assert.deepEqual(await timetableThresholds([{ minutes: 7.5 }], 12, [trip], 20), [5, 3, 2, 1]);
  // Without the pole or the scheduled time, the calls are told apart as well.
  assert.deepEqual(
    await timetableThresholds(calls, 50, [{ tripId: trip.tripId }, { tripId: trip.tripId }]),
    [...once, ...once],
  );
  const unscheduled = { ...trip, scheduled: false };
  assert.deepEqual(await timetableThresholds(calls, 50, [unscheduled, unscheduled]), [
    ...once,
    ...once,
  ]);
  // Without a trip a bus cannot be followed.
  assert.deepEqual(await timetableThresholds(calls, 50, [{ tripId: '' }, { tripId: '' }]), []);
});

test('a bus calling at the next pole too is announced once', async () => {
  const tripId = '20270105_06:32_ca-qc-STM_302248466';
  const [here, next, third] = ['52743', '52744', '52745'].map((pole) => ({ tripId, pole }));
  const once = [15, 10, 5, 3, 2, 1];
  // One minute later, then a quarter of an hour later, as the STM timetable has them.
  for (const wait of [18.5, 32.5]) {
    const calls = [{ minutes: 17.5 }, { minutes: wait }];
    assert.deepEqual(await timetableThresholds(calls, 40, [here, next]), once);
    // The other pole first: this one counts.
    assert.deepEqual(await timetableThresholds(calls, 40, [next, here]), once);
  }
  // A bus that only calls at the other poles is on the board: once as well.
  const calls = [{ minutes: 17.5 }, { minutes: 18.5 }];
  assert.deepEqual(await timetableThresholds(calls, 40, [next, third]), once);
  // Another trip at the next pole is another bus.
  const other = { ...next, tripId: '20270105_06:42_ca-qc-STM_302248467' };
  assert.equal((await timetableThresholds(calls, 40, [here, other])).length, 12);
});

test('real time: one event per threshold for a wavering estimate, and per call of a loop', async (t) => {
  const gladys = createFakeGladys();
  /** Reads the stop every minute; `reads`: the [stop_sequence, minutes away] listed. */
  const poll = async (reads, ...trip) => {
    const tripId = trip.length > 0 ? trip[0] : 'T1';
    gladys.sceneEvents.length = 0;
    clearSceneMemory();
    for (const [minute, calls] of reads.entries()) {
      const now = NOW + minute * 60;
      t.mock.timers.reset();
      t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
      stubFetch({
        [TRIP_UPDATES_PATH]: encodeFeed({
          entities: [
            {
              tripUpdate: {
                trip: { tripId, routeId: '24' },
                stopTimeUpdates: calls.map(([stopSequence, minutes]) => ({
                  stopSequence,
                  stopId: '52743',
                  departure: { time: now + minutes * 60 },
                })),
              },
            },
          ],
        }),
      });
      clearPollSchedule();
      clearStmCache();
      await pollDevice(gladys, { external_id: 'stm-bus-stop:52743' }, config);
      restoreFetch();
    }
    return gladys.sceneEvents.map(({ data }) => `${data.threshold}:${data.minutes}`);
  };
  // The bus stands at a light: 6, 5, 6, 5, 4 minutes.
  assert.deepEqual(await poll([[[3, 6.5]], [[3, 5.5]], [[3, 6.1]], [[3, 5.2]], [[3, 4.5]]]), [
    '5:5',
  ]);
  // The loop comes back three minutes later: that call is announced as well.
  const loop = [0, 1, 2, 3, 4, 5].map((minute) =>
    [
      [3, 3.5 - minute],
      [20, 6.5 - minute],
    ].filter(([, minutes]) => minutes > 0),
  );
  assert.deepEqual(await poll(loop), ['2:2', '5:5', '1:1', '3:3', '2:2', '1:1']);
  // Without a trip_id a bus cannot be followed.
  assert.deepEqual(await poll([[[3, 6.5]], [[3, 4.5]]], undefined), []);
});

test('a bike station fires from its second read on', async () => {
  const gladys = createFakeGladys();
  const blueprint = { type: BIKE_TYPE, key: 'bikes:1', deviceExternalId: () => 'bikes:1' };
  const read = (reading) => publishSceneEvents(gladys, blueprint, 'Station', reading, 'en');
  await read({ absent: true });
  assert.deepEqual(gladys.sceneEvents, []);
  await read({ bikes: 1, installed: true });
  await read({ bikes: 0, installed: true });
  assert.deepEqual(
    gladys.sceneEvents.map(({ data }) => data.event),
    ['back_in_service', 'no_bike'],
  );
});

test('scene action get_next_departures reads now and filters by route', async () => {
  const now = Math.floor(Date.now() / 1000);
  stubFetch({
    [TRIP_UPDATES_PATH]: encodeFeed({
      entities: [
        {
          tripUpdate: {
            trip: { tripId: 'A', routeId: '747' },
            stopTimeUpdates: [{ stopId: '52743', departure: { time: now + 90 } }],
          },
        },
        {
          tripUpdate: {
            trip: { tripId: 'B', routeId: '24' },
            stopTimeUpdates: [{ stopId: '52743', departure: { time: now + 400 } }],
          },
        },
      ],
    }),
  });
  const outputs = await SCENE_ACTIONS.get_next_departures(createFakeGladys(), {
    fields: { stop: 'stm-bus-stop:52743', route: '24' },
    config,
  });
  assert.deepEqual(outputs, {
    route: '24',
    minutes: 6,
    following_minutes: null,
    summary: '24 6 min',
    count: 1,
  });
});

test('scene action get_metro_status', async () => {
  stubFetch({ [ETAT_SERVICE_PATH]: etatService([interruption('5')]) });
  const outputs = await SCENE_ACTIONS.get_metro_status(createFakeGladys(), {
    fields: { line: '5' },
    config,
  });
  assert.equal(outputs.line_name, 'Ligne bleue');
  assert.equal(outputs.status, 'disrupted');
  assert.equal(outputs.status_label, 'Perturbé');
  assert.equal(outputs.normal, false);

  await assert.rejects(
    SCENE_ACTIONS.get_metro_status(createFakeGladys(), {
      fields: { line: '5' },
      config: normalizeConfig({ watch_metro: false }),
    }),
    /metro is not watched/,
  );
});
