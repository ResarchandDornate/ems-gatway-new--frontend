/* npm test — node's runner. Parity cover for the pure classifier lifted out of fetchAlarms:
   the S1 + S2 + S4 merge, the filters and the coverage it reports. The central helpers it needs
   (numeric, episodes) and the already-derived open occurrences are injected, so the test exercises
   the real merge/filter/stats logic without pulling lib/central's fetch graph. Timestamps are
   "now" so commLost never fires. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyActiveAlarms, type AlarmSources, type ClassifyDeps } from "./classify.ts";
import type { GeneralRecord, FastBessSample, AlarmEvent, AlarmOccurrence } from "../central/index.ts";

const NOW = new Date().toISOString();

const g = (o: Partial<GeneralRecord>): GeneralRecord => ({
  substream: null, asset_id: null, point_id: null, signal: null, value: null, unit: null,
  category: null, quality: null, sample_time_utc: NOW, received_at_utc: NOW, data: {}, ...o,
});
const fb = (o: Partial<FastBessSample>): FastBessSample => ({
  source_id: "external_ems_1", bess_id: "1", sample_time_utc: NOW, received_at_utc: NOW,
  quality: "good", max_data_age_ms: null, data: {}, ...o,
});
const ev = (o: Partial<AlarmEvent>): AlarmEvent => ({
  event_id: null, correlation_id: null, source_id: null, asset_id: null, signal_name: null,
  event_type: null, severity: null, state: null, message: null, dedupe_key: null,
  occurrence_count: null, event_time_utc: NOW, received_at_utc: NOW, data: {}, ...o,
});

/* Faithful to lib/central/general numeric: finite Number(value), else null. */
const numeric = (r: GeneralRecord | undefined): number | null => {
  if (!r || r.value == null) return null;
  const n = Number(r.value);
  return Number.isFinite(n) ? n : null;
};
/* Resolved history is not exercised here; the app injects the real episodes(). */
const episodes = () => [];

const s2Fault = g({
  substream: "pcs_extended", asset_id: "external_ems_1_pcs", point_id: "p0001",
  signal: "fault_status", category: "fault_alarm", value: "1",
});
const s1Fault = fb({
  source_id: "external_ems_2",
  data: { bms_values: { fuse_fault: 1 }, bms_asset_id: "external_ems_2_bms" },
});
const s4Open = ev({
  event_id: "e1", dedupe_key: "d1", asset_id: "external_ems_3_dehumidifier",
  signal_name: "dehumidifier_alarm_status", event_type: "DEHUMIDIFIER_ALARM_STATUS_ACTIVE",
  severity: "Medium", state: "ACTIVE", message: "external_ems_3 Dehumidifier Alarm Status ACTIVE",
});
const s4Occ: AlarmOccurrence = { event: s4Open, raisedTs: Date.parse(NOW), clearedTs: null };

const src = (o: Partial<AlarmSources>): AlarmSources => ({
  per: [], s1: null, log: [], open: [], unreadSubstreams: [], substreamCount: 8, ...o,
});
const run = (s: Partial<AlarmSources>, filters = {}, extra: Partial<ClassifyDeps> = {}) =>
  classifyActiveAlarms("gw", "Site", src(s), { numeric, episodes, ...extra }, filters);

test("S2 only: a raised flag is one active failure", () => {
  const r = run({ per: [[s2Fault]] });
  assert.equal(r.total, 1);
  assert.equal(r.stats.failure, 1);
  assert.equal(r.records[0].source, "S2");
  assert.equal(r.records[0].alarmType, "failure");
  assert.equal(r.coverage.s2FlagsRead, 1);
  assert.equal(r.coverage.s1Unread, true);
});

test("S1 only: a fast-BESS fault bit is one active failure", () => {
  const r = run({ s1: [s1Fault] });
  assert.equal(r.total, 1);
  assert.equal(r.stats.failure, 1);
  assert.equal(r.records[0].source, "S1");
  assert.equal(r.coverage.s1FlagsRead >= 1, true);
  assert.equal(r.coverage.s1Unread, false);
});

test("S4 only: an open event with no flag is one alarm", () => {
  const r = run({ log: [s4Open], open: [s4Occ] });
  assert.equal(r.total, 1);
  assert.equal(r.stats.alarm, 1);
  assert.equal(r.records[0].source, "S4");
});

test("mixed S1 + S2 + S4: counts and stats add up", () => {
  const r = run({ per: [[s2Fault]], s1: [s1Fault], log: [s4Open], open: [s4Occ] });
  assert.equal(r.total, 3);
  assert.equal(r.stats.failure, 2);
  assert.equal(r.stats.alarm, 1);
  assert.equal(r.stats.total, 3);
});

test("deviceType filter narrows to that type", () => {
  const r = run({ per: [[s2Fault]], s1: [s1Fault], log: [s4Open], open: [s4Occ] }, { deviceType: "PCS" });
  assert.equal(r.total, 1);
  assert.equal(r.records.every((a) => a.deviceType === "PCS"), true);
});

test("sourceIds filter keeps only the chosen cabinet", () => {
  const r = run({ per: [[s2Fault]], s1: [s1Fault], log: [s4Open], open: [s4Occ] }, { sourceIds: ["external_ems_1"] });
  assert.equal(r.total, 1);
  assert.equal(r.records[0].device, "external_ems_1_pcs");
});

test("an acknowledged alarm drops out of the active filter", () => {
  const ackOf = (a: { signal: string }) => (a.signal === "fault_status" ? { at: 1, by: "op" } : null);
  const r = run({ per: [[s2Fault]], s1: [s1Fault], log: [s4Open], open: [s4Occ] }, { alarmStatus: "active" }, { ackOf });
  assert.equal(r.total, 2);
  assert.equal(r.records.some((a) => a.status === "acknowledged"), false);
});

test("pruneAcks is handed the full unfiltered set when no filter is applied", () => {
  let got = -1;
  run({ per: [[s2Fault]], s1: [s1Fault] }, {}, { pruneAcks: (recs) => { got = recs.length; } });
  assert.equal(got, 2);
});

test("a partial source failure is reported, not counted as zero", () => {
  const r = run({ per: [[s2Fault]], unreadSubstreams: ["bms_extended"], substreamCount: 8 });
  assert.equal(r.total, 1);
  assert.deepEqual(r.coverage.unreadSubstreams, ["bms_extended"]);
});

test("every source failing throws rather than showing an empty plant", () => {
  assert.throws(
    () => run({ per: [], s1: null, unreadSubstreams: ["a", "b"], substreamCount: 2 }),
    /No alarm source could be read/,
  );
});
