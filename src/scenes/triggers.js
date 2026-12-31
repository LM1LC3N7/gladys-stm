// -----------------------------------------------------------------------------
// Scene triggers (manifest `scene_triggers`, Gladys >= 5.1.0).
//
// A device feature is a state, and Gladys already knows how to start a scene
// on a state. A scene trigger is the other thing: an event, something that
// HAPPENED between two reads — the orange line just went down, the bus crossed
// the "5 minutes away" mark, the last bike of a station was taken. The core
// matches the event against the filters the scene author configured, and it
// only does equality and membership: every threshold is decided here, and
// travels as a plain value the scene can compare for equality.
//
// Events are computed from two consecutive reads of the same device, in the
// poll path (see `pollDevice` in src/devices/index.js):
//   - nothing fires on the first read after a start: there is no transition
//     without a previous value, and a container restart must not announce
//     that the metro "just went back to normal";
//   - a value the feed did not send is not a transition either.
//
// A failed publication only costs the event: the poll has already published
// its states.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { DEVICE_TYPE as BUS_STOP_TYPE } from '../devices/busStop.js';
import { DEVICE_TYPE as METRO_TYPE } from '../devices/metroStatus.js';
import { DEVICE_TYPE as BIXI_TYPE } from '../devices/bixiStation.js';
import { METRO_STATUS } from '../api/metro.js';

const logger = createLogger({ name: 'scenes' });

/** Keys of the `scene_triggers` declared in the manifest. Never rename one. */
export const SCENE_TRIGGERS = {
  DEPARTURE_APPROACHING: 'departure_approaching',
  METRO_STATUS_CHANGED: 'metro_status_changed',
  BIXI_STATION_CHANGED: 'bixi_station_changed',
};

/**
 * The "minutes before the departure" marks a scene can wait for. They are the
 * options of the `threshold` select of the manifest: test/manifest.test.js
 * keeps both lists identical.
 */
export const DEPARTURE_THRESHOLDS = [1, 2, 3, 5, 10, 15];

/** Values of the `event` field of the metro trigger. */
export const METRO_EVENTS = {
  DISRUPTED: 'disrupted',
  RESTORED: 'restored',
  NOTICE: 'notice',
};

/** Values of the `event` field of the BIXI trigger. */
export const BIXI_EVENTS = {
  NO_BIKE: 'no_bike',
  BIKES_BACK: 'bikes_back',
  NO_DOCK: 'no_dock',
  DOCKS_BACK: 'docks_back',
  OUT_OF_SERVICE: 'out_of_service',
  BACK_IN_SERVICE: 'back_in_service',
};

/** @type {Map<string, unknown>} previous reading (a stop: its passages), per blueprint key. */
const previousReadings = new Map();

/** Forget every previous reading (configuration change, tests). */
export function clearSceneMemory() {
  previousReadings.clear();
}

const isCount = (value) => Number.isFinite(value);

/**
 * Two times of the same passage are never this far apart, and two runs of the
 * same trip_id (one a day) always are.
 */
const SAME_RUN_SECONDS = 12 * 60 * 60;

/**
 * @typedef {{ id: string, here?: string, time: number, marks: Map<number, boolean> }} Passage
 *   One call of one run at the stop. `time`: when it was first said due
 *   (POSIX seconds); `marks`: the thresholds it was seen above, true once fired;
 *   `here`: its trip, when it calls at the watched pole itself
 */

/**
 * The thresholds the buses of a stop just crossed.
 *
 * A bus is followed by its passage (`passage` of a departure: its trip and its
 * call at the stop), so the next bus of the same route taking the place of the
 * one that just left is never mistaken for a crossing, nor is the same trip of
 * the next day. Every mark crossed fires, not only the closest one: a stop read
 * every five minutes can go from 11 to 4 in one step, and a scene waiting for
 * "10" is as entitled to run as one waiting for "5". A bus never seen above a
 * mark does not fire it: it appeared, it did not approach.
 *
 * A mark fires once per passage: an estimate that goes 6, 5, 6, 5 is one bus.
 * One missing from a read is still followed at the next one.
 *
 * @param {Passage[]} passages what is known of the passages, updated
 * @param {{ passage?: string, tripId?: string, elsewhere?: boolean, route: string,
 *   time: number, minutes: number }[]} departures
 * @param {number} nowSeconds POSIX time
 * @returns {{ departure: object, threshold: number }[]}
 */
