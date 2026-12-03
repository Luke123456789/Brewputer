import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase } from "./supabase.js";
import { COLORS } from "./Charts.jsx";

// Keg levels from the tilt plates. Each sensor (keezer slot) has at most one keg racked on it.
// Litres = level when last zeroed + (angle now - angle at zero) / degrees per litre.

const STALE_MINUTES = 20; // the tilt sensor posts every 5 min
const HISTORY_DAYS = 14;

const num = (v) => (v === null || v === undefined ? null : Number(v));
const fmt = (v, dp) => (v === null || v === undefined || Number.isNaN(v) ? "--" : v.toFixed(dp));

function ago(date) {
  const mins = Math.round((Date.now() - date.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs} h ${mins % 60} min ago`;
  return `${Math.floor(hrs / 24)} days ago`;
}

// Same rule as keg_tilt() in the database
function tiltOf(r, s) {
  const p = num(r.pitch);
  const ro = num(r.roll);
  if (s.axis === "roll") return ro;
  if (s.axis === "combined") return p === null || ro === null ? null : p * num(s.w_pitch) + ro * num(s.w_roll);
  return p;
}

function litresAt(s, tilt) {
  const base = num(s.baseline_tilt);
  const dpl = num(s.deg_per_litre);
  if (tilt === null || base === null || !dpl) return null;
  const l = num(s.start_litres) + (tilt - base) / dpl;
  return Math.max(0, Math.min(num(s.capacity_litres), l));
}

export default function KeezerCard({ activeBatch }) {
  const [sensors, setSensors] = useState([]);
  const [history, setHistory] = useState({}); // device -> readings
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("keg_status").select("*").order("slot");
    if (error) return setError(error.message);
    setSensors(data);
    const since = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString();
    const results = await Promise.all(
      data.map((s) =>
        supabase
          .from("keg_readings")
          .select("recorded_at,pitch,roll")
          .eq("device", s.device)
          .gte("recorded_at", s.racked_at && s.racked_at > since ? s.racked_at : since)
          .order("recorded_at", { ascending: true })
          .limit(5000)
      )
    );
    const h = {};
    results.forEach((res, i) => {
      if (res.error) setError(res.error.message);
      h[data[i].device] = res.data || [];
    });
    setHistory(h);
    setError("");
    setLoaded(true);
  }, []);

  useEffect(() => {
    load();
    const again = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", again);
    const t = setInterval(again, 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", again);
      clearInterval(t);
    };
  }, [load]);

  if (!loaded && !error) return null;
  if (loaded && sensors.length === 0) return null;

  return (
    <section className="card keezer">
      <h2>Keezer</h2>
      {error && <p className="error small">{error}</p>}
      {sensors.map((s) => (
        <KegSlot key={s.device} s={s} readings={history[s.device] || []} activeBatch={activeBatch} onChange={load} />
      ))}
    </section>
  );
}

const hm = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

function KegSlot({ s, readings, activeBatch, onChange }) {
  const [mode, setMode] = useState(null); // null | rack | level | sensor
  const [levelPreset, setLevelPreset] = useState(null);
  const [err, setErr] = useState("");
  const readingAt = s.reading_at ? new Date(s.reading_at) : null;
  const stale = !readingAt || (Date.now() - readingAt.getTime()) / 60000 > STALE_MINUTES;
  const litres = num(s.litres);
  const capacity = num(s.capacity_litres);
  const racked = !!s.keg_id;
  const settling = racked && s.baseline_tilt === null;
  const pct = litres !== null && capacity ? (litres / capacity) * 100 : null;
  const steps = pct === null ? 0 : Math.round(pct / 5); // 20 steps of 5%

  const points = useMemo(
    () =>
      readings.map((r) => {
        const tilt = tiltOf(r, s);
        return { t: new Date(r.recorded_at).getTime(), tilt, litres: racked ? litresAt(s, tilt) : null };
      }),
    [readings, s, racked]
  );

  const done = () => {
    setMode(null);
    setLevelPreset(null);
    setErr("");
    onChange();
  };

  // Knock / move warnings (worked out in the database), most specific first
  let warning = null;
  if (racked && !settling && mode === null) {
    if (s.bump_suspected && s.bump_before_litres !== null) {
      warning = {
        text: `Looks like a bump at ${hm.format(new Date(s.bump_at))}: the level went from ${fmt(num(s.bump_before_litres), 1)} L to ${fmt(litres, 1)} L and then settled.`,
        reset: num(s.bump_before_litres),
        dismiss: "It was a pour",
      };
    } else if (s.level_rose) {
      warning = {
        text: `The level has gone up by ${fmt(num(s.rise_litres), 1)} L. Beer doesn't come back, so the sensor has probably been knocked.`,
        reset: null,
        dismiss: "I topped it up",
      };
    } else if (s.moved_sideways) {
      warning = {
        text: "The sensor looks like it has shifted on the keg (it has moved sideways, which a pour doesn't do).",
        reset: null,
        dismiss: "Nothing's moved",
      };
    }
  }
  const resetTo = async (l) => {
    const { error } = await supabase.rpc("keg_set_level", { p_keg_id: s.keg_id, p_litres: l, p_recalibrate: false });
    if (error) return setErr(error.message);
    done();
  };
  const dismiss = async () => {
    const { error } = await supabase.rpc("keg_dismiss_warning", { p_keg_id: s.keg_id });
    if (error) return setErr(error.message);
    done();
  };

  return (
    <div className="keg">
      <div className="keg-head">
        <span className="keg-name">
          <span className="muted">Keg {s.slot} · </span>
          {racked ? s.name : "nothing racked"}
        </span>
        <span className={`small ${stale ? "keg-stale" : "muted"}`}>
          {readingAt ? (stale ? "⚠ no reading for " + ago(readingAt).replace(" ago", "") : ago(readingAt)) : "no readings yet"}
        </span>
      </div>

      {warning && (
        <div className="keg-warning" role="alert">
          <p>
            <span aria-hidden="true">⚠ </span>
            {warning.text}
          </p>
          <div className="batch-actions">
            {warning.reset !== null && (
              <button className="primary" onClick={() => resetTo(warning.reset)}>
                Reset to {fmt(warning.reset, 1)} L
              </button>
            )}
            <button
              className="secondary"
              onClick={() => {
                setLevelPreset(warning.reset);
                setMode("level");
              }}
            >
              {warning.reset !== null ? "Other level" : "Set level"}
            </button>
            <button className="secondary" onClick={dismiss}>
              {warning.dismiss}
            </button>
          </div>
        </div>
      )}

      {racked && !settling && s.last_bumpy && (
        <p className="small muted">
          The last reading was jolted, so this is the level from {s.level_at ? hm.format(new Date(s.level_at)) : "--"}.
        </p>
      )}

      {racked && !settling && (
        <>
          <div className="keg-level">
            <span className="keg-litres">{fmt(litres, 1)}</span>
            <span className="muted"> of {fmt(capacity, 0)} L</span>
            <span className="keg-pct">{pct === null ? "" : `${Math.round(pct / 5) * 5}%`}</span>
          </div>
          <div className="keg-bar" role="img" aria-label={`About ${Math.round((pct ?? 0) / 5) * 5}% full`}>
            {Array.from({ length: 20 }, (_, i) => (
              <span key={i} className={i < steps ? "on" : ""} />
            ))}
          </div>
        </>
      )}
      {settling && (
        <p className="small muted">
          Racked {fmt(num(s.start_litres), 1)} L. The level appears once a reading comes in at least 5 minutes after
          racking, so the keg and lines have settled.
        </p>
      )}
      {!racked && (
        <p className="small muted">
          Sensor angle {fmt(num(s.tilt), 3)}° ({s.axis}). Rack a keg to start tracking litres.
        </p>
      )}

      {points.length > 1 && <LevelChart points={points} litres={racked} capacity={capacity} />}

      {err && <p className="error small">{err}</p>}

      {mode === "rack" && (
        <RackForm
          slot={s.slot}
          activeBatch={activeBatch}
          replacing={racked ? s.name : null}
          onCancel={() => setMode(null)}
          onError={setErr}
          onDone={done}
        />
      )}
      {mode === "level" && (
        <LevelForm
          s={s}
          litres={levelPreset ?? litres}
          onCancel={() => {
            setMode(null);
            setLevelPreset(null);
          }}
          onError={setErr}
          onDone={done}
        />
      )}
      {mode === "sensor" && <SensorDetails s={s} onClose={() => setMode(null)} onError={setErr} onDone={done} />}

      {mode === null && (
        <div className="batch-actions keg-actions">
          {racked && (
            <button className="secondary" onClick={() => setMode("level")}>
              Set level
            </button>
          )}
          <button className={racked ? "secondary" : "primary"} onClick={() => setMode("rack")}>
            {racked ? "Rack new keg" : "Rack a keg"}
          </button>
          {racked && (
            <FinishButton
              onConfirm={async () => {
                const { error } = await supabase
                  .from("kegs")
                  .update({ emptied_at: new Date().toISOString() })
                  .eq("id", s.keg_id);
                if (error) return setErr(error.message);
                done();
              }}
            />
          )}
          <button className="link" onClick={() => setMode("sensor")}>
            Sensor
          </button>
        </div>
      )}
    </div>
  );
}

