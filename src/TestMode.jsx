import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase.js";

const DEVICE = "fermentation-controller";
const HOURS = [1, 2, 4, 8];
// "Until I change it" is stored as a far-future expiry. log_reading() treats anything
// from year 9000 on as a hold, and keeps the batch's own name and details on the CYD.
const HOLD = "hold";
const HOLD_EXPIRY = "9999-01-01T00:00:00Z";
const isHold = (o) => !!o && new Date(o.expires_at).getUTCFullYear() >= 9000;
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Test mode: a manual setpoint the CYD gets back from its next post, overriding the
 * batch/profile target until it expires, or until it's changed or stopped (hold).
 */
export default function TestMode({ latest, onChanged }) {
  const [ov, setOv] = useState(null);
  const [open, setOpen] = useState(false);
  const [sp, setSp] = useState("");
  const [hours, setHours] = useState(2); // number of hours, or HOLD
  const [tolSet, setTolSet] = useState(null); // saved tolerance (used in test AND live mode)
  const [tol, setTol] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("controller_override").select("*").eq("device", DEVICE).maybeSingle();
    if (error) return setErr(error.message);
    setOv(data && new Date(data.expires_at) > new Date() ? data : null);
    const { data: st, error: e2 } = await supabase
      .from("controller_settings")
      .select("tolerance")
      .eq("device", DEVICE)
      .maybeSingle();
    if (e2) return setErr(e2.message);
    setTolSet(st ? Number(st.tolerance) : null);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60 * 1000);
    return () => clearInterval(t);
  }, [load]);

  const active = !!ov;
  const holding = isHold(ov);
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);
  // While holding, keep "Until I change it" selected so a new setpoint doesn't start a timer
  useEffect(() => {
    if (holding) setHours(HOLD);
  }, [holding]);

  const spNum = sp.trim() === "" ? null : Number(sp.replace(",", "."));
  const spValid = spNum !== null && Number.isFinite(spNum) && spNum >= -5 && spNum <= 40;
  const tolNum = tol.trim() === "" ? null : Number(tol.replace(",", "."));
  const tolValid = tolNum === null || (Number.isFinite(tolNum) && tolNum >= 0.1 && tolNum <= 5);
  const tolNow = tolSet ?? 0.5;
  // Start needs a setpoint; while running, Update can change the setpoint, tolerance or duration
  const holdChanged = active && (hours === HOLD) !== holding;
  const canSave = tolValid && (spValid || (active && sp.trim() === "" && (tolNum !== null || holdChanged)));

  const save = async () => {
    setBusy(true);
    setErr("");
    const now = new Date().toISOString();
    if (tolNum !== null) {
      const { error } = await supabase
        .from("controller_settings")
        .upsert({ device: DEVICE, tolerance: tolNum, updated_at: now });
      if (error) {
        setBusy(false);
        return setErr(error.message);
      }
    }
    if (spValid || holdChanged) {
      const expires = hours === HOLD ? HOLD_EXPIRY : new Date(Date.now() + hours * 3600 * 1000).toISOString();
      const { error } = await supabase
        .from("controller_override")
        .upsert({ device: DEVICE, setpoint: spValid ? spNum : Number(ov.setpoint), expires_at: expires, updated_at: now });
      if (error) {
        setBusy(false);
        return setErr(error.message);
      }
    }
    setBusy(false);
    setSp("");
    setTol("");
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
      <h2>{holding ? "Manual temperature" : "Test mode"} {active ? "· ON" : ""}</h2>
      {active ? (
        <p className="small">
          Holding <strong>{Number(ov.setpoint).toFixed(1)} °C ±{tolNow.toFixed(1)}</strong>{" "}
          {holding
            ? "until you change it or stop. Any fermentation profile is ignored, including on a new batch."
            : `until ${timeFmt.format(new Date(ov.expires_at))}, then back to normal.`}{" "}
          {pickedUp ? "The CYD has it." : "The CYD picks it up at its next post."}
          {probe !== null && (
            <>
              {" "}
              Probe {probe.toFixed(1)} °C (
              {probe > Number(ov.setpoint) + tolNow
                ? "above the band → fridge should run"
                : probe < Number(ov.setpoint) - tolNow
                  ? "below the band → heat mat should run"
                  : "inside the band"}
              ).
            </>
          )}
        </p>
      ) : (
        <p className="small muted">
          Overrides the batch target, to check the fridge and heat mat or to hold one temperature. Runs for the time you pick,
          or until you change it.
        </p>
      )}
      <p className="small muted">
        Tolerance ±{tolNow.toFixed(1)} °C{tolSet === null ? " (default)" : ""}. The fridge comes on above target + tolerance, the
        heat mat below target − tolerance. Whatever you set here is kept and used for live brewing too.
      </p>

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
          Tolerance ± °C
          <input
            value={tol}
            inputMode="decimal"
            placeholder={tolNow.toFixed(1)}
            onChange={(e) => setTol(e.target.value)}
            aria-invalid={!tolValid}
          />
        </label>
        <label>
          For
          <select value={hours} onChange={(e) => setHours(e.target.value === HOLD ? HOLD : Number(e.target.value))}>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {h} h
              </option>
            ))}
            <option value={HOLD}>Until I change it</option>
          </select>
        </label>
      </div>

      <div className="batch-actions">
        <button className="primary" disabled={!canSave || busy} onClick={save}>
          {active ? "Update" : hours === HOLD ? "Hold temperature" : "Start test mode"}
        </button>
        {active ? (
          <button className="danger" disabled={busy} onClick={stop}>
            {holding ? "Stop holding" : "Stop test mode"}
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
