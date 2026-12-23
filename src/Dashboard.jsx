import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchAll, supabase } from "./supabase.js";
import { AngleChart, GranularityPicker, GravityChart, TempChart, bucketPoints } from "./Charts.jsx";
import ProfileEditor from "./ProfileEditor.jsx";
import Report from "./Report.jsx";
import Notes from "./Notes.jsx";
import KeezerView, { keezerNeedsLook, keezerSummary, useKegStatus } from "./Kegs.jsx";
import YeastPicker, { rangeText } from "./YeastPicker.jsx";
import { StyleCard, StylePicker } from "./Tasting.jsx";
import { styleById } from "./tasting.js";
import { cleanSteps, describeStep, validateProfile } from "./profile.js";
import TestMode from "./TestMode.jsx";
import ProfilesView, { saveNewProfile, useSavedProfiles } from "./Profiles.jsx";
import DryHopEditor from "./DryHopEditor.jsx";
import {
  cleanForBatch,
  cleanForProfile,
  describeWhen,
  dryHopNeedsAction,
  dryHopState,
  validateDryHops,
} from "./dryHops.js";

const STALE_MINUTES = 20; // the CYD posts every 5 min, so three missed posts = stale
// The Pill reports over Bluetooth every 30 min; the CYD keeps posting its last values in between,
// so a fresh row can carry old Pill data. Over 45 min since pill_data_at = a missed report.
const PILL_STALE_MINUTES = 45;

/** When the Pill was last heard, and whether its values in this reading are out of date. */
function pillStatus(reading, cydStale) {
  const at = reading?.pill_data_at ? new Date(reading.pill_data_at) : null;
  const age = at ? (Date.now() - at.getTime()) / 60000 : null;
  // If the CYD itself has gone quiet, that's the louder warning; don't double up
  return { pillAt: at, pillAge: age, pillStale: !cydStale && age !== null && age > PILL_STALE_MINUTES };
}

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

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const whenFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const clockFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
/** "10:39" today, "Fri 10:39" if older */
const clock = (d) => (Date.now() - d.getTime() < 20 * 3600 * 1000 ? clockFmt : whenFmt).format(d);

