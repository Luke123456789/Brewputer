// Dry hop schedule items, stored on a saved profile and copied onto a batch:
//   { id, what: "Cascade 50 g", when: "day" | "step" | "gravity", value, remove_after_days? }
// On a batch the database adds due_at / remove_due_at (every 10 min, and sends the phone
// reminder); the app adds done_at / removed_at through dry_hop_mark().

export const WHEN = [
  { id: "step", label: "when step … starts", unit: "", step: "1", placeholder: "2" },
  { id: "day", label: "after (days)", unit: "days", step: "0.5", placeholder: "3" },
  { id: "gravity", label: "when SG at or below", unit: "", step: "0.001", placeholder: "1.020" },
];

export const newId = () => Math.random().toString(36).slice(2, 10);

const STATUS_FIELDS = ["due_at", "done_at", "remove_due_at", "removed_at"];

/** For a saved profile, or a fresh copy onto a new batch: no status, fresh ids. */
export const cleanForProfile = (items) =>
  (items || []).map((d) => {
    const out = { id: newId(), what: d.what.trim(), when: d.when, value: d.value };
    if (Number.isFinite(d.remove_after_days)) out.remove_after_days = d.remove_after_days;
    return out;
  });

/** For saving onto an existing batch: keep status fields, trim the text. */
export const cleanForBatch = (items) =>
  (items || []).map((d) => {
    const out = { ...d, what: d.what.trim() };
    if (!Number.isFinite(d.remove_after_days)) delete out.remove_after_days;
    return out;
  });

/** Changing what or when a dry hop is resets its reminder. */
export function patchItem(item, patch) {
  const next = { ...item, ...patch };
  if ("when" in patch || "value" in patch) for (const f of STATUS_FIELDS) delete next[f];
  return next;
}

export function validateDryHops(items, stepCount) {
  const errs = [];
  (items || []).forEach((d, i) => {
    const n = `Dry hop ${i + 1}`;
    if (!d.what || !d.what.trim()) errs.push(`${n}: say what to add, e.g. “Cascade 50 g”`);
    if (!Number.isFinite(d.value)) errs.push(`${n}: missing a value`);
    else if (d.when === "day" && (d.value < 0 || d.value > 60)) errs.push(`${n}: days should be 0–60`);
    else if (d.when === "gravity" && (d.value < 0.98 || d.value > 1.15)) errs.push(`${n}: SG should be 0.980–1.150`);
    else if (d.when === "step" && (!Number.isInteger(d.value) || d.value < 1 || d.value > Math.max(1, stepCount)))
      errs.push(stepCount ? `${n}: pick a step from 1 to ${stepCount}` : `${n}: needs profile steps, or use days or SG`);
    if (d.remove_after_days != null && Number.isFinite(d.remove_after_days) && (d.remove_after_days <= 0 || d.remove_after_days > 30))
      errs.push(`${n}: “take out after” should be 0–30 days`);
  });
  return errs;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function describeWhen(d) {
  switch (d.when) {
    case "day":
      return d.value === 0 ? "at the start" : `after ${plural(+Number(d.value).toFixed(1), "day")}`;
    case "step":
      return `when step ${d.value} starts`;
    case "gravity":
      return `once SG is ${Number(d.value).toFixed(3)} or below`;
    default:
      return "";
  }
}

export function describeDryHop(d) {
  const out = d.remove_after_days ? `, out after ${plural(+Number(d.remove_after_days).toFixed(1), "day")}` : "";
  return `${d.what} ${describeWhen(d)}${out}`;
}

/** Where a batch's dry hop stands. */
export function dryHopState(d) {
  if (d.removed_at) return "removed";
  if (d.remove_due_at) return "remove";
  if (d.done_at) return "in";
  if (d.due_at) return "due";
  return "waiting";
}

/** Something to do right now: add hops, or take them out. */
export const dryHopNeedsAction = (d) => ["due", "remove"].includes(dryHopState(d));
