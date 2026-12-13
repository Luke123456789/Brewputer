import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fetchAll, supabase } from "./supabase.js";
import { COLORS } from "./Charts.jsx";
import { COLOURS, guessColour, kegColours } from "./beerColour.js";
import { styleById, styleColour } from "./tasting.js";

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

/** keg_status for every sensor, refreshed every minute and when the app comes back to the foreground. */
export function useKegStatus() {
  const [sensors, setSensors] = useState([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const { data, error } = await supabase.from("keg_status").select("*").order("slot");
    if (error) return setError(error.message);
    setSensors(data || []);
    setError("");
    setLoaded(true);
  }, []);

  useEffect(() => {
    reload();
    const again = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", again);
    const t = setInterval(again, 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", again);
      clearInterval(t);
    };
  }, [reload]);

  return { sensors, error, loaded, reload };
}

const isStale = (s) => !s.reading_at || (Date.now() - new Date(s.reading_at).getTime()) / 60000 > STALE_MINUTES;
const LOW_PCT = 10;

/** Does anything in the keezer need a look? (drives the dot on the tab) */
export function keezerNeedsLook(sensors) {
  return sensors.some(
    (s) =>
      s.keg_id &&
      (isStale(s) ||
        s.bump_suspected ||
        s.level_rose ||
        s.moved_sideways ||
        (num(s.litres) !== null && num(s.capacity_litres) && (num(s.litres) / num(s.capacity_litres)) * 100 < LOW_PCT))
  );
}

/** Header summary, e.g. "2 kegs · 14.6 L" */
export function keezerSummary(sensors) {
  const racked = sensors.filter((s) => s.keg_id);
  if (!racked.length) return sensors.length ? "Nothing on tap" : "";
  const litres = racked.reduce((t, s) => t + (num(s.litres) ?? 0), 0);
  return `${racked.length} keg${racked.length === 1 ? "" : "s"} · ${litres.toFixed(1)} L`;
}

