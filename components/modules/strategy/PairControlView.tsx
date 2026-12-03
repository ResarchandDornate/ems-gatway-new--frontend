"use client";

/**
 * Pair Control (S10) — operator control for the four BMS·PCS pairs:
 * precheck, automatic start, set power, zero power, safe stop, abort, and a
 * plant-wide safe-stop-all. Lays out like the SOC Controller.
 *
 * Writes are cloud commands (D1): command_type + arguments only. The gateway
 * injects its own confirmation phrase, so this screen never sends one.
 * power_kw is a magnitude; `direction` supplies the sign.
 *
 * Both calls carry the signed-in session's bearer: the /api/central proxy
 * forwards the caller's token, it does not attach one. site_id is added by the
 * proxy (it is a required query parameter on /charge-discharge/latest).
 *
 * Step progress (Phase 6.3.10): each pair record carries steps[], run_id and
 * safe_stop_all in its payload. We render the run's steps with a status icon
 * and elapsed time, counting up from started_at_utc for the running step (the
 * gateway only refreshes elapsed_ms on its 5 s heartbeat).
 */

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getSession } from "@/lib/central";
import { nextStepLastUpdatedAt } from "@/lib/central/commandState";
import { parseErrorList, evidenceText } from "@/lib/central/automationSignals";
import { usePasswordGate } from "./controlAuth";
import { Lock, Unlock, Check, X, Loader2, Circle, Minus } from "lucide-react";

// ── wire-up points ──────────────────────────────────────────────────────────
const STATUS_URL  = (gatewayId: string) =>
  `/api/central/charge-discharge/latest?gateway_id=${encodeURIComponent(gatewayId)}&limit=20`;
const AUTO_URL    = (gatewayId: string) =>
  `/api/central/automation-status/latest?gateway_id=${encodeURIComponent(gatewayId)}&limit=1`;
const COMMAND_URL = "/api/central/commands";

const PAIRS = ["pair_1", "pair_2", "pair_3", "pair_4"] as const;
type Pair = (typeof PAIRS)[number];
type Dir  = "charge" | "discharge";

type Step = {
  key?: string; label?: string; status?: string; message?: string;
  started_at_utc?: string | null; completed_at_utc?: string | null; elapsed_ms?: number | null;
};
type SafeStopAll = {
  run_id?: string; status?: string; pair_status?: string; current_step?: string;
  started_at_utc?: string | null; completed_at_utc?: string | null; steps?: Step[];
};

type PairStatus = {
  pair_id: string | null;
  stage: string | null;
  run_status: string | null;
  direction: string | null;
  actual_power_kw: number | null;
  commanded_power_kw: number | null;
  rack_soc_percent: number | null;
  available: boolean | null;
  pcs_running: boolean | null;
  hard_blocked: boolean | null;
  sample_time_utc?: string | null;
  payload?: Record<string, unknown> | null;
};

/* v1.5.2 control-panel projection: records[].control_summary. Gateway-evaluated limits/readiness
   from the compact snapshot; rack-labelled values describe the SHARED bank, not one rack. Every
   field is nullable (null = unavailable, never 0). */
type ControlSummary = {
  pcs_power_setpoint_kw?: number | null; pcs_actual_power_kw?: number | null;
  rack_voltage_v?: number | null; rack_soc_percent?: number | null;
  pcs_battery_voltage_v?: number | null; pcs_dc_bus_voltage_v?: number | null;
  rack_charge_current_limit_a?: number | null; rack_discharge_current_limit_a?: number | null;
  bms_charge_power_limit_kw?: number | null; bms_discharge_power_limit_kw?: number | null;
  system_charge_power_limit_kw?: number | null; system_discharge_power_limit_kw?: number | null;
  pcs_operating_state?: string | null; pcs_ready_state?: string | null;
  pcs_dc_relay_feedback_closed?: boolean | null; pcs_ac_relay_feedback_closed?: boolean | null;
  pcs_fault_shutdown?: boolean | null; pcs_epo?: boolean | null;
  charge_allowed?: boolean | null; discharge_allowed?: boolean | null;
  precharge_state?: string | null; precharge_state_applicable?: boolean | null; precharge_semantics?: string | null;
  rack_and_pcs_input_match?: boolean | null; pcs_input_and_dc_bus_match?: boolean | null;
  pcs_dc_bus_valid?: boolean | null; rack_voltage_valid?: boolean | null;
  battery_asset_id?: string | null; rack_id?: string | null;
  blockers?: unknown[] | null;
};

