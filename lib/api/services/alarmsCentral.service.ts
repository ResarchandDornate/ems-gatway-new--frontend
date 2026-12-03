/**
 * Active alarms, derived from the central backend's fault flags.
 *
 * ── There is no alarm endpoint ─────────────────────────────────────────────
 *
 * The backend publishes health, fast-BESS and general telemetry, and nothing
 * else. So this is not a log: it is the set of fault bits that are raised
 * right now, presented as alarm rows.
 *
 * What the screen has to live with, stated here so nobody has to rediscover it:
 *
 *   • `alertTime` is when the flag was last OBSERVED raised, not when it was
 *     raised. S1 and S2 give a sample time; nothing carries a raised-at.
 *   • `status` is always "active". A cleared alarm has no representation —
 *     the flag simply reads 0 again and the row disappears. End time,
 *     duration and acknowledgement have nowhere to come from.
 *   • `alarmType` is derived from the signal name. No flag carries a severity.
 *
 * ── Which points count ─────────────────────────────────────────────────────
 *
 * See alarmCatalog.service.ts. `category: "fault_alarm"` is 345 points of
 * which 207 are flags; the rest are thresholds, at-alarm snapshots, reset
 * coils and statuses, and the classification there is point-by-point because
 * a word list got it wrong in both directions.
 *
 * ── Two sources ────────────────────────────────────────────────────────────
 *
 * S2 (the nine substreams) carries the PCS detail, the chiller, fire
 * protection, IO, the meter and the EMS summary bits. S1 (fast-BESS) carries
 * 25 fault bits that S2 does not — the BMS contactor, fuse, insulation and
 * sampling faults, and the PCS AC/DC protection trips — plus the two online
 * bits. Both are read, and the row says which one it came from.
 *
 * ── A zero has to be earned ────────────────────────────────────────────────
 *
 * "No active alarms" is only true of flags that were actually read. The S2
 * reads are 1,000 rows per substream, newest first, and a substream that
 * fails or a flag that did not appear in the window is not evidence of a
 * healthy plant. `coverage` carries what was read, so the screen can say
 * "0 of 214 raised" rather than "0".
 */

import {
  fetchFastBess, fetchGeneral, fetchAlarmEvents, numeric, openOccurrences, episodes, SUBSTREAMS,
  type AlarmEvent, type FastBessSample, type GeneralRecord,
} from "@/lib/central";
import { SITE_OVERLAY_FOR } from "../overlay/stations";
import type { AlarmFilters } from "../types";
import { classifyS2 } from "./alarmCatalog.service";
import { istDate } from "@/lib/api/time";
import { ackOf, ackKeys, pruneAcks } from "@/lib/alarms/ack";
import {
  classifyActiveAlarms, readableAlarm, kindLabel, titleCase, DEVICE_TYPES,
  type CentralAlarm, type CentralAlarmPage, type AlarmContextValue,
  type AlarmCoverage, type ReadableAlarm,
} from "@/lib/alarms/classify";

/* Re-exported so existing importers of this module keep working after the classifier moved to
   @/lib/alarms/classify. */
export { readableAlarm, kindLabel, titleCase, DEVICE_TYPES };
export type { CentralAlarm, CentralAlarmPage, AlarmContextValue, AlarmCoverage, ReadableAlarm };

/* ── Kept for callers that classify a single row ──────────────────────────── */

/** One S2 row: is it a flag, and is it raised? */
export function isRaisedAlarm(r: GeneralRecord): boolean {
  if (classifyS2(r).kind !== "flag") return false;
  const n = numeric(r);
  return n !== null && n !== 0;
}

/* ── Reads ────────────────────────────────────────────────────────────────── */

/** Newest sample per bess_id. Two cabinets, so a handful of rows is plenty. */
export function newestPerBess(rows: FastBessSample[]): FastBessSample[] {
  const seen = new Map<string, FastBessSample>();
  for (const r of rows) if (r.bess_id && !seen.has(r.bess_id)) seen.set(r.bess_id, r);
  return [...seen.values()];
}

