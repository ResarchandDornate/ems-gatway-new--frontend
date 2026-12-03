/**
 * Lightweight alarm summary.
 *
 * Every page's bell and the per-station alarm count used to run the full S1+S2+S4 fan-out in the
 * browser (one request per substream, plus fast-bess and the alarm log) just to show a number and
 * sound a bell. This route does that fan-out once on the server — through the same /api/central/*
 * proxy, so the backend enforces exactly the same access control (bearer + site scope) as every
 * other telemetry read — classifies with the shared classifyActiveAlarms, and returns only the
 * count, the stats and the raised alarms' identifiers. The browser makes one small request.
 *
 * Pages that render alarm records still call fetchAlarms; this is only for counts, the bell and the
 * aura. A cached summary is reused only within the same token + gateway + unit scope (summaryCacheKey),
 * so it can never cross an authorization boundary.
 */
import { NextRequest, NextResponse } from "next/server";
import { classifyActiveAlarms } from "@/lib/alarms/classify";
import { toSummary, summaryCacheKey, type AlarmSummary } from "@/lib/alarms/summary";
import { newestPerBess } from "@/lib/api/services/alarmsCentral.service";
import { SITE_OVERLAY_FOR } from "@/lib/api/overlay/stations";
import { SITE_ID } from "@/lib/server/central/gatewayCompat";
import {
  numeric, openOccurrences, episodes, SUBSTREAMS,
  type AlarmEvent, type FastBessSample, type GeneralRecord,
} from "@/lib/central";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/* Short per-scope cache: collapses the many consumers on one page (and quick re-navigations) onto
   one server fan-out, without ever sharing across tokens/gateways/units. Mirrors s2General's own
   20 s window; kept a touch under the 30 s badge poll. */
const TTL_MS = 10_000;
/* Reach the co-located /api/central proxy on the server's own loopback, never the public origin
   (that would route the request back out through the CDN into this same container and hang). */
const INTERNAL_BASE = `http://127.0.0.1:${process.env.PORT ?? "3000"}`;
const READ_TIMEOUT_MS = 8_000;
const cache = new Map<string, { at: number; p: Promise<AlarmSummary> }>();

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!auth) return NextResponse.json({ detail: "Not signed in" }, { status: 401 });

  const gatewayId = req.nextUrl.searchParams.get("gatewayId") ?? "";
  if (!gatewayId) return NextResponse.json({ detail: "gatewayId is required" }, { status: 400 });
  const sourceIds = (req.nextUrl.searchParams.get("sourceIds") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);

  const key = summaryCacheKey(auth, gatewayId, SITE_ID(), sourceIds);
  const hit = cache.get(key);
  const p = hit && Date.now() - hit.at < TTL_MS
    ? hit.p
    : build(INTERNAL_BASE, auth, gatewayId, sourceIds);
  if (p !== hit?.p) {
    const now = Date.now();
    if (cache.size > 200) for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
    cache.set(key, { at: now, p });
  }

  try {
    return NextResponse.json(await p, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    cache.delete(key);
    return NextResponse.json(
      { detail: e instanceof Error ? e.message : "alarm summary failed" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}

async function build(origin: string, auth: string, gatewayId: string, sourceIds: string[]): Promise<AlarmSummary> {
  /* Through the same proxy the browser uses, so site scoping, the S2 snapshot path and the
     backend's authorization are identical to every other read. */
  const read = async <T>(path: string): Promise<T> => {
    const r = await fetch(`${origin}/api/central/${path}`, {
      headers: { authorization: auth, accept: "application/json" }, cache: "no-store",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`central responded ${r.status}`);
    return r.json() as Promise<T>;
  };
  const gw = encodeURIComponent(gatewayId);

  const substreams = SUBSTREAMS.filter((ss) => ss !== "remote_control");
  const unreadSubstreams: string[] = [];
  const [per, s1] = await Promise.all([
    Promise.all(substreams.map((ss) =>
      read<GeneralRecord[]>(`gateways/${gw}/general?substream=${encodeURIComponent(ss)}&limit=1000`)
        .catch(() => { unreadSubstreams.push(ss); return [] as GeneralRecord[]; }))),
    read<FastBessSample[]>(`gateways/${gw}/fast-bess?limit=10`).then(newestPerBess).catch(() => null),
  ]);
  let logOk = true;
  const log = await read<AlarmEvent[]>(`gateways/${gw}/alarms?limit=1000`).catch(() => { logOk = false; return [] as AlarmEvent[]; });
  const open = openOccurrences(log);

  const siteName =
    SITE_OVERLAY_FOR(gatewayId).powerStationEnglishName ??
    SITE_OVERLAY_FOR(gatewayId).powerStationName ??
    gatewayId;

  const result = classifyActiveAlarms(
    gatewayId,
    siteName,
    { per, s1, log, open, unreadSubstreams, substreamCount: substreams.length },
    { numeric, episodes },
    sourceIds.length ? { sourceIds } : {},
  );
  return toSummary(result, new Date().toISOString(), logOk);
}