const num = (v: number | null | undefined, unit: string, dp = 1) =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(dp)} ${unit}` : "—";
const onOff = (v: boolean | null | undefined) => (v == null ? "—" : v ? "Yes" : "No");
const words = (s: unknown) => (s == null || s === "" ? "—" : String(s).replace(/_/g, " "));
const secs = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v)} s` : "—");
const objOf = (v: unknown) => (v && typeof v === "object" ? v as Record<string, unknown> : null);
const authHeaders = (): Record<string, string> => {
  const s = getSession();
  return s ? { authorization: `Bearer ${s.token}` } : {};
};

// payload helpers — the step fields live in the record's verbatim payload.
const pl = (s?: PairStatus) => (s?.payload && typeof s.payload === "object" ? s.payload : {}) as Record<string, unknown>;
const stepsOf = (s?: PairStatus) => (Array.isArray(pl(s).steps) ? pl(s).steps as Step[] : []);
const ssaOf = (s?: PairStatus): SafeStopAll | null => {
  const v = pl(s).safe_stop_all;
  return v && typeof v === "object" ? v as SafeStopAll : null;
};

const fmtElapsed = (ms: number | null | undefined): string => {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
};
/** Running step counts up from started_at_utc; a finished step uses elapsed_ms or its span. */
function stepElapsed(st: Step, now: number): number | null {
  const start = st.started_at_utc ? Date.parse(st.started_at_utc) : NaN;
  if ((st.status ?? "").toLowerCase() === "running" && Number.isFinite(start)) return now - start;
  if (typeof st.elapsed_ms === "number") return st.elapsed_ms;
  if (Number.isFinite(start) && st.completed_at_utc) return Date.parse(st.completed_at_utc) - start;
  return null;
}
/** A 1s tick while something is running, so the live elapsed updates between heartbeats. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** The seven allow-listed cloud commands, with what each needs. */
const COMMANDS = {
  pair_precheck:        { label: "Precheck",        needsDir: true,  needsPower: true,  danger: false },
  pair_automatic_start: { label: "Automatic Start", needsDir: true,  needsPower: true,  danger: true  },
  pair_set_power:       { label: "Set Power",       needsDir: true,  needsPower: true,  danger: true  },
  pair_next_step:       { label: "Next Step",       needsDir: true,  needsPower: true,  danger: true  },
  pair_zero_power:      { label: "Zero Power",      needsDir: false, needsPower: false, danger: false },
  pair_safe_stop:       { label: "Safe Stop",       needsDir: false, needsPower: false, danger: true  },
  pair_abort:           { label: "Abort",           needsDir: false, needsPower: false, danger: true  },
  safe_stop_all:        { label: "Safe Stop All",   needsDir: false, needsPower: false, danger: true  },
} as const;
type CommandType = keyof typeof COMMANDS;

function usePairStatus(gatewayId: string) {
  return useQuery({
    queryKey: ["central", "charge-discharge", gatewayId],
    queryFn: async () => {
      const r = await fetch(STATUS_URL(gatewayId), { headers: authHeaders(), cache: "no-store" });
      if (!r.ok) throw new Error(`Pair status unavailable (${r.status})`);
      const j = await r.json();
      return (j.results ?? []) as PairStatus[];
    },
    enabled: !!gatewayId,
    staleTime: 5_000,
    refetchInterval: 5_000,
  });
}

/** The gateway's latest automation-status record — for the supervisor on/off flag and the per-pair
   channel_status recovery/failure projections (v1.5.2). Null until the first read. */
function useAutomationLatest(gatewayId: string): Record<string, unknown> | null {
  const { data } = useQuery({
    queryKey: ["central", "automation-status", gatewayId],
    queryFn: async () => {
      const r = await fetch(AUTO_URL(gatewayId), { headers: authHeaders(), cache: "no-store" });
      if (!r.ok) throw new Error(`Automation status unavailable (${r.status})`);
      return (((await r.json()).results ?? [])[0] ?? null) as Record<string, unknown> | null;
    },
    enabled: !!gatewayId, staleTime: 8_000, refetchInterval: 10_000,
  });
  return data ?? null;
}

