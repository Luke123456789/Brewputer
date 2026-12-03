import { useMemo, useState } from "react";
import { PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Legend } from "recharts";
import { AGAIN, FAULTS, SCALES, STYLES, TAGS, hasRatings, matchStyle, sentenceCase, styleById } from "./tasting.js";

const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

/** One scale: label, five tap points between two opposites, with the style's band shaded behind. */
export function Scale({ scale, value, band, onChange }) {
  const readOnly = !onChange;
  const outside = value && band && (value < band[0] || value > band[1]);
  return (
    <div className={`scale ${readOnly ? "scale-ro" : ""}`}>
      <div className="scale-label">
        {scale.label}
        {readOnly && !value && <span className="muted"> · not rated</span>}
      </div>
      <div className="scale-track" role={readOnly ? "img" : "radiogroup"} aria-label={`${scale.label}: ${scale.lo} to ${scale.hi}${value ? `, ${value} of 5` : ""}${band ? `, style ${band[0]} to ${band[1]}` : ""}`}>
        {band && <span className="scale-band" style={{ gridColumn: `${band[0]} / ${band[1] + 1}` }} aria-hidden="true" />}
        {[1, 2, 3, 4, 5].map((n) =>
          readOnly ? (
            <span key={n} className={`scale-dot ${value === n ? (outside ? "dot-off" : "dot-on") : ""}`} style={{ gridColumn: n }} />
          ) : (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={value === n}
              aria-label={`${n}${n === 1 ? ` (${scale.lo})` : n === 5 ? ` (${scale.hi})` : ""}`}
              className={`scale-dot ${value === n ? (outside ? "dot-off" : "dot-on") : ""}`}
              style={{ gridColumn: n }}
              onClick={() => onChange(value === n ? null : n)}
            />
          )
        )}
      </div>
      <div className="scale-ends" aria-hidden="true">
        <span>{scale.lo}</span>
        <span>{scale.hi}</span>
      </div>
    </div>
  );
}

