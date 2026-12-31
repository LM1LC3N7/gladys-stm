# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.2.9] - 2026-12-31

### Fixed

- During an outage of the STM (or Transitous, without a key), the last departures and line statuses
  stayed on screen as if they were current, and the configuration page said "connected". After about 3
  minutes (three failed reads in a row at least), a stop now shows 999 and "No data right now", the
  metro lines `Unknown`, and the configuration page says so, until the next good read.
- "STM bus approaching" could announce, once the source was back, a bus already gone, or a threshold
  crossed up to 15 minutes earlier. A bus that left during the failure is no longer announced, and after
  5 minutes without a good read the thresholds crossed meanwhile are dropped.
- An empty answer of the departures feed read as "No upcoming departure". It is now a failed read.
- A metro line that changed while the STM messages left it out is announced when it is back in them.
  Such an event was lost.

## [0.2.8] - 2026-12-31

### Fixed

- A bus several hours or days away read in minutes ("~5200 min"). In the summary, on the dashboard card
  and in the text of the scene action, a wait of more than 120 minutes now reads in hours ("~7 h"), and
  from 48 hours in days ("~3 d", « ~3 j » in French). The minutes of the devices and of the scenes stay
  in minutes.

## [0.2.7] - 2026-12-31

### Fixed

- Without an STM key, a stop listed the scheduled buses of the poles around it as its own (Transitous
  answers for them too), and a quiet pole next to a busy one could miss its own, as the 368 at Laurier /
  du Parc (51713). Only the pole itself is asked now, for the departures and for the routes
  shown with a suggested stop. The number of requests does not change.
  A stop that you filter on a route calling only at the pole across the street now says 999:
  use the code on the sign of that pole. "STM bus approaching" does not start for those buses any more.

## [0.2.6] - 2026-12-31

### Fixed

- "STM bus approaching" trigger: it fires once per departure and threshold. It could start a scene several
  times for one bus:
  - in real time, when the estimate went back and forth around the threshold (6, 5, 6, 5 minutes);
  - with the timetable (no STM key), when the bus also calls at the next pole of the crossing, or
    twice at this one.
- The same trigger: a bus missing from one refresh, just when it crosses the threshold, now fires at
  the next one.
- The same trigger, with the timetable: a bus first seen at the next pole of the crossing, before
  the watched one is among the departures listed, is announced once.
- The same trigger: when the feed does not number the calls of a trip, both passages of a loop are
  announced.
- The same trigger: a saved configuration does not announce the same bus again.
- The same trigger: a bus missing from the board, then back on it just after its departure, is not
  announced any more.

### Security

- `ws` 8.23.4 in the lock (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr,
  GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525; dependency of the integration SDK);
  the development tools updated there too (`npm audit`: 0).

## [0.2.5] - 2026-12-09

### Changed

- Trademark notice (owner named, unofficial, not affiliated; no logo on the cover)

## [0.2.4] - 2026-12-03

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of the integration SDK).

### Changed

- Declared for Canada only (`countries: ["CA"]`): the Gladys catalog of an
  instance located elsewhere no longer lists it in its browse views (the
  search still finds it). Requires Gladys 5.3.0 or later.

## [0.2.3] - 2026-10-13

### Changed

- Shared tooling of the LM1LC3N7 Gladys integrations: CI on Node 22 and 24 with `npm audit`, Release workflow driven by this changelog, GitHub Releases from its sections, grouped Dependabot updates.
- Gladys integration SDK 0.15: poll-frequency and batch validation of the discovered devices, state heartbeat, the SDK fake Gladys for the tests.

## [0.2.2] - 2026-10-11

### Fixed

- With an STM key, the bus stops added from the Discover tab (suggested near
  the house) showed no departure: the real-time feed was only decoded for the
  stops typed in the configuration. Every stop is decoded now.

## [0.2.1] - 2026-10-10

### Changed

- Bus stop and BIXI station devices are named "Bus – …" and "BIXI – …", so
  the two kinds are easy to tell apart in the Discover tab and the device
  list. Devices already added keep their name: rename them in Gladys, or
  delete and add them again.
- A BIXI station missing from the network feed (removed for the winter) is
  shown as removed: 0 bikes, 0 docks, a "Removed from the BIXI network" state,
  an orange dot on the device, one "out of service" scene event (one "back in
  service" when it returns), and a read every 15 minutes instead of an error
  every minute. It used to keep its last values all winter.
- GitHub Actions updated (checkout 7, setup-node 7, Docker actions), and
  Dependabot now groups the action updates in a single pull request.

## [0.2.0] - 2026-10-10

### Added

- Next STM bus departures for the watched stops, from the STM GTFS-Realtime
  feed, read once per interval for all the stops.
- Status of the four metro lines, from the STM i3 service-status API.
- BIXI stations: bikes, e-bikes and free docks, from the open GBFS feed.
- Dashboard widgets: bus departures, metro status, BIXI station.
- Scene triggers: bus approaching, metro status changed, BIXI station changed.
- Scene actions: read the next buses of a stop, read a metro line status.
- Configuration actions: test the STM API key, find a bus stop, find a BIXI
  station.
- Works without any account: the bus stops and BIXI stations closest to the
  house (Gladys house location) are offered in the Discover tab, named with
  their street corner and the direction of their routes.
- Without an STM key, the scheduled bus times from Transitous, marked "~"; the
  key adds real time and the metro status.
- The connection status line tells what to do next (locate the house, add the
  devices, what a key would add).
- A step-by-step guide to get the STM key in the user documentation.

[Unreleased]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.9...HEAD
[0.2.9]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/LM1LC3N7/gladys-stm/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/LM1LC3N7/gladys-stm/releases/tag/v0.2.0