// ── small UI atoms, matching the house design ───────────────────────────────
function Reading({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 py-[5px] border-b border-line text-[11.5px]">
      <span className="text-muted">{label}</span>
      <span className="font-mono text-ink">{value}</span>
    </div>
  );
}

function Card({ eyebrow, note, children }: { eyebrow: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="surface-card" style={{ padding: "var(--pad)" }}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="card-eyebrow">{eyebrow}</p>
        {note && <span className="text-[11px] text-muted">{note}</span>}
      </div>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function StepIcon({ status }: { status: string }) {
  switch (status.toLowerCase()) {
    case "success": return <Check size={13} className="text-good shrink-0" />;
    case "failed":  return <X size={13} className="shrink-0" style={{ color: "var(--red)" }} />;
    case "running": return <Loader2 size={13} className="animate-spin text-accent shrink-0" />;
    case "skipped": return <Minus size={13} className="text-muted shrink-0" />;
    default:        return <Circle size={13} className="text-ink3 shrink-0" />;  // pending
  }
}

const isTerminal = (s?: string | null) => { const v = (s ?? "").toLowerCase(); return v === "success" || v === "failed"; };

function Steps({ steps, now, settled = false }: { steps: Step[]; now: number; settled?: boolean }) {
  if (!steps.length) return <p className="text-[11.5px] text-muted py-2">No run steps.</p>;
  return (
    <div>
      {steps.map((s, i) => {
        const raw = (s.status ?? "pending").toLowerCase();
        // the gateway can leave a step "running" after the pair settled — show it as done then
        const status = settled && raw === "running" ? "success" : raw;
        const el = stepElapsed({ ...s, status }, now);
        return (
          <div key={s.key ?? i} className="flex items-center gap-2 py-[5px] border-b border-line last:border-none text-[11.5px]">
            <StepIcon status={status} />
            <span className="text-ink2 capitalize shrink-0">{words(s.label ?? s.key)}</span>
            {s.message && <span className="text-muted truncate" title={s.message}>{s.message}</span>}
            <span className="font-mono text-ink3 ml-auto shrink-0">{el != null ? fmtElapsed(el) : ""}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── view ─────────────────────────────────────────────────────────────────────
export function PairControlView({ gatewayId }: { gatewayId: string }) {
  const { data: rows, error: statusErr } = usePairStatus(gatewayId);
  const autoRec = useAutomationLatest(gatewayId);
  const autoEnabled = autoRec?.automation_enabled;
  const autoOn: boolean | null = autoEnabled == null ? null : autoEnabled === true;
  const { requireAuth, relock, unlocked, gate } = usePasswordGate();
  /* Newest per pair: rows arrive newest first. */
  const byPair = new Map<string, PairStatus>();
  for (const r of rows ?? []) if (r.pair_id && !byPair.has(r.pair_id)) byPair.set(r.pair_id, r);

  const [pair, setPair]           = useState<Pair>("pair_1");
  const [direction, setDirection] = useState<Dir>("charge");
  const [powerKw, setPowerKw]     = useState("50");
  const [rampStep, setRampStep]   = useState("10");
  const [rampInt, setRampInt]     = useState("5");
  const [openBms, setOpenBms]     = useState(false);

  const [pending, setPending]     = useState<CommandType | null>(null);  // awaiting confirm
  const [busy, setBusy]           = useState(false);
  const [note, setNote]           = useState<string | null>(null);
  const [err, setErr]             = useState<string | null>(null);

  const sel = byPair.get(pair);
  /* v1.5.2 per-pair recovery/failure from automation channel_status, for the selected pair. */
  const autoPayload = objOf(autoRec?.payload) ?? {};
  const chanAll = objOf(autoPayload.channel_status);
  const chanSel = chanAll ? objOf(chanAll[pair]) : null;
  const sign = direction === "charge" ? "−" : "+";
  const powerMag = Math.abs(Number(powerKw));
  const powerOk = Number.isFinite(powerMag) && powerMag > 0;

  // Step progress (Phase 6.3.10). selSteps is keyed off run_id so a new run replaces the list.
  const selSteps = stepsOf(sel);
  const runId = pl(sel).run_id as string | undefined;
  const runMode = pl(sel).run_mode as string | undefined;
  /* last_error can arrive as an array of tokens (rendered as one run-on string before) or a single
     delimited string — parseErrorList gives one readable cause per item either way. */
  const lastErrorList = parseErrorList(pl(sel).last_error);
  /* v1.5.2 control-summary for the selected pair, and its structured blocker list (the readable
     form of last_error). Absent on gateways that do not emit it -- the panel then does not render. */
  const csRaw = pl(sel).control_summary;
  const cs = (csRaw && typeof csRaw === "object" ? csRaw : null) as ControlSummary | null;
  const blockers = Array.isArray(cs?.blockers)
    ? (cs!.blockers as unknown[]).map((b) => (typeof b === "string" ? b.replace(/_/g, " ") : String(b)))
    : [];
  const ssaByPair = PAIRS.map((p) => [p, ssaOf(byPair.get(p))] as const).filter((e): e is readonly [Pair, SafeStopAll] => !!e[1]);
  const ssaSettled = (v: SafeStopAll) => isTerminal(v.status) || isTerminal(v.pair_status);
  const ssaActive = ssaByPair.some(([, v]) => !ssaSettled(v));
  const ssaCompletedAt = ssaByPair.map(([, v]) => v.completed_at_utc).filter(Boolean).sort().pop() as string | undefined;
  const anyRunning =
    selSteps.some((s) => (s.status ?? "").toLowerCase() === "running") ||
    (ssaActive && ssaByPair.some(([, v]) => !ssaSettled(v) && (v.steps ?? []).some((s) => (s.status ?? "").toLowerCase() === "running")));
  const now = useNow(anyRunning);

  /* Start / set-power / precheck need a real magnitude; refused here rather
     than sent as 0 kW. */
  function request(type: CommandType) {
    setErr(null); setNote(null);
    if (COMMANDS[type].needsPower && !powerOk) { setErr("Enter a power above 0 kW."); return; }
    if (COMMANDS[type].danger) setPending(type); else requireAuth(() => submit(type));
  }

  async function submit(type: CommandType) {
    setBusy(true); setErr(null); setNote(null); setPending(null);
    const c = COMMANDS[type];
    const args: Record<string, unknown> = {};
    if (type !== "safe_stop_all") args.pair_id = pair;
    if (c.needsDir) args.direction = direction;
    if (c.needsPower) args.power_kw = powerMag;  // magnitude only
    if (type === "pair_automatic_start") {
      args.ramp_step_kw = Number(rampStep) || undefined;
      args.ramp_interval_seconds = Number(rampInt) || undefined;
    }
    if (type === "pair_next_step") {
      // carry the run we think is active so the gateway only advances a matching one
      const p = pl(sel);
      args.expected_runtime = { run_id: p.run_id ?? null, stage: sel?.stage ?? null,
                                last_updated_at: nextStepLastUpdatedAt(p, sel?.sample_time_utc ?? null) };
    }
    if (type === "pair_safe_stop" || type === "pair_abort" || type === "safe_stop_all") {
      args.open_bms = openBms;
    }
    try {
      const r = await fetch(COMMAND_URL, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          gateway_id: gatewayId,
          command_type: type,
          arguments: args,
          requires_readback: true,
        }),
      });
      if (r.status === 404 || r.status === 405) throw new Error("Command submit is not available on the backend yet.");
      if (r.status === 401) throw new Error("Session expired — sign in again.");
      if (r.status === 403) throw new Error("This account is not allowed to send commands.");
      if (!r.ok) throw new Error(`Command rejected (${r.status})`);
      setNote(`${c.label} accepted${type === "safe_stop_all" ? "" : ` for ${pair}`}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Command failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Selected-pair live status */}
      <div className="surface-card flex flex-wrap items-center gap-x-6 gap-y-3" style={{ padding: "12px var(--pad)" }}>
        <div>
          <div className="ps-stat-k">Pair</div>
          <div className="text-[17px] font-semibold text-ink">{pair.replace("_", " ").toUpperCase()}</div>
        </div>
        <div className="min-w-0">
          <div className="ps-stat-k">Stage</div>
          <div className="text-[12.5px] text-ink2 capitalize">{words(sel?.stage)}</div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`pill ${sel?.pcs_running ? "cyan" : "gray"}`}>
            {sel?.run_status ? words(sel.run_status) : "—"}
          </span>
          <span className={`pill ${sel?.hard_blocked == null ? "gray" : sel.hard_blocked ? "red" : "green"}`}>
            <span className="dot" />{sel?.hard_blocked == null ? "—" : sel.hard_blocked ? "Blocked" : "Clear"}
          </span>
        </div>
        {statusErr && <span className="text-[11.5px]" style={{ color: "var(--red)" }}>{(statusErr as Error).message}</span>}
        <div className="ml-auto flex items-center gap-2">
          {/* Who holds the pairs — read from the gateway, not the web form. While its supervisor
              is running it owns the pairs; disable it from the Automation tab to take them back. */}
          <span className={`pill ${autoOn == null ? "gray" : autoOn ? "red" : "green"}`} title="Gateway automation supervisor">
            <span className="dot" />{autoOn == null ? "Automation —" : autoOn ? "Automation On" : "Automation Off"}
          </span>
          {/* The password re-auth that protects a manual write — separate from automation state. */}
          {unlocked ? (
            <button onClick={relock} className="pill green" title="Write access unlocked — click to lock">
              <Unlock size={11} /> Write Unlocked
            </button>
          ) : (
            <span className="pill gray"><Lock size={11} /> Write Locked</span>
          )}
        </div>
      </div>

      {/* The four pairs — click to select */}
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))" }}>
        {PAIRS.map((p) => {
          const s = byPair.get(p);
          const on = p === pair;
          return (
            <button key={p} onClick={() => setPair(p)} className="text-left"
              style={{ outline: on ? "2px solid var(--accent)" : "none", borderRadius: 12 }}>
              <Card eyebrow={p.replace("_", " ").toUpperCase()} note={s?.available == null ? undefined : s.available ? "Available" : "Unavailable"}>
                <Reading label="Run Status"      value={words(s?.run_status)} />
                <Reading label="Direction"       value={words(s?.direction)} />
                <Reading label="Commanded Power" value={num(s?.commanded_power_kw, "kW")} />
                <Reading label="Actual Power"    value={num(s?.actual_power_kw, "kW")} />
                <Reading label="Rack SOC"        value={num(s?.rack_soc_percent, "%", 1)} />
                <Reading label="PCS Running"     value={onOff(s?.pcs_running)} />
              </Card>
            </button>
          );
        })}
      </div>

      {/* v1.5.2 Control panel (control_summary) for the selected pair. Shared-bank values labelled. */}
      {cs && (
        <Card eyebrow={`Control Panel \u00b7 ${pair.replace("_", " ").toUpperCase()}`} note="Gateway-evaluated \u00b7 shared bank">
          <Reading label="PCS Setpoint"            value={num(cs.pcs_power_setpoint_kw, "kW")} />
          <Reading label="PCS Actual Power"        value={num(cs.pcs_actual_power_kw, "kW")} />
          <Reading label="PCS Operating State"     value={words(cs.pcs_operating_state)} />
          <Reading label="PCS Ready State"         value={words(cs.pcs_ready_state)} />
          <Reading label="Charge Allowed"          value={onOff(cs.charge_allowed)} />
          <Reading label="Discharge Allowed"       value={onOff(cs.discharge_allowed)} />
          <Reading label="BMS Charge Limit"        value={num(cs.bms_charge_power_limit_kw, "kW")} />
          <Reading label="BMS Discharge Limit"     value={num(cs.bms_discharge_power_limit_kw, "kW")} />
          <Reading label="System Charge Limit"     value={num(cs.system_charge_power_limit_kw, "kW")} />
          <Reading label="System Discharge Limit"  value={num(cs.system_discharge_power_limit_kw, "kW")} />
          <Reading label="Rack Charge Current Lim"    value={num(cs.rack_charge_current_limit_a, "A")} />
          <Reading label="Rack Discharge Current Lim" value={num(cs.rack_discharge_current_limit_a, "A")} />
          <Reading label="PCS Battery Voltage"     value={num(cs.pcs_battery_voltage_v, "V")} />
          <Reading label="PCS DC Bus Voltage"      value={num(cs.pcs_dc_bus_voltage_v, "V")} />
          <Reading label="Rack Voltage (bank)"     value={num(cs.rack_voltage_v, "V")} />
          <Reading label="Rack SOC (bank)"         value={num(cs.rack_soc_percent, "%", 1)} />
          <Reading label="DC Relay Closed"         value={onOff(cs.pcs_dc_relay_feedback_closed)} />
          <Reading label="AC Relay Closed"         value={onOff(cs.pcs_ac_relay_feedback_closed)} />
          <Reading label="Fault Shutdown"          value={onOff(cs.pcs_fault_shutdown)} />
          <Reading label="EPO"                     value={onOff(cs.pcs_epo)} />
          <Reading label="Precharge State"         value={cs.precharge_state_applicable === false ? "N/A" : words(cs.precharge_state)} />
          <Reading label="Precharge Semantics"     value={words(cs.precharge_semantics)} />
          <Reading label="Rack/PCS Input Match"    value={onOff(cs.rack_and_pcs_input_match)} />
          <Reading label="PCS Input / DC Bus Match" value={onOff(cs.pcs_input_and_dc_bus_match)} />
          <Reading label="DC Bus Valid"            value={onOff(cs.pcs_dc_bus_valid)} />
          <Reading label="Rack Voltage Valid"      value={onOff(cs.rack_voltage_valid)} />
          <Reading label="Battery Asset"           value={words(cs.battery_asset_id)} />
          <Reading label="Rack"                    value={words(cs.rack_id)} />
          {blockers.length > 0 && (
            <div className="mt-2">
              <div className="ps-stat-k">Blockers</div>
              <ul className="text-[11.5px] list-disc pl-4" style={{ color: "var(--red)" }}>
                {blockers.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </div>
          )}
        </Card>
      )}

      {/* v1.5.2 recovery / failure for the selected pair, from automation channel_status. */}
      {chanSel && (
        <Card eyebrow={`Recovery & Failure \u00b7 ${pair.replace("_", " ").toUpperCase()}`} note="Automation channel status">
          <Reading label="Phase"               value={words(chanSel.phase)} />
          <Reading label="Feedback Verified"    value={onOff(chanSel.feedback_verified as boolean | null | undefined)} />
          <Reading label="Recovery Count"       value={typeof chanSel.recovery_count === "number" ? String(chanSel.recovery_count) : "\u2014"} />
          <Reading label="Healthy Elapsed"      value={secs(chanSel.recovery_healthy_elapsed_seconds)} />
          <Reading label="Hold Remaining"       value={secs(chanSel.recovery_hold_remaining_seconds)} />
          <Reading label="Operation Remaining"  value={secs(chanSel.operation_remaining_seconds)} />
          {evidenceText(chanSel.last_failure_evidence) && (
            <p className="text-[11.5px] mt-2" style={{ color: "var(--red)" }}>Failure: {evidenceText(chanSel.last_failure_evidence)}</p>
          )}
        </Card>
      )}

      {/* Run progress for the selected pair (Phase 6.3.10 steps[]) */}
      {(selSteps.length > 0 || lastErrorList.length > 0) && (
        <Card eyebrow={`Run Progress · ${pair.replace("_", " ").toUpperCase()}`}
              note={runMode ? `${words(runMode)}${runId ? ` · ${String(runId).slice(0, 8)}` : ""}` : undefined}>
          <div key={runId ?? "run"}>
            <Steps steps={selSteps} now={now} />
          </div>
          {lastErrorList.length > 0 && (
            <div className="mt-2">
              <div className="ps-stat-k" style={{ color: "var(--red)" }}>Last error</div>
              <ul className="text-[11.5px] list-disc pl-4" style={{ color: "var(--red)" }}>
                {lastErrorList.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            </div>
          )}
        </Card>
      )}

      {/* Safe Stop All — each pair's part of the plant-wide stop, while one is in progress */}
      {ssaByPair.length > 0 && (
        <div style={ssaActive ? undefined : { opacity: 0.6 }}>
          <Card eyebrow={ssaActive ? "Safe Stop All" : "Safe Stop All · last"}
                note={ssaActive ? "plant-wide stop in progress"
                      : ssaCompletedAt ? `completed ${new Date(ssaCompletedAt).toLocaleString("en-IN", { hour12: false })}` : "completed"}>
            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))" }}>
              {ssaByPair.map(([p, v]) => {
                const sstat = (v.pair_status ?? v.status ?? "").toLowerCase();
                return (
                  <div key={p} className="surface-card" style={{ padding: "10px 12px" }}>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[12px] font-semibold text-ink">{p.replace("_", " ").toUpperCase()}</span>
                      <span className={`pill ${sstat === "failed" ? "red" : sstat === "success" ? "green" : "cyan"}`}>
                        {words(v.pair_status ?? v.status)}
                      </span>
                    </div>
                    <Steps steps={v.steps ?? []} now={now} settled={ssaSettled(v)} />
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {/* Command panel */}
      <Card eyebrow="Command" note="Negative power = charging · positive = discharging">
        <div className="flex flex-wrap items-end gap-4 mb-3">
          {/* direction toggle */}
          <div>
            <div className="ps-stat-k mb-1">Direction</div>
            <div className="flex items-center gap-0.5 bg-surface/80 ring-1 ring-line rounded-md p-0.5">
              {(["charge", "discharge"] as Dir[]).map((d) => (
                <button key={d} onClick={() => setDirection(d)}
                  className={["px-3 py-1.5 rounded text-[12px] font-medium capitalize transition-colors",
                    direction === d ? "bg-accent/15 text-accent ring-1 ring-accent/20" : "text-muted hover:text-ink"].join(" ")}>
                  {d}
                </button>
              ))}
            </div>
          </div>

          {/* power magnitude */}
          <div>
            <div className="ps-stat-k mb-1">Power ({sign}kW)</div>
            <input value={powerKw} onChange={(e) => setPowerKw(e.target.value)} inputMode="decimal"
              className="filter-input h-8 text-[11.5px] w-[110px]" />
          </div>

          {/* ramp (automatic start only) */}
          <div>
            <div className="ps-stat-k mb-1">Ramp Step (kW)</div>
            <input value={rampStep} onChange={(e) => setRampStep(e.target.value)} inputMode="decimal"
              className="filter-input h-8 text-[11.5px] w-[110px]" />
          </div>
          <div>
            <div className="ps-stat-k mb-1">Ramp Interval (s)</div>
            <input value={rampInt} onChange={(e) => setRampInt(e.target.value)} inputMode="decimal"
              className="filter-input h-8 text-[11.5px] w-[110px]" />
          </div>

          <label className="flex items-center gap-2 text-[11.5px] text-ink2">
            <input type="checkbox" checked={openBms} onChange={(e) => setOpenBms(e.target.checked)} />
            Open BMS on stop / abort
          </label>
        </div>

        {/* action buttons — dangerous ones ask to confirm inline first */}
        <div className="flex flex-wrap gap-2">
          {(Object.keys(COMMANDS) as CommandType[]).map((type) => {
            const c = COMMANDS[type];
            return (
              <button key={type} disabled={busy}
                onClick={() => request(type)}
                className={c.danger ? "btn-outline" : "btn-primary"}
                style={c.danger ? { color: "var(--red)", borderColor: "var(--red)" } : undefined}>
                {c.label}
              </button>
            );
          })}
        </div>

        {/* inline confirm for a dangerous action */}
        {pending && (
          <div role="alertdialog" className="flex items-center gap-3 flex-wrap mt-3">
            <span className="text-[11.5px] text-ink2">
              {COMMANDS[pending].label} {pending === "safe_stop_all" ? "every pair" : pair}
              {COMMANDS[pending].needsPower ? ` at ${sign}${powerMag} kW` : ""}?
            </span>
            <button onClick={() => requireAuth(() => submit(pending))} autoFocus
              className="text-[12px] font-semibold text-[var(--red)] underline underline-offset-2 hover:opacity-80">
              Yes, Execute
            </button>
            <button onClick={() => setPending(null)}
              className="text-[12px] font-medium text-ink2 underline underline-offset-2 hover:opacity-80">
              Cancel
            </button>
          </div>
        )}

        {note && <p className="text-[11.5px] mt-3" style={{ color: "var(--accent)" }}>{note}</p>}
        {err  && <p className="text-[11.5px] mt-3" style={{ color: "var(--red)" }}>{err}</p>}
      </Card>
      {gate}
    </div>
  );
}