function until(date) {
  const mins = Math.round((date.getTime() - Date.now()) / 60000);
  if (mins <= 0) return "due at the next reading";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return "in " + (d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`);
}

const dayOf = (b) =>
  Math.floor(((b.ended_at ? new Date(b.ended_at) : new Date()) - new Date(b.started_at)) / 86400000) + 1;

/** Where the beer should be right now, and whether it's outside the tolerance. */
function tempStatus(batch, reading, stale) {
  const profile = Array.isArray(batch?.profile) && batch.profile.length ? batch.profile : null;
  const stepIdx = profile ? Math.min(batch.step_index || 0, profile.length - 1) : 0;
  // What the CYD was last told to aim for (includes a manual temperature), else the profile's step
  const sent = !stale && batch && reading?.batch_id === batch.id ? num(reading.target_temp) : null;
  const target = !batch || batch.ended_at ? null : sent ?? (profile ? Number(profile[stepIdx].temp) : null);
  const tol = num(batch?.temp_tolerance) ?? 1;
  // A stale Pill's beer temp is old news: judge on the probe instead
  const beerNow = pillStatus(reading, stale).pillStale ? null : num(reading?.beer_temp);
  const probeNow = num(reading?.probe_temp);
  const compareTemp = beerNow ?? probeNow;
  const off = target !== null && compareTemp !== null && !stale ? compareTemp - target : null;
  return {
    profile,
    stepIdx,
    target,
    tol,
    off,
    offTarget: off !== null && Math.abs(off) > tol,
    compareName: beerNow !== null ? "Beer" : "Probe",
  };
}

// ---------- Routing: /fermenter, /keezer, /batches, /batches/:id, /profiles, /profiles/:id ----------

const TABS = ["fermenter", "keezer", "batches", "profiles"];
const LAST_TAB = "brewputer.tab";
const MUTED_STALE = "brewputer.mutedStale"; // the last reading's time when "no data" was muted
const CHART_GRAN = "brewputer.chartGranularity";

function useGranularity() {
  const [g, setG] = useState(() => {
    try {
      return localStorage.getItem(CHART_GRAN) || "all";
    } catch {
      return "all";
    }
  });
  const set = useCallback((v) => {
    setG(v);
    try {
      localStorage.setItem(CHART_GRAN, v);
    } catch {
      /* storage unavailable: keep it for this visit only */
    }
  }, []);
  return [g, set];
}

function readMuted() {
  try {
    return localStorage.getItem(MUTED_STALE);
  } catch {
    return null;
  }
}

function parseRoute(path) {
  const [, t, id] = path.split("/");
  if (!TABS.includes(t)) return null;
  const sub = id ? decodeURIComponent(id) : null;
  return { tab: t, batchId: t === "batches" ? sub : null, profileId: t === "profiles" ? sub : null };
}

function useRoute() {
  const [route, setRoute] = useState(() => {
    const r = parseRoute(window.location.pathname);
    if (r) return r;
    // "/" (home-screen icon, sign-in link): reopen the last tab
    let last = null;
    try {
      last = localStorage.getItem(LAST_TAB);
    } catch {
      /* storage unavailable */
    }
    const tab = TABS.includes(last) ? last : "fermenter";
    window.history.replaceState(null, "", `/${tab}`);
    return { tab, batchId: null, profileId: null };
  });

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname) || { tab: "fermenter", batchId: null, profileId: null });
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LAST_TAB, route.tab);
    } catch {
      /* storage unavailable */
    }
  }, [route.tab]);

  const go = useCallback((path, { replace = false } = {}) => {
    if (path !== window.location.pathname) window.history[replace ? "replaceState" : "pushState"](null, "", path);
    setRoute(parseRoute(path));
    window.scrollTo({ top: 0 });
  }, []);

  return { ...route, go };
}

// ---------- App shell ----------

export default function Dashboard() {
  const { tab, batchId, profileId, go } = useRoute();
  // A saved profile picked on the Profiles tab, waiting to open the "Start new batch" form
  const [startWith, setStartWith] = useState(null);
  const startFromProfile = useCallback(
    (p) => {
      setStartWith(p);
      go("/fermenter");
    },
    [go]
  );
  const [batches, setBatches] = useState([]);
  const [batchesLoaded, setBatchesLoaded] = useState(false);
  const [latest, setLatest] = useState(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const kegs = useKegStatus();

  const loadBatches = useCallback(async () => {
    const { data, error } = await supabase.from("batches").select("*").order("started_at", { ascending: false });
    if (error) return setError(error.message);
    setBatches(data);
    setBatchesLoaded(true);
  }, []);

  const loadLatest = useCallback(async () => {
    const { data, error } = await supabase.from("readings").select("*").order("recorded_at", { ascending: false }).limit(1);
    if (error) return setError(error.message);
    setLatest(data?.[0] || null);
  }, []);

  const refresh = useCallback(async () => {
    setError("");
    setRefreshKey((k) => k + 1);
    await Promise.all([loadBatches(), loadLatest()]);
  }, [loadBatches, loadLatest]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Refresh when the app comes back to the foreground, and every 5 minutes while open
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", again);
    const t = setInterval(again, 5 * 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", again);
      clearInterval(t);
    };
  }, [refresh]);

  const active = batches.find((b) => !b.ended_at) || null;
  const lastSeen = latest ? new Date(latest.recorded_at) : null;
  const stale = !!lastSeen && (Date.now() - lastSeen.getTime()) / 60000 > STALE_MINUTES;
  // "No data from the CYD" can be muted until the CYD reports again; with nothing brewing it never lights the dot
  const [mutedAt, setMutedAt] = useState(readMuted);
  const muted = stale && !!latest && mutedAt === latest.recorded_at;
  const muteStale = () => {
    try {
      localStorage.setItem(MUTED_STALE, latest.recorded_at);
    } catch {
      /* storage unavailable */
    }
    setMutedAt(latest.recorded_at);
  };
  const dryHopDue = !!active && (active.dry_hops || []).some(dryHopNeedsAction);
  const fermenterDot =
    (stale && !!active && !muted) || (!!active && tempStatus(active, latest, stale).offTarget) || dryHopDue;
  const keezerDot = keezerNeedsLook(kegs.sensors);

  // A batch detail link to the running batch shows it on the Fermenter tab instead
  const detail = tab === "batches" && batchId ? batches.find((b) => String(b.id) === batchId) || null : null;
  useEffect(() => {
    if (detail && !detail.ended_at) go("/fermenter", { replace: true });
  }, [detail, go]);

  const startBatch = async (fields) => {
    const now = new Date().toISOString();
    if (active) {
      const { error } = await supabase.from("batches").update({ ended_at: now }).eq("id", active.id);
      if (error) return setError(error.message);
    }
    const { fg: _ignored, ...rest } = fields;
    const { error } = await supabase
      .from("batches")
      .insert({ ...rest, name: rest.name || "Untitled brew", started_at: now })
      .select()
      .single();
    if (error) return setError(error.message);
    refresh();
  };

  let title = "";
  let meta = "";
  let back = null;
  let body = null;

  if (tab === "fermenter") {
    if (active) {
      title = active.name;
      meta = `Day ${dayOf(active)}`;
      body = (
        <BatchView
          key={active.id}
          batch={active}
          latest={latest}
          lastSeen={lastSeen}
          stale={stale}
          muted={muted}
          onMute={muteStale}
          refreshKey={refreshKey}
          onChanged={refresh}
          onError={setError}
          onStartBatch={startBatch}
          startWith={startWith}
          clearStartWith={() => setStartWith(null)}
        />
      );
    } else {
      title = batchesLoaded ? "No current brew" : "";
      body = batchesLoaded ? (
        <IdleFermenter
          latest={latest}
          stale={stale}
          lastSeen={lastSeen}
          onStartBatch={startBatch}
          startWith={startWith}
          clearStartWith={() => setStartWith(null)}
        />
      ) : (
        <p className="centre muted">Loading…</p>
      );
    }
    if (batchesLoaded)
      body = (
        <>
          {body}
          <TestMode latest={latest} onChanged={refresh} />
        </>
      );
  } else if (tab === "profiles") {
    title = profileId === "new" ? "New profile" : profileId ? "Profile" : "Fermentation profiles";
    if (profileId)
      back = (
        <button className="link back" onClick={() => go("/profiles")}>
          ‹ All profiles
        </button>
      );
    body = <ProfilesView profileId={profileId} go={go} onStart={startFromProfile} />;
  } else if (tab === "keezer") {
    title = "Keezer";
    meta = keezerSummary(kegs.sensors);
    body = <KeezerView activeBatch={active} kegs={kegs} batches={batches} />;
  } else if (batchId) {
    back = (
      <button className="link back" onClick={() => go("/batches")}>
        ‹ All batches
      </button>
    );
    if (detail) {
      title = detail.name;
      meta = dateFmt.format(new Date(detail.started_at));
      body = (
        <BatchView
          key={detail.id}
          batch={detail}
          latest={latest}
          lastSeen={lastSeen}
          stale={stale}
          refreshKey={refreshKey}
          onChanged={refresh}
          onError={setError}
        />
      );
    } else {
      title = batchesLoaded ? "Batch not found" : "";
      body = batchesLoaded ? null : <p className="centre muted">Loading…</p>;
    }
  } else {
    title = "Batches";
    meta = batches.length ? `${batches.length} brewed` : "";
    body = <BatchList batches={batches} loaded={batchesLoaded} go={go} />;
  }

  return (
    <div className="app">
      <header className="top">
        <div className="top-row">
          {back || <h1 className="brand">Brewputer</h1>}
          <button className="link" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
        <div className="beer">
          <span className="beer-name">{title}</span>
          {meta && <span className="beer-meta">{meta}</span>}
        </div>
      </header>

      {error && <p className="error banner">{error}</p>}

      <main>{body}</main>

      <TabBar
        tab={tab}
        dots={{ fermenter: fermenterDot, keezer: keezerDot }}
        onSelect={(t) => go(`/${t}`)}
      />
    </div>
  );
}

// ---------- Tab bar ----------

const ICONS = {
  // Carboy
  fermenter: (
    <path d="M9.5 3h5M10.5 3v3.2C7.4 7.2 5.5 9.7 5.5 13v5.5A2.5 2.5 0 0 0 8 21h8a2.5 2.5 0 0 0 2.5-2.5V13c0-3.3-1.9-5.8-5-6.8V3M5.5 14h13" />
  ),
  // Pint glass
  keezer: <path d="M6 3.5h12l-1.7 16.6a1 1 0 0 1-1 .9H8.7a1 1 0 0 1-1-.9L6 3.5zM6.5 8h11" />,
  // List
  batches: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  // Stepped temperature line
  profiles: <path d="M3 17h5v-6h5v4h4V7h4M3 21h18" />,
};
const LABELS = { fermenter: "Fermenter", keezer: "Keezer", batches: "Batches", profiles: "Profiles" };

function TabBar({ tab, dots, onSelect }) {
  return (
    <nav className="tabbar" aria-label="Sections">
      {TABS.map((t) => (
        <a
          key={t}
          href={`/${t}`}
          className={`tab ${tab === t ? "tab-on" : ""}`}
          aria-current={tab === t ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            onSelect(t);
          }}
        >
          <span className="tab-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {ICONS[t]}
            </svg>
            {dots[t] && <span className="tab-dot" />}
          </span>
          <span className="tab-label">{LABELS[t]}</span>
          {dots[t] && <span className="sr-only"> (needs a look)</span>}
        </a>
      ))}
    </nav>
  );
}

// ---------- Batches tab ----------

function BatchList({ batches, loaded, go }) {
  if (!loaded) return <p className="centre muted">Loading…</p>;
  if (!batches.length)
    return (
      <section className="card">
        <p className="muted small">No batches yet. Start one from the Fermenter tab.</p>
      </section>
    );
  return (
    <section className="card">
      <ul className="batch-list">
        {batches.map((b) => (
          <li key={b.id}>
            <a
              href={b.ended_at ? `/batches/${b.id}` : "/fermenter"}
              className={`batch-item ${b.ended_at ? "" : "current"}`}
              onClick={(e) => {
                e.preventDefault();
                go(b.ended_at ? `/batches/${b.id}` : "/fermenter");
              }}
            >
              <span>
                {b.name}
                {b.summary?.abv != null && (
                  <span className="muted small batch-sub">
                    {Number(b.summary.abv).toFixed(1)}% · FG {Number(b.summary.fg).toFixed(3)}
                    {b.summary.attenuation != null && ` · ${Math.round(b.summary.attenuation)}% att.`}
                  </span>
                )}
              </span>
              <span className="muted small batch-date">
                {dateFmt.format(new Date(b.started_at))}
                {b.ended_at ? "" : " · in the fermenter"}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------- One batch: the running one (Fermenter tab) or a past one (Batches tab) ----------

function BatchView({
  batch,
  latest,
  lastSeen,
  stale,
  muted,
  onMute,
  refreshKey,
  onChanged,
  onError,
  onStartBatch,
  startWith,
  clearStartWith,
}) {
  const [readings, setReadings] = useState([]);
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const finished = !!batch.ended_at;
  useEffect(() => {
    if (startWith && onStartBatch) {
      setEditing(false);
      setEnding(false);
      setShowNew(true);
    }
  }, [startWith, onStartBatch]);
  const markDryHop = async (item, field, undo = false) => {
    const { error } = await supabase.rpc("dry_hop_mark", {
      p_batch_id: batch.id,
      p_item_id: item.id,
      p_field: field,
      p_undo: undo,
    });
    if (error) return onError(error.message);
    onChanged();
  };
  const dryHops = Array.isArray(batch.dry_hops) ? batch.dry_hops : [];

  useEffect(() => {
    let live = true;
    fetchAll(() =>
      supabase
        .from("readings")
        .select("*")
        .eq("batch_id", batch.id)
        .order("recorded_at", { ascending: true })
        .order("id", { ascending: true })
    ).then(({ data, error }) => {
        if (!live) return;
        if (error) onError(error.message);
        else setReadings(data || []);
      });
    return () => {
      live = false;
    };
  }, [batch.id, refreshKey, onError]);

  const points = useMemo(
    () =>
      readings.map((r) => ({
        t: new Date(r.recorded_at).getTime(),
        gravity: num(r.gravity),
        beer: num(r.beer_temp),
        probe: num(r.probe_temp),
        target: num(r.target_temp),
        angle: num(r.pill_angle),
      })),
    [readings]
  );

  const [granularity, setGranularity] = useGranularity();
  const chartPoints = useMemo(() => bucketPoints(points, granularity), [points, granularity]);
  const picker = <GranularityPicker value={granularity} onChange={setGranularity} />;

  const last = readings.length ? readings[readings.length - 1] : null;
  // Same rule as the database: set OG, else the highest Pill gravity in the first 12 hours
  const ogWindowEnd = new Date(batch.started_at).getTime() + 12 * 3600 * 1000;
  const earlyMax = readings.reduce((m, r) => {
    const g = num(r.gravity);
    return g !== null && new Date(r.recorded_at).getTime() <= ogWindowEnd ? Math.max(m ?? g, g) : m;
  }, null);
  const og = num(batch.og) ?? earlyMax;
  const sg = num(last?.gravity);
  const abv = og && sg && og > sg ? (og - sg) * 131.25 : null;
  const atten = og && sg && og > 1 ? ((og - sg) / (og - 1)) * 100 : null;

  // Expected FG from the yeast's attenuation range (midpoint)
  const yMin = num(batch.yeast_atten_min);
  const yMax = num(batch.yeast_atten_max) ?? yMin;
  const yMid = yMin !== null ? (yMin + yMax) / 2 : null;
  const expectedFg = og && yMid ? 1 + (og - 1) * (1 - yMid / 100) : null;

  const { profile, stepIdx, target, tol, off, offTarget, compareName } = tempStatus(batch, last, stale);
  const { pillAt, pillStale } = pillStatus(last, stale);
  const asOf = pillStale ? `as of ${clock(pillAt)}` : "";
  const style = styleById(batch.bjcp_style);
  const beerNow = num(last?.beer_temp);
  const probeNow = num(last?.probe_temp);
  const tempHint = (v) => {
    if (target === null) return "";
    if (v === null) return `Target ${target.toFixed(1)} °C`;
    const d = v - target;
    if (Math.abs(d) <= tol) return `On target (${target.toFixed(1)} °C)`;
    return `${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)} ${d > 0 ? "over" : "under"} ${target.toFixed(1)}`;
  };
  const tempTone = (v) => (target === null || v === null ? "" : Math.abs(v - target) <= tol ? "" : v > target ? "hot" : "cold");

  return (
    <>
      {batch.yeast_name && (
        <p className="yeast-line small">
          {batch.yeast_name}
          {yMin !== null && <span className="muted"> · {rangeText(yMin, yMax, "% attenuation")}</span>}
        </p>
      )}

      {!finished && (
        <>
          <StatusLine lastSeen={lastSeen} stale={stale} quiet={muted} onMute={onMute} pillAt={pillAt} />

          {pillStale && (
            <p className="status status-warn" role="alert">
              <span aria-hidden="true">⚠ </span>
              No new Pill data since {clock(pillAt)} ({ago(pillAt).replace(" ago", "")}). Gravity, ABV, attenuation and beer
              temp are from then.
            </p>
          )}

          {offTarget && (
            <p className={`alert ${off > 0 ? "alert-hot" : "alert-cold"}`} role="alert">
              <span aria-hidden="true">⚠</span> {compareName} is {Math.abs(off).toFixed(1)} °C {off > 0 ? "above" : "below"} the{" "}
              {target.toFixed(1)} °C target
            </p>
          )}

          {dryHops.filter(dryHopNeedsAction).map((d) => (
            <div key={d.id} className="alert alert-hop" role="alert">
              <span>
                <span aria-hidden="true">🌿 </span>
                {dryHopState(d) === "due" ? `Dry hop now: add ${d.what}` : `Time to take out the ${d.what}`}
              </span>
              <button className="primary" onClick={() => markDryHop(d, dryHopState(d) === "due" ? "done_at" : "removed_at")}>
                {dryHopState(d) === "due" ? "Hops added" : "Taken out"}
              </button>
            </div>
          ))}

          <section className="tiles" aria-label="Current readings">
            <Tile
              label="Gravity"
              value={fmt(sg, 3)}
              hint={asOf || (expectedFg ? `Expected FG ~${expectedFg.toFixed(3)}` : "")}
              tone={pillStale ? "stale" : ""}
            />
            <Tile label="ABV" value={fmt(abv, 1)} unit="%" hint={asOf} tone={pillStale ? "stale" : ""} />
            <Tile
              label="Beer"
              value={fmt(beerNow, 1)}
              unit="°C"
              hint={asOf || tempHint(beerNow)}
              tone={pillStale ? "stale" : tempTone(beerNow)}
            />
            <Tile label="Probe" value={fmt(probeNow, 1)} unit="°C" hint={tempHint(probeNow)} tone={tempTone(probeNow)} />
            <Tile label="OG" value={fmt(og, 3)} hint={batch.og ? "" : og ? "highest in first 12 h" : ""} />
            <Tile
              label="Attenuation"
              value={fmt(atten, 0)}
              unit="%"
              hint={asOf || (yMin !== null ? `Yeast ${rangeText(yMin, yMax, "%")}` : "")}
              tone={pillStale ? "stale" : ""}
            />
          </section>
        </>
      )}

      {points.length > 0 && picker}

      {finished && <Report batch={batch} refreshKey={refreshKey} points={points} granularity={granularity} />}

      <section className="card">
        <h2>Gravity</h2>
        <GravityChart data={chartPoints} />
      </section>

      <section className="card">
        <h2>Temperature</h2>
        <TempChart data={chartPoints} />
      </section>

      {points.some((p) => p.angle !== null) && (
        <section className="card">
          <h2>Pill angle</h2>
          <AngleChart data={chartPoints} />
        </section>
      )}

      {profile && (
        <ProfileCard
          batch={batch}
          profile={profile}
          stepIdx={stepIdx}
          og={og}
          sg={sg}
          abv={abv}
          atten={atten}
          onSkip={async () => {
            const { error } = await supabase
              .from("batches")
              .update({ step_index: stepIdx + 1, step_started_at: new Date().toISOString() })
              .eq("id", batch.id);
            if (error) return onError(error.message);
            onChanged();
          }}
        />
      )}

      {dryHops.length > 0 && (
        <DryHopCard batch={batch} items={dryHops} profile={profile} stepIdx={stepIdx} sg={sg} onMark={markDryHop} />
      )}

      {!finished && <Report batch={batch} refreshKey={refreshKey} points={points} granularity={granularity} />}

      <StyleCard style={style} og={og} fg={finished ? num(batch.fg) ?? sg : sg} abv={finished && num(batch.fg) && og ? (og - num(batch.fg)) * 131.25 : abv} fgIsFinal={finished} />

      <Notes batch={batch} style={style} refreshKey={refreshKey} />

      <section className="card">
        <h2>Batch</h2>
        {!editing && !ending && !showNew && (
          <div className="batch-actions">
            <button className="secondary" onClick={() => setEditing(true)}>
              Edit batch
            </button>
            {!finished && (
              <button className="secondary" onClick={() => setEnding(true)}>
                End batch
              </button>
            )}
          </div>
        )}
        {ending && (
          <EndBatchForm
            batch={batch}
            suggestedFg={sg}
            onCancel={() => setEnding(false)}
            onSubmit={async ({ fg, note }) => {
              const { error } = await supabase
                .from("batches")
                .update({ ended_at: new Date().toISOString(), ...(fg !== null ? { fg } : {}) })
                .eq("id", batch.id);
              if (error) return onError(error.message);
              if (note) {
                const { error: e2 } = await supabase.from("batch_notes").insert({ batch_id: batch.id, kind: "end", body: note });
                if (e2) onError(e2.message);
              }
              setEnding(false);
              onChanged();
            }}
          />
        )}
        {editing && (
          <BatchForm
            initial={batch}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (fields) => {
              const { error } = await supabase.from("batches").update(fields).eq("id", batch.id);
              if (error) return onError(error.message);
              setEditing(false);
              onChanged();
            }}
          />
        )}

        {onStartBatch &&
          !editing &&
          !ending &&
          (!showNew ? (
            <button className="primary" onClick={() => setShowNew(true)}>
              Start new batch
            </button>
          ) : (
            <>
              <p className="muted small">Starting a new batch will finish “{batch.name}”.</p>
              <BatchForm
                key={startWith?.id ?? "blank"}
                initial={newBatchInitial(startWith)}
                submitLabel="Start batch"
                onCancel={() => {
                  setShowNew(false);
                  clearStartWith?.();
                }}
                onSubmit={async (fields) => {
                  await onStartBatch(fields);
                  setShowNew(false);
                  clearStartWith?.();
                }}
              />
            </>
          ))}
      </section>

      <details className="card">
        <summary>All readings ({readings.length})</summary>
        <ReadingsTable readings={readings} />
      </details>

      {!finished && latest && (
        <p className="footer muted small">
          Pill angle {fmt(num(latest.pill_angle), 1)}° · Pill battery {fmt(num(latest.pill_battery), 0)}% · Pill signal{" "}
          {fmt(num(latest.pill_rssi), 0)} dBm · Wi-Fi {fmt(num(latest.wifi_rssi), 0)} dBm · Free memory{" "}
          {latest.free_heap ? Math.round(latest.free_heap / 1024) + "KB" : "--"}
        </p>
      )}
    </>
  );
}

/** Last CYD reading. quiet = shown grey (muted, or nothing brewing); onMute offers "Mute until it's back". */
function StatusLine({ lastSeen, stale, quiet, onMute, pillAt }) {
  const warn = stale && !quiet;
  return (
    <p className={`status ${warn ? "status-warn" : ""}`} role="status">
      {lastSeen ? (
        <>
          {warn && <span aria-hidden="true">⚠ </span>}
          {stale ? "No data from the CYD for " : "CYD "}
          {ago(lastSeen).replace(" ago", stale ? "" : " ago")}
          {pillAt && ` · Pill ${ago(pillAt)}`}
          {stale && quiet && onMute && " · muted until it's back"}
          {warn && onMute && (
            <>
              {" · "}
              <button className="link status-mute" onClick={onMute}>
                Mute until it's back
              </button>
            </>
          )}
        </>
      ) : (
        "No readings yet"
      )}
    </p>
  );
}

// ---------- Fermenter tab with nothing brewing: just the live data ----------

function IdleFermenter({ latest, stale, lastSeen, onStartBatch, startWith, clearStartWith }) {
  const [showNew, setShowNew] = useState(!!startWith);
  useEffect(() => {
    if (startWith) setShowNew(true);
  }, [startWith]);
  const r = latest || {};
  const sg = num(r.gravity);
  const angle = num(r.pill_angle);
  const { pillAt, pillStale } = pillStatus(r, stale);
  // Only flag the time once it's older than a normal report gap
  const pillHint = pillStale ? `as of ${clock(pillAt)}` : "";
  const sgHint = sg === null && angle !== null ? (angle < 20 ? "Pill not floating?" : "Out of range") : pillHint;

  return (
    <>
      <StatusLine lastSeen={lastSeen} stale={stale} quiet pillAt={pillAt} />

      <section className="tiles" aria-label="Current readings">
        <Tile label="Probe" value={fmt(num(r.probe_temp), 1)} unit="°C" />
        <Tile label="Beer (Pill)" value={fmt(num(r.beer_temp), 1)} unit="°C" hint={pillHint} />
        <Tile label="Gravity" value={fmt(sg, 3)} hint={sgHint} />
        <Tile label="Pill angle" value={fmt(angle, 1)} unit="°" />
        <Tile label="Pill battery" value={fmt(num(r.pill_battery), 0)} unit="%" />
        <Tile label="Pill signal" value={fmt(num(r.pill_rssi), 0)} unit="dBm" />
      </section>

      <section className="card idle-actions">
        {showNew ? (
          <BatchForm
            key={startWith?.id ?? "blank"}
            initial={newBatchInitial(startWith)}
            submitLabel="Start batch"
            onCancel={() => {
              setShowNew(false);
              clearStartWith();
            }}
            onSubmit={async (fields) => {
              await onStartBatch(fields);
              setShowNew(false);
              clearStartWith();
            }}
          />
        ) : (
          <button className="primary" onClick={() => setShowNew(true)}>
            Start new batch
          </button>
        )}
      </section>

      {latest && (
        <p className="footer muted small">
          Wi-Fi {fmt(num(r.wifi_rssi), 0)} dBm · Free memory {r.free_heap ? Math.round(r.free_heap / 1024) + "KB" : "--"}
        </p>
      )}
    </>
  );
}

function Tile({ label, value, unit, hint, tone }) {
  return (
    <div className={`tile ${tone ? "tile-" + tone : ""}`}>
      <div className="tile-label">{label}</div>
      <div className="tile-value">
        {value}
        {unit && value !== "--" && <span className="tile-unit">{unit}</span>}
      </div>
      {hint && <div className="tile-hint">{hint}</div>}
    </div>
  );
}

function ConfirmButton({ label, onConfirm }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return armed ? (
    <button className="danger" onClick={onConfirm}>
      Tap again to confirm
    </button>
  ) : (
    <button className="secondary" onClick={() => setArmed(true)}>
      {label}
    </button>
  );
}

/** Blank new-batch form, or one filled from a saved profile. */
function newBatchInitial(p) {
  if (!p) return { name: "", og: null, profile: null, dry_hops: null, temp_tolerance: 1, profile_id: null };
  return {
    name: "",
    og: null,
    profile: p.steps,
    dry_hops: cleanForProfile(p.dry_hops),
    temp_tolerance: Number(p.temp_tolerance ?? 1),
    profile_id: p.id,
  };
}

function BatchForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [name, setName] = useState(initial.name || "");
  const [og, setOg] = useState(initial.og ? Number(initial.og).toFixed(3) : "");
  const [steps, setSteps] = useState(Array.isArray(initial.profile) ? initial.profile : []);
  const [dryHops, setDryHops] = useState(Array.isArray(initial.dry_hops) ? initial.dry_hops : []);
  const [profileId, setProfileId] = useState(initial.profile_id ?? null);
  const [showProfile, setShowProfile] = useState(
    (Array.isArray(initial.profile) && initial.profile.length > 0) || (Array.isArray(initial.dry_hops) && initial.dry_hops.length > 0)
  );
  const saved = useSavedProfiles();
  const [saveAs, setSaveAs] = useState(null); // null = closed, string = name being typed
  const [saveMsg, setSaveMsg] = useState("");
  const isNew = !initial.id;
  const [tolerance, setTolerance] = useState(String(initial.temp_tolerance ?? 1));
  const [yeast, setYeast] = useState({
    yeast_id: initial.yeast_id ?? null,
    yeast_name: initial.yeast_name ?? null,
    yeast_atten_min: initial.yeast_atten_min != null ? Number(initial.yeast_atten_min) : null,
    yeast_atten_max: initial.yeast_atten_max != null ? Number(initial.yeast_atten_max) : null,
  });
  const [fg, setFg] = useState(initial.fg ? Number(initial.fg).toFixed(3) : "");
  const [bjcpStyle, setBjcpStyle] = useState(initial.bjcp_style ?? null);
  const fgNum = fg.trim() === "" ? null : Number(fg);
  const fgValid = fgNum === null || (fgNum >= 0.98 && fgNum < 1.15);
  const [busy, setBusy] = useState(false);
  const ogNum = og.trim() === "" ? null : Number(og);
  const ogValid = ogNum === null || (ogNum >= 1 && ogNum < 1.2);
  const tolNum = Number(tolerance);
  const tolValid = Number.isFinite(tolNum) && tolNum >= 0.2 && tolNum <= 5;
  const profileErrors = showProfile
    ? [...(steps.length ? validateProfile(steps) : []), ...validateDryHops(dryHops, steps.length)]
    : [];

  const pickSaved = (id) => {
    const p = saved.profiles.find((x) => String(x.id) === id);
    if (!p) return setProfileId(null);
    setProfileId(p.id);
    setSteps(p.steps);
    setDryHops(cleanForProfile(p.dry_hops));
    setTolerance(String(p.temp_tolerance ?? 1));
  };

  async function saveAsProfile() {
    try {
      const p = await saveNewProfile({ name: saveAs, steps, dry_hops: dryHops, temp_tolerance: tolNum });
      await saved.reload();
      setProfileId(p.id);
      setSaveAs(null);
      setSaveMsg(`Saved as “${p.name}”.`);
    } catch (e) {
      setSaveMsg(e.message);
    }
  }
  const valid = ogValid && fgValid && tolValid && profileErrors.length === 0;

  return (
    <form
      className="batch-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        setBusy(true);
        const profile = showProfile && steps.length ? cleanSteps(steps) : null;
        const dry_hops = showProfile && dryHops.length ? cleanForBatch(dryHops) : null;
        await onSubmit({
          name: name.trim(),
          og: ogNum,
          profile,
          dry_hops,
          profile_id: showProfile ? profileId : null,
          temp_tolerance: tolNum,
          bjcp_style: bjcpStyle,
          ...yeast,
          ...(initial.ended_at ? { fg: fgNum } : {}),
        });
        setBusy(false);
      }}
    >
      <label>
        Beer name
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Untitled brew" />
      </label>
      <label>
        Original gravity
        <input
          value={og}
          inputMode="decimal"
          placeholder="e.g. 1.052"
          onChange={(e) => setOg(e.target.value)}
          aria-invalid={!ogValid}
        />
        <span className="field-hint">Leave blank to use the Pill's highest reading in the first 12 h</span>
      </label>
      {!ogValid && <p className="error small">OG should be between 1.000 and 1.200</p>}
      {initial.ended_at && (
        <label>
          Final gravity
          <input
            value={fg}
            inputMode="decimal"
            placeholder="e.g. 1.010"
            onChange={(e) => setFg(e.target.value)}
            aria-invalid={!fgValid}
          />
          <span className="field-hint">Leave blank to use the Pill's lowest 2-hour average</span>
        </label>
      )}
      {!fgValid && <p className="error small">FG should be between 0.980 and 1.150</p>}
      <StylePicker value={bjcpStyle} onChange={setBjcpStyle} />
      <YeastPicker value={yeast} onChange={setYeast} />

      {!showProfile ? (
        <button type="button" className="secondary" onClick={() => setShowProfile(true)}>
          Add fermentation profile (optional)
        </button>
      ) : (
        <fieldset className="profile-fieldset">
          <legend>Fermentation profile</legend>
          {isNew && saved.profiles.length > 0 && (
            <label>
              Start from a saved profile
              <select value={profileId ?? ""} onChange={(e) => pickSaved(e.target.value)}>
                <option value="">— Build one here —</option>
                {saved.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ProfileEditor steps={steps} onChange={setSteps} />
          <h3 className="sub-legend">Dry hops</h3>
          <DryHopEditor items={dryHops} onChange={setDryHops} stepCount={steps.length} />
          <label>
            Warn when the beer is more than ± this many °C from target
            <input
              value={tolerance}
              inputMode="decimal"
              onChange={(e) => setTolerance(e.target.value)}
              aria-invalid={!tolValid}
            />
          </label>
          {!tolValid && <p className="error small">Use 0.2 to 5 °C</p>}
          {profileErrors.length > 0 && (
            <ul className="error small problems">
              {profileErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {steps.length > 0 &&
            profileErrors.length === 0 &&
            (saveAs === null ? (
              <button type="button" className="link" onClick={() => setSaveAs(name.trim())}>
                Save this as a new profile
              </button>
            ) : (
              <div className="save-as">
                <label>
                  Profile name
                  <input value={saveAs} maxLength={60} onChange={(e) => setSaveAs(e.target.value)} />
                </label>
                <div className="batch-actions">
                  <button type="button" className="secondary" disabled={!saveAs.trim()} onClick={saveAsProfile}>
                    Save profile
                  </button>
                  <button type="button" className="link" onClick={() => setSaveAs(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ))}
          {saveMsg && <p className="muted small">{saveMsg}</p>}
        </fieldset>
      )}

      <div className="batch-actions">
        <button type="submit" className="primary" disabled={busy || !valid}>
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const rowTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function ReadingsTable({ readings }) {
  if (!readings.length) return <p className="muted small">No readings for this batch yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>SG</th>
            <th>Beer °C</th>
            <th>Probe °C</th>
            <th>Angle</th>
          </tr>
        </thead>
        <tbody>
          {[...readings].reverse().map((r) => (
            <tr key={r.id}>
              <td>{rowTime.format(new Date(r.recorded_at))}</td>
              <td>{fmt(num(r.gravity), 3)}</td>
              <td>{fmt(num(r.beer_temp), 1)}</td>
              <td>{fmt(num(r.probe_temp), 1)}</td>
              <td>{fmt(num(r.pill_angle), 1)}°</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProfileCard({ batch, profile, stepIdx, og, sg, abv, atten, onSkip }) {
  const finished = !!batch.ended_at;
  const stepStart = new Date(batch.step_started_at || batch.started_at);
  const current = profile[stepIdx];
  const lastIdx = profile.length - 1;

  // Expected start of each upcoming step, while the chain from now is all day-based
  const eta = [];
  let t = stepStart.getTime();
  let known = true;
  for (let i = stepIdx; i < profile.length; i++) {
    eta[i] = known ? new Date(t) : null;
    if (profile[i].until === "days") t += profile[i].value * 86400000;
    else known = false;
  }

  let progress = "";
  if (!finished) {
    if (stepIdx === lastIdx) {
      if (current.until === "days") {
        const end = new Date(stepStart.getTime() + current.value * 86400000);
        progress =
          Date.now() >= end.getTime()
            ? "Profile complete, holding until you end the batch"
            : `Last step: finishes ${whenFmt.format(end)}, then holds`;
      } else {
        progress = "Last step: holds until you end the batch";
      }
    } else if (current.until === "days") {
      const end = new Date(stepStart.getTime() + current.value * 86400000);
      progress = `Next step ${whenFmt.format(end)} (${until(end)})`;
    } else if (current.until === "gravity") {
      progress = `SG ${sg !== null ? sg.toFixed(3) : "--"}, moving on at ${Number(current.value).toFixed(3)}`;
    } else if (current.until === "abv") {
      progress = `ABV ${abv !== null ? abv.toFixed(1) : "--"}%, moving on at ${current.value}%`;
    } else if (current.until === "attenuation") {
      progress = `Attenuation ${atten !== null ? atten.toFixed(0) : "--"}%, moving on at ${current.value}%`;
    }
  }

  return (
    <section className="card">
      <h2>
        Profile{!finished && ` · step ${stepIdx + 1} of ${profile.length}`}
      </h2>
      {!finished && <p className="progress">{progress}</p>}
      <ol className="steps">
        {profile.map((st, i) => {
          const state = finished || i < stepIdx ? "done" : i === stepIdx ? "now" : "next";
          return (
            <li key={i} className={`step step-${state}`}>
              <span className="step-mark" aria-hidden="true">
                {state === "done" ? "✓" : i + 1}
              </span>
              <span className="step-text">
                <strong>{describeStep(st, i === lastIdx)}</strong>
                {st.label && <span className="muted"> · {st.label}</span>}
                {state === "now" && <span className="sr-only"> (current step)</span>}
                {state === "next" && eta[i] && <span className="muted small step-eta">from {dayFmt.format(eta[i])}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {!finished && stepIdx < lastIdx && (
        <div className="batch-actions">
          <ConfirmButton label="Skip to next step" onConfirm={onSkip} />
        </div>
      )}
      {og === null && profile.some((st) => st.until === "abv" || st.until === "attenuation") && (
        <p className="muted small">ABV and attenuation steps need an OG: set one, or it's taken from the Pill's highest reading in the first 12 hours.</p>
      )}
    </section>
  );
}

/** Expected start of each step from the current one on, while the chain is all day-based. */
function stepEtas(batch, profile, stepIdx) {
  const eta = [];
  let t = new Date(batch.step_started_at || batch.started_at).getTime();
  let known = true;
  for (let i = stepIdx; i < profile.length; i++) {
    eta[i] = known ? new Date(t) : null;
    if (profile[i].until === "days") t += profile[i].value * 86400000;
    else known = false;
  }
  return eta;
}

function DryHopCard({ batch, items, profile, stepIdx, sg, onMark }) {
  const finished = !!batch.ended_at;
  const etas = profile ? stepEtas(batch, profile, stepIdx) : [];
  const at = (iso) => whenFmt.format(new Date(iso));

  const waitingText = (d) => {
    if (d.when === "day") {
      const due = new Date(new Date(batch.started_at).getTime() + d.value * 86400000);
      return `${dayFmt.format(due)} ${clockFmt.format(due)} (${until(due)})`;
    }
    if (d.when === "step") {
      const eta = etas[d.value - 1];
      if (d.value - 1 <= stepIdx) return "due at the next check";
      return eta ? `${dayFmt.format(eta)} ${clockFmt.format(eta)} (${until(eta)})` : `when step ${d.value} starts`;
    }
    return `SG now ${sg !== null ? sg.toFixed(3) : "--"}`;
  };

  return (
    <section className="card">
      <h2>Dry hops</h2>
      <ul className="dryhops">
        {items.map((d) => {
          const state = dryHopState(d);
          const outDue =
            d.done_at && d.remove_after_days ? new Date(new Date(d.done_at).getTime() + d.remove_after_days * 86400000) : null;
          return (
            <li key={d.id} className={`dryhop dryhop-${state}`}>
              <div>
                <strong>{d.what}</strong> <span className="muted">{describeWhen(d)}</span>
              </div>
              <div className="small">
                {state === "waiting" && (finished ? "Not added" : `Due ${waitingText(d)}`)}
                {state === "due" && <strong>Due now (since {at(d.due_at)})</strong>}
                {(state === "in" || state === "remove" || state === "removed") && `Added ${at(d.done_at)}`}
                {state === "in" && outDue && !finished && ` · take out ${dayFmt.format(outDue)} (${until(outDue)})`}
                {state === "remove" && <strong> · time to take them out</strong>}
                {state === "removed" && ` · taken out ${at(d.removed_at)}`}
              </div>
              {!finished && (
                <div className="batch-actions">
                  {(state === "waiting" || state === "due") && (
                    <button className={state === "due" ? "primary" : "link"} onClick={() => onMark(d, "done_at")}>
                      {state === "due" ? "Hops added" : "Added early? Mark as added"}
                    </button>
                  )}
                  {(state === "in" || state === "remove") && d.remove_after_days && (
                    <button className={state === "remove" ? "primary" : "link"} onClick={() => onMark(d, "removed_at")}>
                      Taken out
                    </button>
                  )}
                  {state !== "waiting" && state !== "due" && (
                    <button className="link" onClick={() => onMark(d, state === "removed" ? "removed_at" : "done_at", true)}>
                      Undo
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function EndBatchForm({ batch, suggestedFg, onSubmit, onCancel }) {
  const [fg, setFg] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fgNum = fg.trim() === "" ? null : Number(fg);
  const fgValid = fgNum === null || (fgNum >= 0.98 && fgNum < 1.15);
  return (
    <form
      className="batch-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!fgValid) return;
        setBusy(true);
        await onSubmit({ fg: fgNum, note: note.trim() });
        setBusy(false);
      }}
    >
      <p className="small">
        End <strong>{batch.name}</strong>? Readings stop being added to it, and its report is saved.
      </p>
      <label>
        Final gravity (optional)
        <input
          value={fg}
          inputMode="decimal"
          placeholder={suggestedFg ? `Pill now ${suggestedFg.toFixed(3)}` : "e.g. 1.010"}
          onChange={(e) => setFg(e.target.value)}
          aria-invalid={!fgValid}
        />
        <span className="field-hint">Leave blank to use the Pill's lowest 2-hour average</span>
      </label>
      {!fgValid && <p className="error small">FG should be between 0.980 and 1.150</p>}
      <label>
        Closing notes (optional)
        <textarea
          rows={3}
          value={note}
          maxLength={5000}
          onChange={(e) => setNote(e.target.value)}
          placeholder="How did it go? Anything to change next time?"
        />
      </label>
      <div className="batch-actions">
        <button type="submit" className="danger" disabled={busy || !fgValid}>
          {busy ? "Ending…" : "End batch"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
