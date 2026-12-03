/* The lightweight alarm summary: the active-alarm count, the severity stats, and every raised
   alarm's identifiers (so the browser can run acknowledgement + sound locally) — without shipping
   the full alarm records to every page. The classification itself is classifyActiveAlarms; this
   file is only the compaction and the per-scope cache key. Pure, so node:test can cover it. */
import crypto from "node:crypto";
import type { AlarmStatistics } from "../api/types";

/** The identifiers TopBar's ackKey / alarm-sound need for one raised alarm. Nothing else. */
export interface RaisedAlarmRef {
  id: string;
  raisedAt?: string;
  device?: string;
  signal?: string;
}

export interface AlarmSummary {
  /** Active alarms raised now (acknowledged ones included — still raised, still counted). */
  total: number;
  stats: AlarmStatistics;
  /** EVERY raised alarm, never truncated — the sound and the aura key off the whole set. */
  raised: RaisedAlarmRef[];
  /** False when any source failed to read: the count is best-effort, not authoritative, and a
      missing source must never be read as "those alarms cleared". */
  complete: boolean;
  /** Substreams whose read failed on this pass (their flags are unknown, not clear). */
  unreadSubstreams: string[];
  asOf: string;
}

/**
 * Compact a classifyActiveAlarms result to the summary. Takes only the fields it reads, so the
 * route passes the real result and a test passes plain objects. `logOk` is false when the S4
 * alarm-log read failed, which (with any unread substream or an S1 failure) makes the summary
 * incomplete.
 */
export function toSummary(
  result: {
    records: ReadonlyArray<RaisedAlarmRef>;
    stats: AlarmStatistics;
    total: number;
    coverage: { unreadSubstreams: string[]; s1Unread: boolean };
  },
  asOf: string,
  logOk: boolean,
): AlarmSummary {
  const complete = result.coverage.unreadSubstreams.length === 0 && !result.coverage.s1Unread && logOk;
  return {
    total: result.total,
    stats: result.stats,
    raised: result.records.map((a) => ({ id: a.id, raisedAt: a.raisedAt, device: a.device, signal: a.signal })),
    complete,
    unreadSubstreams: result.coverage.unreadSubstreams,
    asOf,
  };
}

/**
 * The server-side cache key. A cached summary is reused only within the exact same authorization
 * token, gateway and unit scope, so one organization / site / user's alarms can never be served to
 * another. The bearer is hashed, never stored. sourceIds are order-independent.
 */
export function summaryCacheKey(authorization: string, gatewayId: string, site: string, sourceIds?: string[]): string {
  const auth = crypto.createHash("sha256").update(authorization).digest("hex").slice(0, 16);
  const scope = (sourceIds ?? []).slice().sort().join(",");
  return `${auth}|${site}|${gatewayId}|${scope}`;
}

/**
 * The raised set the bell and aura should act on. On a complete read it is the read itself. On a
 * PARTIAL read a source failed, so some alarms are unknown this pass -- returning the shrunken set
 * would silence a still-raised alarm as if it had cleared, so the last complete set is kept until
 * a full read returns. No summary at all (loading, or every source down) acts on nothing, exactly
 * as the old full-fetch did when it threw.
 */
export function raisedForAlarm(
  summary: AlarmSummary | undefined,
  lastComplete: readonly RaisedAlarmRef[],
): RaisedAlarmRef[] {
  if (!summary) return [];
  return summary.complete ? summary.raised : [...lastComplete];
}
