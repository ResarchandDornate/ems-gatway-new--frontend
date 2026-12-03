/* Client side of the alarm summary — one small GET in place of the browser's S1+S2+S4 fan-out.
   The server does the classification; this just carries the bearer and parses the compact result. */
import { getSession } from "@/lib/central";
import type { AlarmSummary } from "@/lib/alarms/summary";

const EMPTY: AlarmSummary = {
  total: 0, stats: { failure: 0, alarm: 0, inform: 0, total: 0 },
  raised: [], complete: true, unreadSubstreams: [], asOf: "",
};

export async function fetchAlarmSummary(
  gatewayId: string,
  opts: { sourceIds?: string[] } = {},
): Promise<AlarmSummary> {
  if (!gatewayId) return { ...EMPTY, asOf: new Date().toISOString() };
  const s = getSession();
  if (!s) throw new Error("Not signed in");
  const qs = new URLSearchParams({ gatewayId });
  if (opts.sourceIds?.length) qs.set("sourceIds", opts.sourceIds.join(","));
  const r = await fetch(`/api/alarm-summary?${qs}`, {
    headers: { authorization: `Bearer ${s.token}` }, cache: "no-store",
  });
  if (!r.ok) throw new Error(`alarm-summary responded ${r.status}`);
  return r.json() as Promise<AlarmSummary>;
}