export function departureCrossings(passages, departures, nowSeconds) {
  const kept = passages.filter(({ time }) => time > nowSeconds - SAME_RUN_SECONDS);
  passages.splice(0, passages.length, ...kept);
  const crossings = [];
  for (const departure of departures) {
    if (!departure.passage) continue;
    // The timetable also lists the poles next to this one: a bus calling at both
    // is followed here only, not announced once per pole.
    if (departure.elsewhere && passages.some(({ here }) => here === departure.tripId)) continue;
    let passage = passages.find(
      ({ id, time }) =>
        id === departure.passage && Math.abs(time - departure.time) < SAME_RUN_SECONDS,
    );
    if (!passage) {
      passage = { id: departure.passage, time: departure.time, marks: new Map() };
      if (!departure.elsewhere) passage.here = departure.tripId;
      passages.push(passage);
    }
    for (const threshold of DEPARTURE_THRESHOLDS) {
      const fired = passage.marks.get(threshold);
      if (departure.minutes > threshold) {
        passage.marks.set(threshold, fired ?? false);
      } else if (fired === false) {
        passage.marks.set(threshold, true);
        crossings.push({ departure, threshold });
      }
    }
  }
  return crossings;
}

/**
 * The metro events between two reads: one per line whose status changed.
 *
 * "Unknown" is a hole in the feed, not a status: a line going from disrupted
 * to unknown has not been restored, and one going from unknown to normal was
 * never down.
 *
 * @param {{ lines: { id: string, status: string }[] }} previous
 * @param {{ lines: { id: string, status: string, message: string }[] }} current
 * @returns {{ line: object, event: string }[]}
 */
export function metroEvents(previous, current) {
  const before = new Map((previous?.lines ?? []).map((line) => [line.id, line.status]));
  const events = [];
  for (const line of current?.lines ?? []) {
    const was = before.get(line.id);
    if (!was || was === METRO_STATUS.UNKNOWN || line.status === METRO_STATUS.UNKNOWN) continue;
    if (was === line.status) continue;
    if (line.status === METRO_STATUS.DISRUPTED) {
      events.push({ line, event: METRO_EVENTS.DISRUPTED });
    } else if (line.status === METRO_STATUS.NORMAL) {
      events.push({ line, event: METRO_EVENTS.RESTORED });
    } else if (line.status === METRO_STATUS.NOTICE && was === METRO_STATUS.NORMAL) {
      // A notice after a disruption is the service resuming: the RESTORED
      // event follows once the line is back to normal.
      events.push({ line, event: METRO_EVENTS.NOTICE });
    }
  }
  return events;
}

/**
 * The BIXI events between two reads of one station.
 *
 * @param {{ bikes?: number, docks?: number, installed?: boolean }} previous
 * @param {{ bikes?: number, docks?: number, installed?: boolean }} current
 * @returns {string[]} values of BIXI_EVENTS
 */
