"use client";

import { useAppConfig } from "@/hooks/useAppConfig";
import { useSelectedCabinets } from "@/hooks/useDashboardCentral";
import { fetchAlarmSummary } from "@/lib/api/services/alarmSummary.service";
import { useQuery } from "@tanstack/react-query";

/**
 * The lightweight alarm summary (count + stats + raised ids), from /api/alarm-summary.
 *
 * `followPicker` mirrors useAlarms' unit-picker scoping for a per-station count; the bell leaves it
 * off and counts the whole site. `background` keeps polling in a hidden tab — only the bell needs
 * that, so the alarm can sound when nobody is looking. Acknowledgement does not change the count
 * (an acknowledged alarm is still raised), so this does not re-fetch on ack changes.
 */
export function useAlarmSummary(
  { followPicker = false, intervalMs = 60_000, background = false }:
  { followPicker?: boolean; intervalMs?: number; background?: boolean } = {},
) {
  const { gatewayId } = useAppConfig();
  const { isTotal, selected } = useSelectedCabinets();
  const sourceIds = followPicker && !isTotal ? selected.map((c) => c.sourceId) : undefined;
  const scopeKey = sourceIds ? sourceIds.slice().sort().join(",") : "all";

  const { data } = useQuery({
    queryKey: ["central", "alarmSummary", gatewayId, scopeKey],
    queryFn: () => fetchAlarmSummary(gatewayId, { sourceIds }),
    enabled: gatewayId.length > 0,
    refetchInterval: intervalMs,
    refetchIntervalInBackground: background,
    staleTime: Math.max(0, intervalMs - 5_000),
    retry: false,
  });
  return data;
}
