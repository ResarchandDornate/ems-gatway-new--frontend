/* Run with: npm test  (node's built-in runner; no dependencies).
   v1.5.2 command-result projection: runtime-updated timestamp + latest-state selection. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStepLastUpdatedAt, latestCommandRow } from "./commandState.ts";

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
