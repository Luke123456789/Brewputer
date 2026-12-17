import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

// Colours validated against the sepia surface (#EAE0CB) for lightness, chroma,
// colour-blind separation and contrast. Text never uses series colours.
export const COLORS = {
  gravity: "#111111",
  beer: "#A4521B",
  probe: "#1A6E9A",
  target: "#111111", // dashed, so it's told apart by line style as well as colour
  grid: "#CDBFA3",
  on: "#6B7F4F",
  hot: "#9B2C1F",
  cold: "#155A80",
  axis: "#60584C",
};

const tickFmtShort = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const tickFmtLong = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const tipFmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function timeTicker(data) {
  if (data.length < 2) return (t) => tickFmtShort.format(t);
  const span = data[data.length - 1].t - data[0].t;
  return span > 36 * 3600 * 1000 ? (t) => tickFmtLong.format(t) : (t) => tickFmtShort.format(t);
}

// Chart granularity. Readings in each bucket are averaged; the target takes the bucket's last value
// (it's a step, so averaging would invent targets that never existed). Buckets line up with local
// clock hours / midnight, so "6 hourly" means 00:00, 06:00, 12:00, 18:00.
export const GRANULARITIES = [
  { id: "all", label: "All", hours: 0 },
  { id: "1h", label: "1 h", hours: 1 },
  { id: "2h", label: "2 h", hours: 2 },
  { id: "6h", label: "6 h", hours: 6 },
  { id: "12h", label: "12 h", hours: 12 },
  { id: "1d", label: "Day", hours: 24 },
];

const AVG_KEYS = ["gravity", "beer", "probe", "angle"];

function bucketStart(t, hours) {
  const d = new Date(t);
  d.setMinutes(0, 0, 0);
  d.setHours(hours >= 24 ? 0 : Math.floor(d.getHours() / hours) * hours);
  return d.getTime();
}

export function bucketPoints(points, granularity, keys = AVG_KEYS) {
  const g = GRANULARITIES.find((x) => x.id === granularity);
  if (!g || !g.hours) return points;
  const out = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const p = { t: cur.t, target: cur.target, n: cur.n };
    for (const k of keys) p[k] = cur.c[k] ? cur.s[k] / cur.c[k] : null;
    out.push(p);
  };
  for (const pt of points) {
    const b = bucketStart(pt.t, g.hours);
    if (!cur || cur.t !== b) {
      flush();
      cur = { t: b, n: 0, target: null, s: {}, c: {} };
    }
    cur.n++;
    if (pt.target !== null) cur.target = pt.target;
    for (const k of keys) {
      if (pt[k] !== null && pt[k] !== undefined) {
        cur.s[k] = (cur.s[k] || 0) + pt[k];
        cur.c[k] = (cur.c[k] || 0) + 1;
      }
    }
  }
  flush();
  return out;
}

