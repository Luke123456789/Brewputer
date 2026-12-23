// Fermentation profiles: an ordered list of steps.
//   { temp: 18, until: "days" | "gravity" | "abv" | "attenuation" | "hold", value: 5, label?: "Cold crash" }
// The database advances steps as readings arrive; the last step holds until the batch ends.

export const CONDITIONS = [
  { id: "days", label: "for (days)", unit: "days", step: "0.5", placeholder: "5" },
  { id: "gravity", label: "until SG at or below", unit: "", step: "0.001", placeholder: "1.012" },
  { id: "abv", label: "until ABV reaches", unit: "%", step: "0.1", placeholder: "4.5" },
  { id: "attenuation", label: "until attenuation reaches", unit: "%", step: "1", placeholder: "75" },
  { id: "hold", label: "and hold", unit: "", step: "", placeholder: "" },
];

/** Server-side rules: every step but the last needs a condition. */
export function validateProfile(steps) {
  const errs = [];
  steps.forEach((s, i) => {
    const last = i === steps.length - 1;
    if (!Number.isFinite(s.temp) || s.temp < -5 || s.temp > 40) errs.push(`Step ${i + 1}: temperature should be -5 to 40 °C`);
    if (s.until === "hold" && !last) errs.push(`Step ${i + 1}: needs a length or a target`);
    if (s.until !== "hold") {
      if (!Number.isFinite(s.value)) errs.push(`Step ${i + 1}: missing a value`);
      else if (s.until === "days" && (s.value <= 0 || s.value > 60)) errs.push(`Step ${i + 1}: days should be 0–60`);
      else if (s.until === "gravity" && (s.value < 0.98 || s.value > 1.15)) errs.push(`Step ${i + 1}: SG should be 0.980–1.150`);
      else if (s.until === "abv" && (s.value <= 0 || s.value > 20)) errs.push(`Step ${i + 1}: ABV should be 0–20%`);
      else if (s.until === "attenuation" && (s.value <= 0 || s.value > 100)) errs.push(`Step ${i + 1}: attenuation should be 0–100%`);
    }
  });
  return errs;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function describeCondition(step, isLast) {
  switch (step.until) {
    case "days": {
      const d = step.value;
      return d < 1 ? `for ${plural(Math.round(d * 24), "hour")}` : `for ${plural(+d.toFixed(1), "day")}`;
    }
    case "gravity":
      return `until SG ${Number(step.value).toFixed(3)}`;
    case "abv":
      return `until ${step.value}% ABV`;
    case "attenuation":
      return `until ${step.value}% attenuation`;
    default:
      return isLast ? "and hold" : "";
  }
}

export function describeStep(step, isLast) {
  return `${Number(step.temp).toFixed(1).replace(/\.0$/, "")} °C ${describeCondition(step, isLast)}`.trim();
}

/** Steps as stored: only the fields the database uses. */
export const cleanSteps = (steps) =>
  (steps || []).map(({ temp, until, value, label }) => ({
    temp,
    until,
    ...(until !== "hold" ? { value } : {}),
    ...(label ? { label } : {}),
  }));

/** "18 °C for 3 days → 20 °C for 4 days → 2 °C and hold" */
export const summariseSteps = (steps) =>
  (steps || []).map((s, i) => describeStep(s, i === steps.length - 1)).join(" → ");