function FinishButton({ onConfirm }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return armed ? (
    <button className="danger" onClick={onConfirm}>
      Tap again: keg finished
    </button>
  ) : (
    <button className="secondary" onClick={() => setArmed(true)}>
      Keg finished
    </button>
  );
}

function RackForm({ slot, activeBatch, replacing, onCancel, onError, onDone }) {
  const [name, setName] = useState(activeBatch?.name || "");
  const [litres, setLitres] = useState("19");
  const [capacity, setCapacity] = useState("19");
  const [link, setLink] = useState(!!activeBatch);
  const [busy, setBusy] = useState(false);
  const l = Number(litres);
  const c = Number(capacity);
  const valid = Number.isFinite(l) && Number.isFinite(c) && c > 0 && c <= 60 && l >= 0 && l <= c;

  return (
    <form
      className="batch-form keg-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        const { error } = await supabase.rpc("rack_keg", {
          p_slot: slot,
          p_name: name.trim() || "Keg",
          p_litres: l,
          p_capacity: c,
          p_batch_id: link && activeBatch ? activeBatch.id : null,
        });
        setBusy(false);
        if (error) return onError(error.message);
        onDone();
      }}
    >
      {replacing && <p className="muted small">This finishes “{replacing}”.</p>}
      <label>
        Beer
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Keg" />
      </label>
      {activeBatch && (
        <label className="check">
          <input type="checkbox" checked={link} onChange={(e) => setLink(e.target.checked)} />
          From batch “{activeBatch.name}”
        </label>
      )}
      <div className="keg-pair">
        <label>
          Litres in the keg
          <input value={litres} inputMode="decimal" onChange={(e) => setLitres(e.target.value)} aria-invalid={!valid} />
        </label>
        <label>
          Keg size (L)
          <input value={capacity} inputMode="decimal" onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>
      <p className="muted small">
        Put the keg on the plate and connect the lines; the zero is taken from the first reading 5 minutes or more
        after you save.
      </p>
      <div className="batch-actions">
        <button type="submit" className="primary" disabled={busy || !valid}>
          {busy ? "Saving…" : "Rack keg"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function LevelForm({ s, litres, onCancel, onError, onDone }) {
  const [value, setValue] = useState(litres !== null ? litres.toFixed(1) : "");
  const [recal, setRecal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const v = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(v) && v >= 0 && v <= num(s.capacity_litres);
  const sinceZero = valid ? Math.abs(v - num(s.start_litres)) : 0;

  if (result) {
    return (
      <div className="keg-form">
        <p className="small">
          {result.baseline === null
            ? "Saved. There's no recent reading, so the zero will be taken from the next one."
            : recal
              ? `Saved and recalibrated: ${Number(result.deg_per_litre).toFixed(4)}° per litre.`
              : "Saved."}
        </p>
        <button className="secondary" onClick={onDone}>
          Done
        </button>
      </div>
    );
  }

  return (
    <form
      className="batch-form keg-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        const { data, error } = await supabase.rpc("keg_set_level", {
          p_keg_id: s.keg_id,
          p_litres: v,
          p_recalibrate: recal,
        });
        setBusy(false);
        if (error) return onError(error.message);
        setResult(data);
      }}
    >
      <label>
        Litres actually in the keg now
        <input value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value)} aria-invalid={!valid} />
      </label>
      <p className="muted small">
        Tip: weigh the keg, take off the empty keg weight (about 4 kg), and divide by 1.01.
      </p>
      <label className="check">
        <input type="checkbox" checked={recal} onChange={(e) => setRecal(e.target.checked)} />
        Also recalibrate the sensitivity
      </label>
      {recal && (
        <p className={`small ${sinceZero < 3 ? "error" : "muted"}`}>
          Uses the change since the level was last set ({fmt(num(s.start_litres), 1)} L).{" "}
          {sinceZero < 3 ? "Needs at least 3 L of difference to be accurate." : ""}
        </p>
      )}
      <div className="batch-actions">
        <button type="submit" className="primary" disabled={busy || !valid || (recal && sinceZero < 3)}>
          {busy ? "Saving…" : "Save level"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SensorDetails({ s, onClose, onError, onDone }) {
  const [busy, setBusy] = useState(false);
  const setAxis = async (axis) => {
    setBusy(true);
    const { error } = await supabase.from("keg_sensors").update({ axis }).eq("device", s.device);
    setBusy(false);
    if (error) return onError(error.message);
    onDone();
  };
  return (
    <div className="keg-form small">
      <dl className="keg-dl">
        <dt>Device</dt>
        <dd>{s.device}</dd>
        <dt>Pitch / roll</dt>
        <dd>
          {fmt(num(s.pitch), 3)}° / {fmt(num(s.roll), 3)}°
        </dd>
        <dt>Sensitivity</dt>
        <dd>{fmt(num(s.deg_per_litre), 4)}° per litre</dd>
        {s.baseline_tilt !== null && (
          <>
            <dt>Zero</dt>
            <dd>
              {fmt(num(s.start_litres), 1)} L at {fmt(num(s.baseline_tilt), 3)}°
            </dd>
          </>
        )}
        {s.last_jolt !== null && (
          <>
            <dt>Last jolt</dt>
            <dd>
              {fmt(num(s.last_jolt), 1)}°/s · spread {fmt(num(s.last_spread), 3)}°
            </dd>
          </>
        )}
        <dt>Sensor temp</dt>
        <dd>{fmt(num(s.sensor_temp), 1)} °C</dd>
        <dt>Wi-Fi</dt>
        <dd>{fmt(num(s.wifi_rssi), 0)} dBm</dd>
        {s.battery_v !== null && (
          <>
            <dt>Battery</dt>
            <dd>{fmt(num(s.battery_v), 2)} V</dd>
          </>
        )}
      </dl>
      <label>
        Angle that tracks the level
        <select value={s.axis} disabled={busy} onChange={(e) => setAxis(e.target.value)}>
          <option value="pitch">Pitch</option>
          <option value="roll">Roll</option>
          <option value="combined">Combined (pitch and roll along the tip direction)</option>
        </select>
      </label>
      {s.keg_id && <p className="muted">Changing the angle clears nothing, but set the level again afterwards.</p>}
      <button className="secondary" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

const tickShort = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const tickLong = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const tipFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });

function LevelChart({ points, litres, capacity }) {
  const key = litres ? "litres" : "tilt";
  const pts = points.filter((p) => p[key] !== null);
  if (pts.length < 2) return null;
  const span = pts[pts.length - 1].t - pts[0].t;
  const tick = span > 36 * 3600 * 1000 ? (t) => tickLong.format(t) : (t) => tickShort.format(t);
  const show = (v) => (litres ? `${v.toFixed(1)} L` : `${v.toFixed(3)}°`);
  const axis = { stroke: COLORS.axis, tick: { fill: COLORS.axis, fontSize: 12 }, tickLine: false, axisLine: { stroke: COLORS.grid } };
  return (
    <div className="chart" role="img" aria-label={litres ? "Keg level over time" : "Sensor angle over time"}>
      <ResponsiveContainer width="100%" height={130}>
        <LineChart data={pts} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={COLORS.grid} vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={tick} minTickGap={40} {...axis} />
          <YAxis
            domain={litres ? [0, Math.ceil(capacity / 5) * 5] : ["auto", "auto"]}
            ticks={litres ? Array.from({ length: Math.ceil(capacity / 5) + 1 }, (_, i) => i * 5) : undefined}
            tickFormatter={(v) => (litres ? `${v}` : v.toFixed(3))}
            allowDecimals={!litres}
            width={44}
            {...axis}
          />
          <Tooltip
            cursor={{ stroke: COLORS.axis, strokeWidth: 1, strokeDasharray: "3 3" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="tip">
                  <div className="tip-time">{tipFmt.format(label)}</div>
                  <strong>{show(payload[0].value)}</strong>
                </div>
              ) : null
            }
          />
          <Line type={litres ? "stepAfter" : "linear"} dataKey={key} stroke={COLORS.gravity} strokeWidth={2} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
