/* Run with: npm test  (node's built-in runner; no dependencies).
   v1.5.2 automation read-back confirmation + last_error / failure-evidence projections. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesCommandEvent, parseErrorList, evidenceText } from "./automationSignals.ts";

test("set_schedule is confirmed by a configuration_saved / schedule_updated event", () => {
  assert.equal(matchesCommandEvent("automation_set_schedule", "configuration_saved"), true);
  assert.equal(matchesCommandEvent("automation_set_schedule", "schedule_updated"), true);
  assert.equal(matchesCommandEvent("automation_set_schedule", "Configuration_Saved"), true); // case-insensitive
});

test("set_schedule is NOT confirmed by an unrelated enable/disable event", () => {
  assert.equal(matchesCommandEvent("automation_set_schedule", "automation_enabled"), false);
  assert.equal(matchesCommandEvent("automation_set_schedule", "pair_stopped"), false);
});

test("enable matches enabled/armed but never a disable event", () => {
  assert.equal(matchesCommandEvent("automation_enable", "automation_enabled"), true);
  assert.equal(matchesCommandEvent("automation_enable", "schedule_armed"), true);
  assert.equal(matchesCommandEvent("automation_enable", "automation_disabled"), false);
});

test("disable matches a disabled event only", () => {
  assert.equal(matchesCommandEvent("automation_disable", "automation_disabled"), true);
  assert.equal(matchesCommandEvent("automation_disable", "automation_enabled"), false);
});

test("rearm matches rearm / latch-clear events", () => {
  assert.equal(matchesCommandEvent("automation_rearm", "automation_rearmed"), true);
  assert.equal(matchesCommandEvent("automation_rearm", "latch_cleared"), true);
  assert.equal(matchesCommandEvent("automation_rearm", "configuration_saved"), false);
});

test("an unknown command type confirms on nothing", () => {
  assert.equal(matchesCommandEvent("pair_precheck", "configuration_saved"), false);
});

test("last_error array renders as a readable list (underscores -> spaces)", () => {
  assert.deepEqual(
    parseErrorList(["hard_blocked", "battery_contactors_not_ready", "bms_charge_not_allowed"]),
    ["hard blocked", "battery contactors not ready", "bms charge not allowed"],
  );
});

test("last_error delimited string splits and trims; empties dropped", () => {
  assert.deepEqual(parseErrorList("hard_blocked, bms_charge_not_allowed"), ["hard blocked", "bms charge not allowed"]);
  assert.deepEqual(parseErrorList("a_b,,c_d"), ["a b", "c d"]);
  assert.deepEqual(parseErrorList("single_error"), ["single error"]);
});

test("last_error empty / non-string / non-array yields an empty list", () => {
  assert.deepEqual(parseErrorList(""), []);
  assert.deepEqual(parseErrorList(null), []);
  assert.deepEqual(parseErrorList(undefined), []);
  assert.deepEqual(parseErrorList(42), []);
  assert.deepEqual(parseErrorList([]), []);
});

test("evidenceText joins cause and source time, de-underscored", () => {
  assert.equal(
    evidenceText({ cause: "bms_charge_not_allowed", source_time_utc: "2026-12-03T10:00:00Z" }),
    "bms charge not allowed @ 2026-12-03T10:00:00Z",
  );
  assert.equal(evidenceText({ reason: "relay_open", at: "t1" }), "relay open @ t1");
});

test("evidenceText handles a plain string, bare cause, and nothing", () => {
  assert.equal(evidenceText("pcs_fault"), "pcs fault");
  assert.equal(evidenceText({ cause: "x" }), "x");
  assert.equal(evidenceText({}), null);
  assert.equal(evidenceText(null), null);
});
