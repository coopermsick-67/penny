import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCHEDULE, cleanSchedule, cleanEntry, slotsOf, nextRun, schedulePlan, missedScans, entryOf, describe } from "../schedule.js";
import { sanitizeSettings } from "../core.js";
const at = (d, h, m = 0) => new Date(2027, 0, d, h, m); // 3 January 2027 is a Sunday
const all = [0, 1, 2, 3, 4, 5, 6];
const entry = o => cleanEntry({ what: "both", days: all, mode: "every", every: 6, start: "00:00", ...o }, "x");

test("standard schedule: both stores every 6 hours and a deep scan on Sunday at 10 PM", () => {
  const s = sanitizeSettings({ settingsVersion: 7, morningEnabled: true, morningTime: "07:00", deepMonEnabled: true, zip: "45150" });
  assert.deepEqual(s.schedule, DEFAULT_SCHEDULE);
  const plan = schedulePlan(s, at(3, 13));
  assert.deepEqual(plan.map(p => [p.type, +p.when]), [["both", +at(3, 18)], ["deep-both", +at(3, 22)]]);
  assert.deepEqual(schedulePlan(s, at(3, 22)).map(p => +p.when), [+at(4, 0), +at(10, 22)], "a scan that just started is planned for its next turn");
  assert.deepEqual(slotsOf(s.schedule[0]), [0, 360, 720, 1080]);
});
test("every few hours: anchor, window, window past midnight and chosen days", () => {
  assert.deepEqual(slotsOf(entry({ every: 4, start: "06:30" })), [150, 390, 630, 870, 1110, 1350]);
  assert.deepEqual(slotsOf(entry({ every: 5, start: "08:00", end: "20:00" })), [480, 780, 1080]);
  const night = entry({ every: 3, start: "21:00", end: "03:00", days: [6] });
  assert.equal(+nextRun(night, at(2, 20)), +at(2, 21));
  assert.equal(+nextRun(night, at(3, 1)), +at(3, 3), "Saturday's window ends on Sunday morning");
  assert.equal(+nextRun(night, at(3, 4)), +at(9, 21));
  const weekdays = entry({ days: [1, 2, 3, 4, 5], mode: "at", times: ["18:15", "07:00", "07:00", "99:00"] });
  assert.deepEqual(weekdays.times, ["07:00", "18:15"]);
  assert.equal(+nextRun(weekdays, at(1, 19)), +at(4, 7));
  assert.equal(+nextRun(weekdays, at(4, 7)), +at(4, 18, 15));
  // The next run is always the earliest one, checked minute by minute.
  for (const e of [night, weekdays, entry({ every: 7, start: "23:00", end: "22:00", days: [1, 2] })]) for (let h = 0; h < 200; h += 3) {
    const now = at(3, h, 7), next = nextRun(e, now);
    const every = []; for (let day = -2; day < 20; day++) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day); if (e.days.includes(d.getDay())) for (const m of slotsOf(e)) every.push(+new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m)); }
    const first = Math.min(...every.filter(t => t > +now)); assert.equal(+next, first);
  }
});
test("bad entries are dropped, an empty schedule stays empty, and everything can be switched off", () => {
  assert.equal(entry({ days: [] }), null); assert.equal(entry({ what: "toString" }), null); assert.equal(entry({ mode: "at", times: [] }), null);
  assert.equal(entry({ every: -3 }).every, 1); assert.equal(entry({ every: 500 }).every, 24);
  assert.deepEqual(sanitizeSettings({ schedule: [] }).schedule, []);
  const twice = cleanSchedule([{ id: "a", what: "lowes", days: [1], times: ["01:00"], mode: "at" }, { id: "a", what: "deep", days: [1], times: ["01:00"], mode: "at" }]);
  assert.equal(new Set(twice.map(e => e.id)).size, 2);
  assert.deepEqual(schedulePlan(sanitizeSettings({ autoScans: false })), []);
  assert.deepEqual(schedulePlan(sanitizeSettings({ schedule: DEFAULT_SCHEDULE.map(e => ({ ...e, on: false })) })), []);
});
test("missed scans are caught up once, and a deep scan replaces the quick one", () => {
  const s = sanitizeSettings({});
  const alarms = [{ name: "scan:both", scheduledTime: 10 }, { name: "scan:deep", scheduledTime: 99 }, { name: "clearance", scheduledTime: 1 }];
  assert.deepEqual(missedScans(alarms, s, 50), ["clearance", "lowes"]);
  assert.deepEqual(missedScans(alarms, s, 100), ["deep", "lowes-deep"]);
  assert.deepEqual(missedScans(alarms, { ...s, autoScans: false }, 100), []);
  assert.equal(entryOf(s, "watchdog"), null);
  assert.equal(describe(s.schedule[1]).days, "Sundays"); assert.equal(describe(entry({ every: 1 })).count, 24);
});
