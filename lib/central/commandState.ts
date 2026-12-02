/* v1.5.2 command-result projection helpers, kept pure so the node:test suite can cover them.
   Each one degrades to the pre-v1.5.2 behaviour when its field is absent, so a gateway that
   does not emit the field (e.g. CleanEdge) is unaffected. */

type Row = Record<string, unknown>;

/* The timestamp pair_next_step's stale-guard compares against: the runtime's own
   runtime_updated_at_utc from the S10 payload, not the 5 s sample_time_utc that moves on every
   heartbeat. Falls back to the sample time when the runtime field is absent (older gateways). */
export function nextStepLastUpdatedAt(
  payload: Row | null | undefined,
  sampleTimeUtc: string | null | undefined,
): string | null {
  const p = payload && typeof payload === "object" ? payload : {};
  const rt = (p as Row).runtime_updated_at_utc;
  if (typeof rt === "string" && rt) return rt;
  return sampleTimeUtc ?? null;
}

/* result_sequence off a command-result row's verbatim payload (contract field), or null. */
function resultSequence(row: Row | null | undefined): number | null {
  const p = row && typeof row === "object" ? (row as Row).payload : null;
  const v = p && typeof p === "object" ? (p as Row).result_sequence : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/* The latest-state row for one command out of its transition rows. Picks the highest
   result_sequence so an older queued/accepted transition can never shadow a newer one. When no
   row carries result_sequence (pre-v1.5.2 gateways), returns the first row -- the previous
   limit=1 behaviour. */
export function latestCommandRow<T extends Row>(rows: readonly T[] | null | undefined): T | undefined {
  if (!rows || rows.length === 0) return undefined;
  let best: T | undefined;
  let bestSeq = -Infinity;
  for (const r of rows) {
    const seq = resultSequence(r);
    if (seq !== null && seq > bestSeq) { bestSeq = seq; best = r; }
  }
  return best ?? rows[0];
}
