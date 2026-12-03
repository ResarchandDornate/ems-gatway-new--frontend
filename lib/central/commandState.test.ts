/* Run with: npm test  (node's built-in runner; no dependencies).
   v1.5.2 command-result projection: runtime-updated timestamp + latest-state selection. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStepLastUpdatedAt, latestCommandRow } from "./commandState.ts";
import { automationApplied, isCleanedgeGateway } from "./commandState.ts";

test("next-step uses runtime_updated_at_utc when present", () => {
  assert.equal(
    nextStepLastUpdatedAt({ runtime_updated_at_utc: "2026-12-02T10:00:00Z" }, "2026-12-02T10:00:05Z"),
    "2026-12-02T10:00:00Z",
  );
});

test("next-step falls back to sample_time when runtime field absent (CleanEdge path)", () => {
  assert.equal(nextStepLastUpdatedAt({}, "2026-12-02T10:00:05Z"), "2026-12-02T10:00:05Z");
  assert.equal(nextStepLastUpdatedAt(null, null), null);
});

test("latest row picks highest result_sequence -- queued cannot shadow completed", () => {
  const rows = [
    { final_status: "accepted",  payload: { result_sequence: 1 } },
    { final_status: "completed", payload: { result_sequence: 3 } },
    { final_status: "executing", payload: { result_sequence: 2 } },
  ];
  assert.equal(latestCommandRow(rows)?.final_status, "completed");
});

test("array order does not matter", () => {
  const rows = [
    { final_status: "completed", payload: { result_sequence: 3 } },
    { final_status: "accepted",  payload: { result_sequence: 1 } },
  ];
  assert.equal(latestCommandRow(rows)?.final_status, "completed");
});

test("no result_sequence -> first row (pre-v1.5.2 behaviour preserved)", () => {
  const rows = [{ final_status: "accepted" }, { final_status: "completed" }];
  assert.equal(latestCommandRow(rows)?.final_status, "accepted");
});

test("empty / nullish -> undefined", () => {
  assert.equal(latestCommandRow([]), undefined);
  assert.equal(latestCommandRow(undefined), undefined);
});


test("isCleanedgeGateway matches only the known Cleanedge test gateway", () => {
  assert.equal(isCleanedgeGateway("1545be97-67a4-4491-9bc8-48070fe9e607"), true);
  assert.equal(isCleanedgeGateway("some-kalpa-gateway-uuid"), false);
  assert.equal(isCleanedgeGateway(null), false);
});

test("automationApplied: enable/disable follow automation_enabled", () => {
  assert.equal(automationApplied("automation_enable", null, { automation_enabled: true }), true);
  assert.equal(automationApplied("automation_enable", null, { automation_enabled: false }), false);
  assert.equal(automationApplied("automation_disable", null, { automation_enabled: false }), true);
});

test("automationApplied: set_schedule needs a changed, non-null config_revision", () => {
  assert.equal(automationApplied("automation_set_schedule", "r1", { config_revision: "r2" }), true);
  assert.equal(automationApplied("automation_set_schedule", "r1", { config_revision: "r1" }), false);
  assert.equal(automationApplied("automation_set_schedule", null, { config_revision: null }), false);
});

test("automationApplied: rearm confirms when the latch is down", () => {
  assert.equal(automationApplied("automation_rearm", null, { fault_latched: false, safe_stop_requested: false }), true);
  assert.equal(automationApplied("automation_rearm", null, { fault_latched: true }), false);
});

test("automationApplied: null status or unknown type -> false", () => {
  assert.equal(automationApplied("automation_enable", null, null), false);
  assert.equal(automationApplied("not_a_command", null, { automation_enabled: true }), false);
});
