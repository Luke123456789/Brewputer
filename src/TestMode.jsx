import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase.js";

const DEVICE = "fermentation-controller";
const HOURS = [1, 2, 4, 8];
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Test mode: a manual setpoint the CYD gets back from its next post (every 5 min),
 * overriding the batch/profile target until it expires or is stopped.
 */
export default function TestMode({ latest, onChanged }) {
  const [ov, setOv] = useState(null);
  const [open, setOpen] = useState(false);
  const [sp, setSp] = useState("");
  const [hours, setHours] = useState(2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("controller_override").select("*").eq("device", DEVICE).maybeSingle();
    if (error) return setErr(error.message);
    setOv(data && new Date(data.expires_at) > new Date() ? data : null);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60 * 1000);
    return () => clearInterval(t);
  }, [load]);

  const active = !!ov;
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);

  const spNum = sp.trim() === "" ? null : Number(sp.replace(",", "."));
  const spValid = spNum !== null && Number.isFinite(spNum) && spNum >= -5 && spNum <= 40;

  const save = async () => {
    setBusy(true);
    setErr("");
    const expires = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    const { error } = await supabase
      .from("controller_override")
      .upsert({ device: DEVICE, setpoint: spNum, expires_at: expires, updated_at: new Date().toISOString() });
    setBusy(false);
    if (error) return setErr(error.message);
    setSp("");
    load();
    onChanged?.();
  };

  const stop = async () => {
    setBusy(true);
    setErr("");
    const { error } = await supabase.from("controller_override").delete().eq("device", DEVICE);
    setBusy(false);
    if (error) return setErr(error.message);
    load();
    onChanged?.();
  };

  // Has the CYD picked up the current setpoint yet? (its last post came after the change)
  const pickedUp =
    active && latest && new Date(latest.recorded_at) >= new Date(ov.updated_at) && Number(latest.target_temp) === Number(ov.setpoint);
  const probe = latest?.probe_temp != null ? Number(latest.probe_temp) : null;

  if (!open && !active) {
    return (
      <section className="card">
        <button className="link" onClick={() => setOpen(true)}>
          Test mode: set the temperature by hand
        </button>
      </section>
    );
  }

  return (
    <section className={`card test-mode ${active ? "test-on" : ""}`}>
      <h2>Test mode {active ? "· ON" : ""}</h2>
      {active ? (
        <p className="small">
          Holding <strong>{Number(ov.setpoint).toFixed(1)} °C</strong> until {timeFmt.format(new Date(ov.expires_at))}, then
          back to normal.{" "}
          {pickedUp ? "The CYD has it." : "The CYD picks it up at its next post (up to 5 min)."}
          {probe !== null && (
            <>
              {" "}
              Probe {probe.toFixed(1)} °C ({probe > Number(ov.setpoint) ? "above → fridge should run" : probe < Number(ov.setpoint) ? "below → heat mat should run" : "on target"}).
            </>
          )}
        </p>
      ) : (
        <p className="small muted">
          Overrides the batch target so you can check the fridge and heat mat switch. Switches itself off after the time you
          pick.
        </p>
      )}

      <div className="test-row">
        <label>
          Setpoint °C
          <input
            value={sp}
            inputMode="decimal"
            placeholder={active ? Number(ov.setpoint).toFixed(1) : "e.g. 18"}
            onChange={(e) => setSp(e.target.value)}
            aria-invalid={sp !== "" && !spValid}
          />
        </label>
        <label>
          For
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {h} h
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="batch-actions">
        <button className="primary" disabled={!spValid || busy} onClick={save}>
          {active ? "Update" : "Start test mode"}
        </button>
        {active ? (
          <button className="danger" disabled={busy} onClick={stop}>
            Stop test mode
          </button>
        ) : (
          <button className="secondary" onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
      </div>
      {err && <p className="error small">{err}</p>}
    </section>
  );
}
