/* npm test — node's runner. The pure summary layer: compaction (no truncation), the complete flag
   on partial source failures, and the per-scope cache key (one scope's summary is never another's). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { toSummary, summaryCacheKey, raisedForAlarm } from "./summary.ts";

const STATS = { failure: 1, alarm: 2, inform: 0, total: 3 };
const RECS = [
  { id: "a:1", raisedAt: "2026-12-03T10:00:00Z", device: "external_ems_1_pcs", signal: "fault_status" },
  { id: "b:2", device: "external_ems_2_bms", signal: "fuse_fault" },
  { id: "c:3", raisedAt: "2026-12-03T10:05:00Z" },
];
const clean = { unreadSubstreams: [] as string[], s1Unread: false };
const result = { records: RECS, stats: STATS, total: 3, coverage: clean };

test("summary carries the count, stats and every raised id (no truncation)", () => {
  const s = toSummary(result, "2026-12-03T10:06:00Z", true);
  assert.equal(s.total, 3);
  assert.deepEqual(s.stats, STATS);
  assert.equal(s.raised.length, 3);                       // all three, not capped
  assert.deepEqual(s.raised[0], { id: "a:1", raisedAt: "2026-12-03T10:00:00Z", device: "external_ems_1_pcs", signal: "fault_status" });
  assert.equal(s.complete, true);
});

test("complete is false when a substream, S1, or the alarm log failed to read", () => {
  assert.equal(toSummary({ ...result, coverage: { unreadSubstreams: ["bms_extended"], s1Unread: false } }, "t", true).complete, false);
  assert.equal(toSummary({ ...result, coverage: { unreadSubstreams: [], s1Unread: true } }, "t", true).complete, false);
  assert.equal(toSummary(result, "t", false).complete, false);          // log read failed
  // and the count is still reported, never zeroed, on a partial read
  const partial = toSummary({ ...result, coverage: { unreadSubstreams: ["io_module"], s1Unread: false } }, "t", true);
  assert.equal(partial.total, 3);
  assert.deepEqual(partial.unreadSubstreams, ["io_module"]);
});

test("cache key isolates every authorization scope and is stable within one", () => {
  const a = summaryCacheKey("Bearer AAA", "gw1", "siteA");
  assert.notEqual(a, summaryCacheKey("Bearer BBB", "gw1", "siteA"));   // different token -> never shared
  assert.notEqual(a, summaryCacheKey("Bearer AAA", "gw2", "siteA"));   // gateway scoped
  assert.notEqual(a, summaryCacheKey("Bearer AAA", "gw1", "siteB"));   // site scoped
  assert.equal(a, summaryCacheKey("Bearer AAA", "gw1", "siteA"));      // reused only within the exact scope
  assert.equal(a.includes("AAA"), false);                             // the raw token is not in the key
});

test("cache key is order-independent in sourceIds but distinct per cabinet set", () => {
  assert.equal(
    summaryCacheKey("Bearer AAA", "gw1", "siteA", ["pcs", "bms"]),
    summaryCacheKey("Bearer AAA", "gw1", "siteA", ["bms", "pcs"]),
  );
  assert.notEqual(
    summaryCacheKey("Bearer AAA", "gw1", "siteA", ["pcs"]),
    summaryCacheKey("Bearer AAA", "gw1", "siteA", ["pcs", "bms"]),
  );
});

test("raisedForAlarm keeps the last complete set through a partial read", () => {
  const complete = { total: 2, stats: STATS, raised: RECS.slice(0, 2), complete: true, unreadSubstreams: [], asOf: "t" };
  const partial  = { total: 1, stats: STATS, raised: RECS.slice(0, 1), complete: false, unreadSubstreams: ["io_module"], asOf: "t" };
  // complete read -> act on it, and it becomes the retained set
  assert.deepEqual(raisedForAlarm(complete, []).map((r) => r.id), ["a:1", "b:2"]);
  // partial read -> act on the last complete set, NOT the shrunken one (no false clear)
  assert.deepEqual(raisedForAlarm(partial, complete.raised).map((r) => r.id), ["a:1", "b:2"]);
  // no summary (loading / hard error) -> act on nothing, as the old full-fetch did when it threw
  assert.deepEqual(raisedForAlarm(undefined, complete.raised), []);
});
