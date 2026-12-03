/* Pure helpers shared by the Automation and Pair Control views and their tests: matching a gateway
   event to the command it confirms, flattening last_error into a readable list, and the readable
   core of a last_failure_evidence object. Kept free of React/central imports so the node:test
   runner can cover them. */

const deUnderscore = (s: string) => s.replace(/_/g, " ");

/** True when an automation event confirms the given command — the signal the save/rearm read-back
   watches for when S9 carries no command result (e.g. a set_schedule landing as configuration_saved
   a little later). Match is case-insensitive. */
export function matchesCommandEvent(commandType: string, eventType: string): boolean {
  const k = eventType.toLowerCase();
  if (commandType === "automation_set_schedule") return /config|schedule/.test(k) && /saved|updated|applied/.test(k);
  if (commandType === "automation_enable")  return /enabl|armed/.test(k) && !/disabl/.test(k);
  if (commandType === "automation_disable") return /disabl/.test(k);
  if (commandType === "automation_rearm")   return /rearm|latch|clear/.test(k);
  return false;
}

/** last_error flattened to a readable list. It arrives as an array of tokens (which rendered as one
   run-on string before) or a single delimited string; either way, one readable cause per item. */
export function parseErrorList(raw: unknown): string[] {
  const clean = (x: string) => deUnderscore(x.trim());
  if (Array.isArray(raw)) return raw.map((x) => clean(String(x))).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) return raw.split(/[\n,;|]+/).map(clean).filter(Boolean);
  return [];
}

/** The readable core (cause @ source-time) of a last_failure_evidence object, a plain string, or
   null when there is nothing to show. */
export function evidenceText(raw: unknown): string | null {
  const e = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
  if (!e) return typeof raw === "string" && raw ? deUnderscore(raw) : null;
  const cause = e.cause ?? e.reason ?? e.message;
  const when = e.source_time_utc ?? e.at ?? e.time;
  const parts = [cause ? deUnderscore(String(cause)) : null, when ? `@ ${String(when)}` : null].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}