export function GranularityPicker({ value, onChange }) {
  return (
    <div className="granularity" role="radiogroup" aria-label="Chart detail">
      <span className="muted small">Show</span>
      <div className="chips">
        {GRANULARITIES.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={value === g.id}
            className={`chip ${value === g.id ? "chip-on" : ""}`}
            onClick={() => onChange(g.id)}
            title={g.hours ? `Average of each ${g.hours >= 24 ? "day" : g.hours === 1 ? "hour" : `${g.hours} hours`}` : "Every reading"}
          >
            {g.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// Dots help once a line has few points (coarse buckets); on dense data they're clutter
const dotFor = (n) => (n < 3 ? { r: 4 } : n <= 40 ? { r: 2.5, strokeWidth: 0 } : false);

function Empty() {
  return <div className="chart-empty muted small">No readings yet for this batch.</div>;
}

function TipBox({ active, payload, label, rows }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="tip">
      <div className="tip-time">
        {tipFmt.format(label)}
        {p.n > 1 && <span className="muted"> · avg of {p.n}</span>}
      </div>
      {rows.map((r) =>
        p[r.key] === null || p[r.key] === undefined ? null : (
          <div className="tip-row" key={r.key}>
            {r.color && <span className="tip-swatch" style={{ background: r.color }} />}
            <span>{r.name}</span>
            <strong>{r.format(p[r.key])}</strong>
          </div>
        )
      )}
    </div>
  );
}

const axisProps = {
  stroke: COLORS.axis,
  tick: { fill: COLORS.axis, fontSize: 12 },
  tickLine: false,
  axisLine: { stroke: COLORS.grid },
};

const cursor = { stroke: COLORS.axis, strokeWidth: 1, strokeDasharray: "3 3" };

export function GravityChart({ data }) {
  const pts = data.filter((d) => d.gravity !== null);
  if (!pts.length) return <Empty />;
  const fmtTick = timeTicker(pts);
  const g = pts.map((d) => d.gravity);
  const lo = Math.min(...g), hi = Math.max(...g);
  const step = hi - lo > 0.03 ? 0.01 : hi - lo > 0.012 ? 0.005 : 0.002;
  const yMin = Math.floor((lo - step / 4) / step) * step;
  const yMax = Math.ceil((hi + step / 4) / step) * step;
  const ticks = [];
  for (let v = yMin; v <= yMax + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return (
    <div className="chart" role="img" aria-label="Gravity over time">
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={pts} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={COLORS.grid} strokeDasharray="0" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={fmtTick}
            minTickGap={40}
            {...axisProps}
          />
          <YAxis
            domain={[ticks[0], ticks[ticks.length - 1]]}
            ticks={ticks}
            tickFormatter={(v) => v.toFixed(3)}
            width={52}
            {...axisProps}
          />
          <Tooltip
            cursor={cursor}
            content={<TipBox rows={[{ key: "gravity", name: "Gravity", format: (v) => v.toFixed(3) }]} />}
          />
          <Line
            type="monotone"
            dataKey="gravity"
            stroke={COLORS.gravity}
            strokeWidth={2}
            dot={dotFor(pts.length)}
            activeDot={{ r: 5, stroke: "#EAE0CB", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// Direct label at the end of a line, so identity isn't carried by colour alone
const endLabel = (name, count, above) =>
  function EndLabel({ x, y, index }) {
    if (index !== count - 1) return null;
    return (
      <text x={x - 6} y={above ? y - 10 : y + 18} textAnchor="end" fill="#111111" fontSize={12} fontWeight={600}>
        {name}
      </text>
    );
  };

export function TempChart({ data }) {
  const pts = data.filter((d) => d.beer !== null || d.probe !== null || d.target !== null);
  const hasTarget = pts.some((d) => d.target !== null);
  if (!pts.length) return <Empty />;
  const fmtTick = timeTicker(pts);
  const lastP = pts[pts.length - 1];
  const beerAbove = (lastP.beer ?? -Infinity) >= (lastP.probe ?? -Infinity);
  return (
    <div className="chart" role="img" aria-label="Beer and probe temperature over time">
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={pts} margin={{ top: 20, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={COLORS.grid} vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={fmtTick}
            minTickGap={40}
            {...axisProps}
          />
          <YAxis
            domain={[(min) => Math.floor(min - 1), (max) => Math.ceil(max + 1)]}
            tickFormatter={(v) => `${v}°`}
            width={40}
            {...axisProps}
          />
          <Tooltip
            cursor={cursor}
            content={
              <TipBox
                rows={[
                  { key: "beer", name: "Beer (Pill)", color: COLORS.beer, format: (v) => `${v.toFixed(1)} °C` },
                  { key: "probe", name: "Probe", color: COLORS.probe, format: (v) => `${v.toFixed(1)} °C` },
                  { key: "target", name: "Target", color: COLORS.target, format: (v) => `${v.toFixed(1)} °C` },
                ]}
              />
            }
          />
          <Legend
            verticalAlign="top"
            align="left"
            height={28}
            iconType="plainline"
            payload={[
              { value: "Beer (Pill)", type: "plainline", color: COLORS.beer, payload: { strokeDasharray: "0" } },
              { value: "Probe", type: "plainline", color: COLORS.probe, payload: { strokeDasharray: "0" } },
              ...(hasTarget
                ? [{ value: "Target", type: "plainline", color: COLORS.target, payload: { strokeDasharray: "6 4" } }]
                : []),
            ]}
            wrapperStyle={{ fontSize: 13, color: "#111111" }}
            formatter={(v) => <span style={{ color: "#111111" }}>{v}</span>}
          />
          <Line
            name="Beer (Pill)"
            type="monotone"
            dataKey="beer"
            stroke={COLORS.beer}
            strokeWidth={2}
            dot={dotFor(pts.length)}
            activeDot={{ r: 5, stroke: "#EAE0CB", strokeWidth: 2 }}
            label={pts.length > 2 ? endLabel("Beer", pts.length, beerAbove) : false}
            connectNulls={false}
            isAnimationActive={false}
          />
          <Line
            name="Probe"
            type="monotone"
            dataKey="probe"
            stroke={COLORS.probe}
            strokeWidth={2}
            dot={dotFor(pts.length)}
            activeDot={{ r: 5, stroke: "#EAE0CB", strokeWidth: 2 }}
            label={pts.length > 2 ? endLabel("Probe", pts.length, !beerAbove) : false}
            connectNulls={false}
            isAnimationActive={false}
          />
          {hasTarget && (
            <Line
              name="Target"
              type="stepAfter"
              dataKey="target"
              stroke={COLORS.target}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              dot={false}
              activeDot={false}
              connectNulls
              isAnimationActive={false}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function AngleChart({ data }) {
  const pts = data.filter((d) => d.angle !== null);
  if (!pts.length) return <Empty />;
  const fmtTick = timeTicker(pts);
  return (
    <div className="chart" role="img" aria-label="Pill angle over time">
      <ResponsiveContainer width="100%" height={160}>
        <LineChart data={pts} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={COLORS.grid} vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={fmtTick}
            minTickGap={40}
            {...axisProps}
          />
          <YAxis
            domain={[(min) => Math.floor(min - 2), (max) => Math.ceil(max + 2)]}
            tickFormatter={(v) => `${v}°`}
            width={40}
            {...axisProps}
          />
          <Tooltip
            cursor={cursor}
            content={<TipBox rows={[{ key: "angle", name: "Angle", format: (v) => `${v.toFixed(1)}°` }]} />}
          />
          <Line
            type="monotone"
            dataKey="angle"
            stroke={COLORS.gravity}
            strokeWidth={2}
            dot={dotFor(pts.length)}
            activeDot={{ r: 5, stroke: "#EAE0CB", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * How far the beer was from target over time. Same rule as batch_report:
 * beer (Pill) temp, else probe, minus that reading's target. Green band = ± tolerance.
 */
export function TargetChart({ data, tolerance, granularity = "all" }) {
  const tol = Number(tolerance) || 0;
  // Work out each reading's deviation first, then average, so a target step mid-bucket doesn't skew it
  const raw = data
    .map((d) => {
      const temp = d.beer ?? d.probe;
      return temp === null || d.target === null ? null : { t: d.t, dev: temp - d.target, target: d.target };
    })
    .filter(Boolean);
  const pts = bucketPoints(raw, granularity, ["dev"]).map((p) => ({ ...p, dev: Math.round(p.dev * 100) / 100 }));
  if (!pts.length) return <div className="chart-empty muted small">No readings with a target yet.</div>;
  const fmtTick = timeTicker(pts);
  const devs = pts.map((p) => p.dev);
  const lo = Math.min(...devs), hi = Math.max(...devs);
  // Symmetric axis that always shows the tolerance band with some room either side
  const lim = Math.max(Math.ceil(Math.max(Math.abs(lo), Math.abs(hi), tol + 0.5)), 1);

  // Colour the line by state: the gradient spans the line's own min–max, so split it at ±tol
  const at = (v) => Math.min(1, Math.max(0, (hi - v) / (hi - lo)));
  const flat = hi === lo;
  const flatColour = lo > tol ? COLORS.hot : lo < -tol ? COLORS.cold : COLORS.on;
  const gradId = "devGrad";
  const tipState = (v) => (v > tol ? "above" : v < -tol ? "below" : "on target");

  return (
    <div className="chart" role="img" aria-label="Difference from target temperature over time">
      <ResponsiveContainer width="100%" height={200}>
        <LineChart data={pts} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          {!flat && (
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset={0} stopColor={COLORS.hot} />
                <stop offset={at(tol)} stopColor={COLORS.hot} />
                <stop offset={at(tol)} stopColor={COLORS.on} />
                <stop offset={at(-tol)} stopColor={COLORS.on} />
                <stop offset={at(-tol)} stopColor={COLORS.cold} />
                <stop offset={1} stopColor={COLORS.cold} />
              </linearGradient>
            </defs>
          )}
          <CartesianGrid stroke={COLORS.grid} vertical={false} />
          <ReferenceArea y1={-tol} y2={tol} fill={COLORS.on} fillOpacity={0.15} stroke="none" ifOverflow="hidden" />
          <ReferenceLine y={0} stroke={COLORS.axis} strokeDasharray="6 4" />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={fmtTick}
            minTickGap={40}
            {...axisProps}
          />
          <YAxis
            domain={[-lim, lim]}
            allowDataOverflow
            tickFormatter={(v) => `${v > 0 ? "+" : ""}${v}°`}
            width={44}
            {...axisProps}
          />
          <Tooltip
            cursor={cursor}
            content={
              <TipBox
                rows={[
                  {
                    key: "dev",
                    name: "Off target",
                    format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} °C (${tipState(v)})`,
                  },
                  { key: "target", name: "Target", format: (v) => `${v.toFixed(1)} °C` },
                ]}
              />
            }
          />
          <Line
            type="monotone"
            dataKey="dev"
            stroke={flat ? flatColour : `url(#${gradId})`}
            strokeWidth={2}
            dot={dotFor(pts.length) && { ...dotFor(pts.length), fill: flat ? flatColour : COLORS.axis }}
            activeDot={{ r: 5, stroke: "#EAE0CB", strokeWidth: 2, fill: COLORS.axis }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