export function bixiStationEvents(previous, current) {
  // A station leaving the feed (removed for the winter) is one event, not
  // three: it reads as 0 bikes and 0 docks too, and "no bike left" plus "no
  // free dock" on top of "out of service" would run three scenes for one
  // fact. Its return is likewise one "back in service".
  if (current.absent && !previous.absent) {
    return previous.installed === false ? [] : [BIXI_EVENTS.OUT_OF_SERVICE];
  }
  if (previous.absent && !current.absent) {
    return current.installed === false ? [] : [BIXI_EVENTS.BACK_IN_SERVICE];
  }
  if (current.absent) {
    return [];
  }
  const events = [];
  if (isCount(previous.bikes) && isCount(current.bikes)) {
    if (previous.bikes > 0 && current.bikes === 0) events.push(BIXI_EVENTS.NO_BIKE);
    if (previous.bikes === 0 && current.bikes > 0) events.push(BIXI_EVENTS.BIKES_BACK);
  }
  if (isCount(previous.docks) && isCount(current.docks)) {
    if (previous.docks > 0 && current.docks === 0) events.push(BIXI_EVENTS.NO_DOCK);
    if (previous.docks === 0 && current.docks > 0) events.push(BIXI_EVENTS.DOCKS_BACK);
  }
  if (previous.installed === true && current.installed === false) {
    events.push(BIXI_EVENTS.OUT_OF_SERVICE);
  }
  if (previous.installed === false && current.installed === true) {
    events.push(BIXI_EVENTS.BACK_IN_SERVICE);
  }
  return events;
}

/**
 * The scene events a read produced, as `{ key, data }` ready for
 * `publishSceneEvent`.
 *
 * The device fields (`stop`, `station`) are `source: "devices"` selects: the
 * core compares the external_id sent here with the device the author picked.
 * The metro trigger has no device field — there is one metro — but a `line`
 * select instead.
 *
 * @param {object} blueprint the blueprint that was read
 * @param {string} deviceExternalId
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} previous the reading before this one (a stop: its passages)
 * @param {unknown} current the reading that was just made
 * @param {string} language
 * @returns {{ key: string, data: Record<string, string | number | boolean | null> }[]}
 */
export function sceneEventsBetween(
  blueprint,
  deviceExternalId,
  name,
  previous,
  current,
  language = 'fr',
) {
  switch (blueprint.type) {
    case BUS_STOP_TYPE:
      return departureCrossings(previous, current, Math.floor(Date.now() / 1000)).map(
        ({ departure, threshold }) => ({
          key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
          data: {
            stop: deviceExternalId,
            stop_name: name,
            route: departure.route,
            threshold: String(threshold),
            minutes: departure.minutes,
          },
        }),
      );
    case METRO_TYPE:
      return metroEvents(previous, current).map(({ line, event }) => ({
        key: SCENE_TRIGGERS.METRO_STATUS_CHANGED,
        data: {
          line: line.id,
          line_name: line.name[language],
          event,
          message: line.message,
        },
      }));
    case BIXI_TYPE:
      return bixiStationEvents(previous, current).map((event) => ({
        key: SCENE_TRIGGERS.BIXI_STATION_CHANGED,
        data: {
          station: deviceExternalId,
          station_name: name,
          event,
          bikes: current.bikes ?? null,
          electric_bikes: current.electricBikes ?? null,
          docks: current.docks ?? null,
        },
      }));
    default:
      return [];
  }
}

/**
 * Remember a fresh reading of a device and fire the scene events it produced.
 *
 * @param {object} gladys
 * @param {object} blueprint
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} reading what `blueprint.onPoll` returned
 * @param {string} [language]
 */
export async function publishSceneEvents(gladys, blueprint, name, reading, language) {
  if (reading === undefined || reading === null) {
    return;
  }
  // A stop remembers its passages, not its last board (`departureCrossings`).
  const isStop = blueprint.type === BUS_STOP_TYPE;
  const previous = previousReadings.get(blueprint.key) ?? (isStop ? [] : undefined);
  previousReadings.set(blueprint.key, isStop ? previous : reading);
  if (previous === undefined) {
    return;
  }

  const events = sceneEventsBetween(
    blueprint,
    blueprint.deviceExternalId(gladys),
    name,
    previous,
    reading,
    language,
  );
  for (const { key, data } of events) {
    try {
      await gladys.publishSceneEvent(key, data);
      logger.info(`Scene event ${key} fired for ${name}`);
    } catch (err) {
      logger.warn(`Scene event ${key} for ${name} could not be published: ${err.message}`);
    }
  }
}