export async function fetchAlarms(
  gatewayId: string,
  filters: AlarmFilters = {},
): Promise<CentralAlarmPage> {
  const page = filters.page ?? 1;
  const size = filters.size ?? 20;
  const empty: CentralAlarmPage = {
    records: [], total: 0, size, current: page, pages: 0,
    stats: { failure: 0, alarm: 0, inform: 0, total: 0 },
    coverage: {
      flagsRead: 0, s2FlagsRead: 0, s1FlagsRead: 0,
      unreadSubstreams: [], s1Unread: false, settingsSkipped: 0,
    },
  };
  if (!gatewayId) return empty;

  /* remote_control carries a schedule and one reset coil — no flags. */
  const substreams = SUBSTREAMS.filter((ss) => ss !== "remote_control");
  const unreadSubstreams: string[] = [];

  const [per, s1] = await Promise.all([
    Promise.all(
      substreams.map((ss) =>
        fetchGeneral(gatewayId, { substream: ss, limit: 1000 }).catch(() => {
          unreadSubstreams.push(ss);
          return [] as GeneralRecord[];
        }),
      ),
    ),
    fetchFastBess(gatewayId, { limit: 10 }).then(newestPerBess).catch(() => null),
  ]);
  /* S4, the alarm log: open events give the raise time the flags cannot.
     Read separately so a log failure costs only the times, never the list. */
  const log: AlarmEvent[] = await fetchAlarmEvents(gatewayId, { limit: 1000 }).catch(() => []);
  const siteName =
    SITE_OVERLAY_FOR(gatewayId).powerStationEnglishName ??
    SITE_OVERLAY_FOR(gatewayId).powerStationName ??
    gatewayId;

  const open = openOccurrences(log);
  const { records, stats, total, coverage } = classifyActiveAlarms(
    gatewayId,
    siteName,
    { per, s1, log, open, unreadSubstreams, substreamCount: substreams.length },
    { numeric, episodes, ackOf, pruneAcks: (recs) => pruneAcks(recs.flatMap(ackKeys)) },
    filters,
  );

  const start = (page - 1) * size;
  return {
    records: records.slice(start, start + size).map((a, i) => ({ ...a, serial: start + i + 1 })),
    total,
    size,
    current: page,
    pages: Math.max(1, Math.ceil(total / size)),
    stats,
    coverage,
  };
}

/* ── Export ───────────────────────────────────────────────────────────────── */

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * The alarms raised right now, as CSV.
 *
 * Of the active set, because that is all there is — the retired gateway's
 * `/api/logs/export.csv` was a log export and nothing replaces it. The file
 * says "last seen", not "raised at", for the same reason the table does.
 */
export async function exportActiveAlarms(gatewayId: string, filters: AlarmFilters = {}): Promise<void> {
  const all = await fetchAlarms(gatewayId, { ...filters, page: 1, size: 100_000 });
  const head = ["priority", "device", "device_type", "alarm", "code", "source", "severity_derived", "status", "log_severity", "value", "last_seen_utc", "raised_utc", "cleared_utc", "duration_min"];
  const lines = [head.join(",")].concat(
    all.records.map((a) =>
      [`P${a.priority}`, a.device, a.deviceType, a.alertContent, a.rawCode ?? a.alarmCode, a.source, a.alarmType, a.status, a.logSeverity, a.rawValue, a.alertTime, a.raisedAt, a.clearedAt,
        /* Raise → clear, both backend times. Blank while still active: measuring
           to the export moment would put the clock into the data. */
        a.raisedAt && a.clearedAt ? Math.round((Date.parse(a.clearedAt) - Date.parse(a.raisedAt)) / 60_000) : ""]
        .map((v) => csvCell(String(v ?? "")))
        .join(","),
    ),
  );

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filters.alarmStatus === "resolved" ? "resolved" : "active"}-alarms-${istDate()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
