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

/* The Cleanedge test gateway (profile cleanedge_kinetics) stays on the pre-v1.5.2 readback
   behaviour; the state-based confirmation below is for v1.5.2 gateways only. */
export const CLEANEDGE_GATEWAY_IDS = new Set<string>(["1545be97-67a4-4491-9bc8-48070fe9e607"]);

export function isCleanedgeGateway(id: string | null | undefined): boolean {
  return !!id && CLEANEDGE_GATEWAY_IDS.has(id);
}

type AutomationStatusLike = {
  automation_enabled?: boolean | null;
  config_revision?: string | number | null;
  fault_latched?: boolean | null;
  safe_stop_requested?: boolean | null;
} | null | undefined;

/* Whether an automation command has visibly taken effect in the gateway's automation_status
   record -- used only when S9 carries no command result, to confirm against what the gateway does
   publish: config_revision for a schedule save, automation_enabled for enable/disable, and the
   fault/safe-stop latch for rearm. */
export function automationApplied(
  commandType: string,
  preRevision: string | number | null,
  st: AutomationStatusLike,
): boolean {
  if (!st) return false;
  switch (commandType) {
    case "automation_enable":       return st.automation_enabled === true;
    case "automation_disable":      return st.automation_enabled === false;
    case "automation_set_schedule": return st.config_revision != null && st.config_revision !== preRevision;
    case "automation_rearm":        return st.fault_latched !== true && st.safe_stop_requested !== true;
    default:                        return false;
  }
}
