import { WHEN, describeDryHop, newId, patchItem } from "./dryHops.js";

/** Dry hop additions for a profile or a batch: what, when, and an optional "take out after". */
export default function DryHopEditor({ items, onChange, stepCount }) {
  const update = (i, patch) => onChange(items.map((d, j) => (j === i ? patchItem(d, patch) : d)));
  const remove = (i) => onChange(items.filter((_, j) => j !== i));
  const add = () =>
    onChange([
      ...items,
      stepCount > 1
        ? { id: newId(), what: "", when: "step", value: 2 }
        : { id: newId(), what: "", when: "day", value: 3 },
    ]);
  const numOrNull = (v) => (v === "" ? null : Number(v));

  return (
    <div className="dryhop-editor">
      {items.length > 0 && (
        <ol className="steps-edit">
          {items.map((d, i) => {
            const w = WHEN.find((x) => x.id === d.when) || WHEN[0];
            return (
              <li key={d.id || i} className="step-row">
                <div className="step-row-top">
                  <span className="step-num" aria-hidden="true">
                    🌿
                  </span>
                  <input
                    className="step-label"
                    value={d.what}
                    placeholder="What to add, e.g. Cascade 50 g"
                    maxLength={80}
                    onChange={(e) => update(i, { what: e.target.value })}
                    aria-label={`Dry hop ${i + 1}: what to add`}
                  />
                  <button type="button" className="link remove" onClick={() => remove(i)} aria-label={`Remove dry hop ${i + 1}`}>
                    Remove
                  </button>
                </div>
                <div className="step-row-fields">
                  <select
                    value={d.when}
                    onChange={(e) => update(i, { when: e.target.value, value: null })}
                    aria-label={`Dry hop ${i + 1}: when`}
                  >
                    {WHEN.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                  <label className="inline">
                    <input
                      type="number"
                      inputMode="decimal"
                      step={w.step}
                      placeholder={w.placeholder}
                      value={Number.isFinite(d.value) ? d.value : ""}
                      onChange={(e) => update(i, { value: numOrNull(e.target.value) })}
                      aria-label={`Dry hop ${i + 1}: ${w.label}`}
                    />
                    {w.unit && <span>{w.unit}</span>}
                  </label>
                </div>
                <div className="step-row-fields">
                  <label className="inline small">
                    <span>Remind me to take them out after</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.5"
                      placeholder="—"
                      value={Number.isFinite(d.remove_after_days) ? d.remove_after_days : ""}
                      onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, remove_after_days: numOrNull(e.target.value) } : x)))}
                      aria-label={`Dry hop ${i + 1}: take out after days (optional)`}
                    />
                    <span>days</span>
                  </label>
                </div>
                {d.what.trim() && Number.isFinite(d.value) && <div className="muted small">{describeDryHop(d)}</div>}
              </li>
            );
          })}
        </ol>
      )}
      <div className="batch-actions">
        <button type="button" className="secondary" onClick={add}>
          Add dry hop
        </button>
      </div>
      <p className="muted small">
        Each one gets a phone reminder when it's due (set up reminders on the Profiles tab) and stays flagged on the
        Fermenter tab until you mark it added.
      </p>
    </div>
  );
}