export default function KeezerView({ activeBatch, kegs, batches = [] }) {
  const { sensors, error, loaded, reload } = kegs;
  const [history, setHistory] = useState({}); // device -> readings
  const [histError, setHistError] = useState("");
  // Reload history when a keg is racked or the sensor list changes, and on every status refresh
  const key = sensors.map((s) => `${s.device}:${s.racked_at}:${s.reading_at}`).join("|");

  useEffect(() => {
    if (!sensors.length) return;
    let live = true;
    const since = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString();
    Promise.all(
      sensors.map((s) =>
        fetchAll(() =>
          supabase
            .from("keg_readings")
            .select("recorded_at,pitch,roll,sensor_temp")
            .eq("device", s.device)
            .gte("recorded_at", s.racked_at && s.racked_at > since ? s.racked_at : since)
            .order("recorded_at", { ascending: true })
            .order("id", { ascending: true })
        )
      )
    ).then((results) => {
      if (!live) return;
      const h = {};
      let err = "";
      results.forEach((res, i) => {
        if (res.error) err = res.error.message;
        h[sensors[i].device] = res.data || [];
      });
      setHistory(h);
      setHistError(err);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!loaded && !error) return <p className="centre muted">Loading…</p>;

  return (
    <>
      {(error || histError) && <p className="error banner">{error || histError}</p>}
      {loaded && sensors.length === 0 && (
        <section className="card">
          <p className="muted small">
            No keg sensors have reported yet. Once a tiltometer posts its first reading, its keg shows up here.
          </p>
        </section>
      )}
      {sensors.map((s) => (
        <section className="card keg" key={s.device}>
          <KegSlot
            s={s}
            readings={history[s.device] || []}
            activeBatch={activeBatch}
            styleHex={styleColour(styleById(batches.find((b) => b.id === s.batch_id)?.bjcp_style))}
            onChange={reload}
          />
        </section>
      ))}
    </>
  );
}

const hm = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

function KegSlot({ s, readings, activeBatch, styleHex, onChange }) {
  const [mode, setMode] = useState(null); // null | rack | level | sensor | colour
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

  const points = useMemo(() => {
    // Between racking / setting the level and the baseline reading, the level is what the user said it was
    const zeroAt = s.zero_at ? new Date(s.zero_at).getTime() : null;
    const baseAt = s.baseline_at ? new Date(s.baseline_at).getTime() : null;
    return readings.map((r) => {
      const t = new Date(r.recorded_at).getTime();
      const tilt = tiltOf(r, s);
      let litres = null;
      if (racked) {
        const held = zeroAt !== null && t >= zeroAt && (baseAt === null || t < baseAt);
        litres = held ? num(s.start_litres) : litresAt(s, tilt);
      }
      return { t, tilt, litres, temp: num(r.sensor_temp) };
    });
  }, [readings, s, racked]);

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
      };
    } else if (s.level_rose) {
      warning = {
        text: `The level has gone up by ${fmt(num(s.rise_litres), 1)} L. Beer doesn't come back, so the sensor has probably been knocked.`,
        reset: null,
      };
    } else if (s.moved_sideways) {
      warning = {
        text: "The sensor looks like it has shifted on the keg (it has moved sideways, which a pour doesn't do).",
        reset: null,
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
    <div>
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
              Ignore it
            </button>
          </div>
          <p className="keg-warning-note">Ignore it keeps the level at {fmt(litres, 1)} L and clears this warning.</p>
        </div>
      )}

      {racked && !settling && s.last_bumpy && (
        <p className="small muted">
          The last reading was jolted, so this is the level from {s.level_at ? hm.format(new Date(s.level_at)) : "--"}.
        </p>
      )}

      {racked && !settling && (
        <div className="keg-body">
          <button
            type="button"
            className="pint-btn"
            onClick={() => setMode(mode === "colour" ? null : "colour")}
            aria-label="Change beer colour"
            aria-expanded={mode === "colour"}
          >
            <PintGlass pct={pct === null ? null : steps * 5} stale={stale} colours={kegColours(s.colour || styleHex, s.name)} />
          </button>
          <div>
            <div className="keg-level">
              <span className="keg-litres">{fmt(litres, 1)}</span>
              <span className="muted"> of {fmt(capacity, 0)} L</span>
            </div>
            <div className="keg-pct">{pct === null ? "--" : `${steps * 5}% left`}</div>
            {litres !== null && <div className="small muted">{pintsText(litres)}</div>}
          </div>
        </div>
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
      {mode === "colour" && (
        <ColourEdit
          s={s}
          styleHex={styleHex}
          onCancel={() => setMode(null)}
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

// Nonic pint: tapers out from the base, bulge just under the rim
const GLASS = "M10 4 L54 4 C55 9 58 13 57 19 L49 96 L15 96 L7 19 C6 13 9 9 10 4 Z";
const BEER_BOTTOM = 90; // top of the thick glass base
const BEER_TOP = 15; // a full keg fills to here, leaving room for the head
const R0 = 17.6; // inside half-width at the base
const R1 = 24.6; // inside half-width at the full line

/** Height (y) of the beer for a fill percentage, by volume: the glass is a cone, so it's not linear. */
function beerLine(pct) {
  const r = Math.cbrt(R0 ** 3 + (pct / 100) * (R1 ** 3 - R0 ** 3));
  const f = (r - R0) / (R1 - R0);
  return BEER_BOTTOM - f * (BEER_BOTTOM - BEER_TOP);
}

function pintsText(litres) {
  const n = Math.floor(litres / 0.568);
  return n < 1 ? (litres > 0.05 ? "Less than a pint" : "Empty") : `About ${n} pint${n === 1 ? "" : "s"}`;
}

function PintGlass({ pct, stale, colours }) {
  const c = colours || kegColours(null, "");
  const p = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const y = beerLine(p);
  const head = p > 0 ? Math.min(6, 2 + p / 20) : 0;
  const id = useMemo(() => Math.random().toString(36).slice(2), []);
  const bubbles = [
    [24, 0.25, 1.1],
    [38, 0.55, 0.9],
    [30, 0.8, 1.3],
    [42, 0.3, 0.7],
  ];
  return (
    <svg
      className={`pint ${stale ? "pint-stale" : ""}`}
      viewBox="0 0 64 100"
      role="img"
      aria-label={pct === null ? "Level unknown" : `Pint glass about ${p}% full`}
    >
      <defs>
        <clipPath id={`in-${id}`}>
          <path d={GLASS} />
        </clipPath>
        <linearGradient id={`beer-${id}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={c.edge} />
          <stop offset="0.45" stopColor={c.shine} />
          <stop offset="1" stopColor={c.edge} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#in-${id})`}>
        <rect x="0" y="0" width="64" height="100" fill="rgba(255,255,255,0.18)" />
        {p > 0 && (
          <>
            <rect x="0" y={y} width="64" height={BEER_BOTTOM - y} fill={`url(#beer-${id})`} />
            {/* Head: bright, with a bubbly top and a shadow where it meets the beer */}
            <rect x="0" y={y - head} width="64" height={head + 0.5} fill={c.head} />
            {[4, 12, 20, 28, 36, 44, 52, 60].map((cx, i) => (
              <circle key={cx} cx={cx} cy={y - head} r={i % 2 ? 3.2 : 4} fill={c.head} />
            ))}
            <rect x="0" y={y} width="64" height="1.6" fill="rgba(120,62,8,0.45)" />
            {bubbles.map(([x, at, r], i) =>
              BEER_BOTTOM - y > 12 ? (
                <circle key={i} cx={x} cy={BEER_BOTTOM - at * (BEER_BOTTOM - y - 4)} r={r} fill="rgba(255,250,235,0.7)" />
              ) : null
            )}
          </>
        )}
        <rect x="0" y={BEER_BOTTOM} width="64" height="10" fill="rgba(17,17,17,0.12)" />
        <path d="M13 22 L18 86" stroke="rgba(255,255,255,0.7)" strokeWidth="2.5" strokeLinecap="round" />
      </g>
      <path d={GLASS} fill="none" stroke="var(--ink)" strokeWidth="2.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Swatches: "From the name" (stored as null) plus the presets. */
function ColourPicker({ name, styleHex, value, onChange }) {
  const guessed = styleHex
    ? { beer: styleHex, label: "From style" }
    : COLOURS.find((c) => c.id === guessColour(name));
  const swatch = (c, selected, label, onClick) => (
    <button
      type="button"
      key={label}
      role="radio"
      aria-checked={selected}
      className={`swatch ${selected ? "swatch-on" : ""}`}
      onClick={onClick}
      title={label}
    >
      <span className="swatch-dot" style={{ background: c.beer }} />
      <span className="swatch-label">{label}</span>
    </button>
  );
  return (
    <div className="colour-picker">
      <span className="field-label">Beer colour</span>
      <div className="swatches" role="radiogroup" aria-label="Beer colour">
        {swatch(guessed, value === null, styleHex ? "Auto (style)" : `Auto (${guessed.label.toLowerCase()})`, () => onChange(null))}
        {COLOURS.map((c) => swatch(c, value?.toLowerCase() === c.beer.toLowerCase(), c.label, () => onChange(c.beer)))}
      </div>
    </div>
  );
}

function ColourEdit({ s, styleHex, onCancel, onError, onDone }) {
  const [colour, setColour] = useState(s.colour ?? null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="batch-form keg-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const { error } = await supabase.from("kegs").update({ colour }).eq("id", s.keg_id);
        setBusy(false);
        if (error) return onError(error.message);
        onDone();
      }}
    >
      <ColourPicker name={s.name} styleHex={styleHex} value={colour} onChange={setColour} />
      <div className="batch-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save colour"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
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
  const [colour, setColour] = useState(null); // null = from the name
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
          ...(colour ? { p_colour: colour } : {}),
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
      <ColourPicker name={name} styleHex={link ? styleColour(styleById(activeBatch?.bjcp_style)) : null} value={colour} onChange={setColour} />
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
          <option value="combined">Combined (pitch + roll)</option>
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

/** Keg level (or raw angle before a keg is racked) with the sensor's own temperature on a second axis */
function LevelChart({ points, litres, capacity }) {
  const key = litres ? "litres" : "tilt";
  const pts = points.filter((p) => p[key] !== null);
  if (pts.length < 2) return null;
  const hasTemp = pts.some((p) => p.temp !== null);
  const span = pts[pts.length - 1].t - pts[0].t;
  const tick = span > 36 * 3600 * 1000 ? (t) => tickLong.format(t) : (t) => tickShort.format(t);
  const show = (v) => (litres ? `${v.toFixed(1)} L` : `${v.toFixed(3)}°`);
  const axis = { stroke: COLORS.axis, tick: { fill: COLORS.axis, fontSize: 12 }, tickLine: false, axisLine: { stroke: COLORS.grid } };
  return (
    <div className="chart" role="img" aria-label={`${litres ? "Keg level" : "Sensor angle"}${hasTemp ? " and sensor temperature" : ""} over time`}>
      {hasTemp && (
        <div className="chart-key small" aria-hidden="true">
          <span>
            <span className="key-line" style={{ background: COLORS.gravity }} /> {litres ? "Litres" : "Angle"}
          </span>
          <span>
            <span className="key-line" style={{ background: COLORS.probe }} /> Sensor °C
          </span>
        </div>
      )}
      <ResponsiveContainer width="100%" height={hasTemp ? 170 : 130}>
        <LineChart data={pts} margin={{ top: 8, right: hasTemp ? 0 : 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={COLORS.grid} vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={tick} minTickGap={40} {...axis} />
          <YAxis
            yAxisId="level"
            domain={litres ? [0, Math.ceil(capacity / 5) * 5] : ["auto", "auto"]}
            ticks={litres ? Array.from({ length: Math.ceil(capacity / 5) + 1 }, (_, i) => i * 5) : undefined}
            tickFormatter={(v) => (litres ? `${v}` : v.toFixed(3))}
            allowDecimals={!litres}
            width={44}
            {...axis}
          />
          {hasTemp && (
            <YAxis
              yAxisId="temp"
              orientation="right"
              domain={[(min) => Math.floor(min - 0.5), (max) => Math.ceil(max + 0.5)]}
              tickFormatter={(v) => `${v}°`}
              allowDecimals={false}
              width={36}
              {...axis}
              tick={{ fill: COLORS.probe, fontSize: 12 }}
            />
          )}
          <Tooltip
            cursor={{ stroke: COLORS.axis, strokeWidth: 1, strokeDasharray: "3 3" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload;
              return (
                <div className="tip">
                  <div className="tip-time">{tipFmt.format(label)}</div>
                  <div className="tip-row">
                    <span className="tip-swatch" style={{ background: COLORS.gravity }} />
                    <span>{litres ? "Level" : "Angle"}</span>
                    <strong>{show(p[key])}</strong>
                  </div>
                  {p.temp !== null && (
                    <div className="tip-row">
                      <span className="tip-swatch" style={{ background: COLORS.probe }} />
                      <span>Sensor</span>
                      <strong>{p.temp.toFixed(1)} °C</strong>
                    </div>
                  )}
                </div>
              );
            }}
          />
          {hasTemp && (
            <Line yAxisId="temp" type="monotone" dataKey="temp" stroke={COLORS.probe} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
          )}
          <Line yAxisId="level" type={litres ? "stepAfter" : "linear"} dataKey={key} stroke={COLORS.gravity} strokeWidth={2} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
