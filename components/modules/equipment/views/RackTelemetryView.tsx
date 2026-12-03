"use client";

/**
 * Battery Racks (v1.5.2) — per-rack BMS telemetry from S2 bms_extended, where runtime_asset_id is
 * bms_rack_N (N=1..6). Read-only: one fetch of the bms_extended substream the app already reads, no
 * command path and no write. A field the gateway has not published is hidden (null is unknown, never
 * 0) — so on a gateway that does not stream these keys the tab shows an empty state rather than zeros.
 */
import { useGeneralSubstream } from "@/hooks/useGeneral";
import { LoadingState } from "@/components/shared/LoadingState";
import { EmptyState } from "@/components/shared/EmptyState";
import { ErrorState } from "@/components/shared/ErrorState";
import { Card, Row, num } from "./equipmentUi";
import type { GeneralRecord } from "@/lib/central";

const RACKS = [1, 2, 3, 4, 5, 6] as const;

/* [signal, label, unit?, decimals?, text?]. text fields (enums/states) show verbatim. */
type Field = [key: string, label: string, unit?: string, dp?: number, text?: boolean];
const FIELDS: Field[] = [
  ["rack_state", "State", undefined, undefined, true],
  ["rack_voltage", "Voltage", "V", 1],
  ["rack_current", "Current", "A", 1],
  ["rack_soc", "SOC", "%", 1],
  ["rack_soh", "SOH", "%", 1],
  ["rack_max_charge_power", "Max Charge Power", "kW", 1],
  ["rack_max_discharge_power", "Max Discharge Power", "kW", 1],
  ["rack_max_charge_current", "Max Charge Current", "A", 1],
  ["rack_max_discharge_current", "Max Discharge Current", "A", 1],
  ["positive_contactor_feedback", "Contactor (+)", undefined, undefined, true],
  ["negative_contactor_feedback", "Contactor (-)", undefined, undefined, true],
  ["positive_insulation_resistance", "Insulation (+)", "MOhm", 1],
  ["negative_insulation_resistance", "Insulation (-)", "MOhm", 1],
];

const rackOf = (assetId: string | null): number | null => {
  const m = /bms_rack_([1-6])\b/.exec(assetId ?? "");
  return m ? Number(m[1]) : null;
};

export function RackTelemetryView({ gatewayId }: { gatewayId: string }) {
  const { data, isLoading, isError, error, refetch } = useGeneralSubstream(gatewayId, "bms_extended");

  if (isLoading) return <LoadingState rows={4} />;
  if (isError) return <ErrorState message={error instanceof Error ? error.message : "Rack read failed"} onRetry={() => refetch()} />;

  /* asset_id=bms_rack_N × signal -> the row (rows arrive newest first, so keep the first seen). */
  const byRack = new Map<number, Map<string, GeneralRecord>>();
  for (const r of data ?? []) {
    const n = rackOf(r.asset_id);
    if (n == null) continue;
    const m = byRack.get(n) ?? new Map<string, GeneralRecord>();
    const sig = r.signal ?? "";
    if (sig && !m.has(sig)) m.set(sig, r);
    byRack.set(n, m);
  }
  const present = RACKS.filter((n) => byRack.has(n));
  if (present.length === 0) {
    return (
      <EmptyState
        title="No Rack Telemetry Yet"
        description="This gateway has not published per-rack bms_extended signals (bms_rack_1..6)."
      />
    );
  }

  const lookup = (n: number, key: string): string | null => {
    const m = byRack.get(n);
    if (!m) return null;
    const rec = m.get(key) ?? [...m.entries()].find(([s]) => s.endsWith(key))?.[1];
    return rec?.value ?? null;
  };

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))" }}>
      {present.map((n) => (
        <Card key={n} title={`Rack ${n}`}>
          {FIELDS.map(([key, label, unit, dp, text]) => {
            const raw = lookup(n, key);
            let value: string;
            if (text) {
              value = raw ? raw.replace(/_/g, " ") : "";
            } else {
              const x = raw == null ? null : Number(raw);
              value = num(x != null && Number.isFinite(x) ? x : null, dp ?? 2);
            }
            return <Row key={key} label={label} value={value} unit={unit} />;
          })}
        </Card>
      ))}
    </div>
  );
}