function Chips({ items, selected, onToggle, tone }) {
  return (
    <div className="chips">
      {items.map((it) => {
        const id = typeof it === "string" ? it : it.id;
        const on = selected.includes(id);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            className={`chip ${on ? (tone === "fault" ? "chip-fault" : "chip-on") : ""}`}
            onClick={() => onToggle(id)}
            title={it.hint}
          >
            {typeof it === "string" ? it : it.label}
            {it.hint && <span className="chip-hint"> · {it.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Stars({ value, onChange }) {
  return (
    <div className="stars" role={onChange ? "radiogroup" : "img"} aria-label={`Overall ${value || 0} of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) =>
        onChange ? (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
            className={`star ${value >= n ? "star-on" : ""}`}
            onClick={() => onChange(value === n ? null : n)}
          >
            ★
          </button>
        ) : (
          <span key={n} className={`star ${value >= n ? "star-on" : ""}`} aria-hidden="true">
            ★
          </span>
        )
      )}
    </div>
  );
}

const toggle = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** The tasting part of the note form. value: { scores, tags, faults, stars, again } */
export function TastingFields({ value, onChange, style }) {
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <div className="tasting-fields">
      {style ? (
        <p className="small muted tasting-style-note">
          Shaded bands show where a <strong>{style.name}</strong> should sit (from the BJCP 2021 guidelines).
        </p>
      ) : (
        <p className="small muted tasting-style-note">Set a BJCP style on the batch to compare against it.</p>
      )}
      <fieldset className="tasting-group">
        <legend>Look</legend>
        {SCALES.slice(0, 2).map((sc) => (
          <Scale key={sc.id} scale={sc} value={value.scores[sc.id] || null} band={style?.bands[sc.id]} onChange={(v) => set({ scores: withScore(value.scores, sc.id, v) })} />
        ))}
      </fieldset>
      <fieldset className="tasting-group">
        <legend>Taste</legend>
        {[SCALES[2], SCALES[5], SCALES[6], SCALES[7], SCALES[8]].map((sc) => (
          <Scale key={sc.id} scale={sc} value={value.scores[sc.id] || null} band={style?.bands[sc.id]} onChange={(v) => set({ scores: withScore(value.scores, sc.id, v) })} />
        ))}
      </fieldset>
      <fieldset className="tasting-group">
        <legend>Mouthfeel</legend>
        {[SCALES[3], SCALES[4], SCALES[9]].map((sc) => (
          <Scale key={sc.id} scale={sc} value={value.scores[sc.id] || null} band={style?.bands[sc.id]} onChange={(v) => set({ scores: withScore(value.scores, sc.id, v) })} />
        ))}
      </fieldset>
      <fieldset className="tasting-group">
        <legend>Flavours</legend>
        <Chips items={TAGS} selected={value.tags} onToggle={(id) => set({ tags: toggle(value.tags, id) })} />
      </fieldset>
      <fieldset className="tasting-group">
        <legend>Off-flavours</legend>
        <Chips items={FAULTS} selected={value.faults} onToggle={(id) => set({ faults: toggle(value.faults, id) })} tone="fault" />
      </fieldset>
      <fieldset className="tasting-group">
        <legend>Overall</legend>
        <Stars value={value.stars} onChange={(v) => set({ stars: v })} />
        <div className="again">
          <span className="field-label">Brew it again?</span>
          <div className="chips" role="radiogroup" aria-label="Brew it again?">
            {AGAIN.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={value.again === a.id}
                className={`chip ${value.again === a.id ? "chip-on" : ""}`}
                onClick={() => set({ again: value.again === a.id ? null : a.id })}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </fieldset>
      <MatchLine scores={value.scores} style={style} />
    </div>
  );
}

function withScore(scores, id, v) {
  const next = { ...scores };
  if (v) next[id] = v;
  else delete next[id];
  return next;
}

export const emptyTasting = () => ({ scores: {}, tags: [], faults: [], stars: null, again: null });

/** Strip empty parts before saving */
export function cleanTasting(t) {
  const out = {};
  if (Object.keys(t.scores).length) out.scores = t.scores;
  if (t.tags.length) out.tags = t.tags;
  if (t.faults.length) out.faults = t.faults;
  if (t.stars) out.stars = t.stars;
  if (t.again) out.again = t.again;
  return out;
}

export function MatchLine({ scores, style }) {
  const m = matchStyle(scores, style);
  if (!m) return null;
  return (
    <p className={`match ${m.off.length ? "match-off" : "match-in"}`}>
      <strong>
        {m.inside} of {m.checked}
      </strong>{" "}
      in style for a {style.name}.{m.off.length ? ` ${sentenceCase(m.off)} than the style.` : " Spot on."}
    </p>
  );
}

/** A saved tasting note, read-only */
export function TastingSummary({ tasting, style }) {
  if (!hasRatings(tasting)) return null;
  const scores = tasting.scores || {};
  const rated = SCALES.filter((sc) => scores[sc.id]);
  const again = AGAIN.find((a) => a.id === tasting.again);
  return (
    <div className="tasting-summary">
      {(tasting.stars || again) && (
        <div className="tasting-top">
          {tasting.stars && <Stars value={tasting.stars} />}
          {again && <span className="small">Brew again: <strong>{again.label}</strong></span>}
        </div>
      )}
      {rated.length > 0 && (
        <div className="tasting-scales">
          {rated.map((sc) => (
            <Scale key={sc.id} scale={sc} value={scores[sc.id]} band={style?.bands[sc.id]} />
          ))}
        </div>
      )}
      {tasting.tags?.length > 0 && (
        <div className="chips chips-static">
          {tasting.tags.map((t) => (
            <span key={t} className="chip chip-static">
              {t}
            </span>
          ))}
        </div>
      )}
      {tasting.faults?.length > 0 && (
        <p className="small fault-line">
          <span aria-hidden="true">⚠ </span>Off-flavours: {tasting.faults.map((f) => FAULTS.find((x) => x.id === f)?.label || f).join(", ")}
        </p>
      )}
      <MatchLine scores={scores} style={style} />
    </div>
  );
}

const SERIES = ["#111111", "#A4521B", "#1A6E9A"];

/** Spider chart of the most recent tastings, with the middle of the style's bands dashed */
export function TastingCard({ notes, style }) {
  const tastings = notes.filter((n) => n.kind === "tasting" && Object.keys(n.tasting?.scores || {}).length >= 3);
  const recent = tastings.slice(-3);
  const axes = useMemo(
    () => SCALES.filter((sc) => recent.some((n) => n.tasting.scores[sc.id])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes]
  );
  if (!recent.length || axes.length < 3) return null;
  const data = axes.map((sc) => {
    const row = { axis: sc.label, lo: sc.lo, hi: sc.hi };
    recent.forEach((n, i) => (row[`t${i}`] = n.tasting.scores[sc.id] ?? null));
    const b = style?.bands[sc.id];
    if (b) row.style = (b[0] + b[1]) / 2;
    return row;
  });
  const hasStyle = !!style && data.some((r) => r.style != null);
  return (
    <section className="card">
      <h2>Tasting profile</h2>
      <div className="chart" role="img" aria-label="Spider chart of tasting scores">
        <ResponsiveContainer width="100%" height={290}>
          <RadarChart data={data} outerRadius="68%" margin={{ top: 8, right: 24, bottom: 8, left: 24 }}>
            <PolarGrid stroke="#CDBFA3" />
            <PolarAngleAxis dataKey="axis" tick={{ fill: "#60584C", fontSize: 11 }} />
            <PolarRadiusAxis domain={[0, 5]} tickCount={6} tick={false} axisLine={false} />
            {hasStyle && (
              <Radar name={`${style.name} (middle of range)`} dataKey="style" stroke="#60584C" strokeDasharray="5 4" fill="none" isAnimationActive={false} />
            )}
            {recent.map((n, i) => (
              <Radar
                key={n.id}
                name={dayFmt.format(new Date(n.created_at))}
                dataKey={`t${i}`}
                stroke={SERIES[recent.length - 1 - i]}
                strokeWidth={i === recent.length - 1 ? 2.5 : 1.5}
                fill={SERIES[recent.length - 1 - i]}
                fillOpacity={i === recent.length - 1 ? 0.15 : 0.04}
                isAnimationActive={false}
              />
            ))}
            <Legend wrapperStyle={{ fontSize: 12, color: "#111111" }} iconType="plainline" />
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <p className="small muted">
        Further out means closer to the right-hand word on each scale (bright, long, sharp, full-bodied, prickly, sweet, hoppy,
        fruity, lingering, warming).
      </p>
    </section>
  );
}

/** Pick a BJCP style: search by name or number */
export function StylePicker({ value, onChange }) {
  const [query, setQuery] = useState("");
  const style = styleById(value);
  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const nameHit = (s) => words.every((w) => `${s.id} ${s.name}`.toLowerCase().includes(w));
    const anyHit = (s) => words.every((w) => `${s.id} ${s.name} ${s.category}`.toLowerCase().includes(w));
    // Styles whose own name matches first, then ones matching only by category
    return [...STYLES.filter(nameHit), ...STYLES.filter((s) => !nameHit(s) && anyHit(s))].slice(0, 8);
  }, [query]);

  if (style) {
    return (
      <div className="yeast-picker">
        <span className="field-label">BJCP style</span>
        <div className="yeast-chosen">
          <div>
            <strong>
              {style.id} {style.name}
            </strong>
            <div className="muted small">{style.category}</div>
          </div>
          <button type="button" className="link" onClick={() => onChange(null)}>
            Change
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="yeast-picker">
      <label>
        BJCP style (optional)
        <input value={query} placeholder="Search, e.g. pils, 11B, stout" onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      </label>
      {results.length > 0 && (
        <ul className="yeast-results" role="listbox">
          {results.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => {
                  onChange(s.id);
                  setQuery("");
                }}
              >
                <span>
                  {s.name}
                  <span className="muted"> · {s.category}</span>
                </span>
                <span className="muted small">{s.id}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim().length > 1 && results.length === 0 && <p className="muted small">No style matches that.</p>}
    </div>
  );
}

const f3 = (v) => (v == null ? "--" : Number(v).toFixed(3));
const f1 = (v) => (v == null ? "--" : Number(v).toFixed(1));

/** The batch's numbers against the style's vital statistics */
export function StyleCard({ style, og, fg, abv, fgIsFinal }) {
  if (!style) return null;
  const rows = [
    { label: "OG", lo: style.ogmin, hi: style.ogmax, v: og, f: f3 },
    { label: fgIsFinal ? "FG" : "Gravity now", lo: style.fgmin, hi: style.fgmax, v: fg, f: f3, soft: !fgIsFinal },
    { label: "ABV", lo: style.abvmin, hi: style.abvmax, v: abv, f: (x) => `${f1(x)}%`, soft: !fgIsFinal },
    { label: "IBU", lo: style.ibumin, hi: style.ibumax, v: null, f: (x) => (x == null ? "--" : Math.round(x)) },
    { label: "Colour (SRM)", lo: style.srmmin, hi: style.srmmax, v: null, f: (x) => (x == null ? "--" : +Number(x).toFixed(1)) },
  ];
  const noStats = style.ogmin == null;
  return (
    <section className="card">
      <h2>
        Style ·{" "}
        <a href={style.url} target="_blank" rel="noreferrer" className="style-link">
          {style.id} {style.name}
        </a>
      </h2>
      {noStats ? (
        <p className="muted small">
          The BJCP sets this style's numbers by the base style it's built on, so there's nothing fixed to compare against.
        </p>
      ) : (
        <div className="table-wrap">
          <table className="style-table">
            <thead>
              <tr>
                <th></th>
                <th>Style</th>
                <th>This batch</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const has = r.v != null && !Number.isNaN(r.v);
                const inRange = has && r.v >= r.lo - 1e-9 && r.v <= r.hi + 1e-9;
                return (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td>
                      {r.f(r.lo)}–{r.f(r.hi)}
                    </td>
                    <td className={has ? (inRange ? "in-range" : r.soft ? "muted" : "out-range") : "muted"}>
                      {has ? (
                        <>
                          {r.f(r.v)} {inRange ? "✓" : r.v < r.lo ? "▼" : "▲"}
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small report-line">
        Ranges from the BJCP 2021 guidelines; tap the style name for the full description.
        {!fgIsFinal && " Gravity and ABV are still moving until the batch ends."}
      </p>
    </section>
  );
}
