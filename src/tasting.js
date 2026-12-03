// Tasting notes: ten 1-5 scales between two opposites, flavour tags, off-flavours, stars, brew again.
import { STYLES } from "./styles.js";

export const SCALES = [
  { id: "clarity", label: "Appearance", lo: "Hazy", hi: "Bright", less: "hazier", more: "brighter" },
  { id: "head", label: "Head retention", lo: "Short", hi: "Long", less: "shorter head", more: "longer-lasting head" },
  { id: "bitterness", label: "Bitterness", lo: "Gentle", hi: "Sharp", less: "gentler bitterness", more: "sharper bitterness" },
  { id: "body", label: "Feel", lo: "Thin", hi: "Full-bodied", less: "thinner", more: "fuller-bodied" },
  { id: "carbonation", label: "Carbonation", lo: "Soft", hi: "Prickly", less: "softer carbonation", more: "more prickly" },
  { id: "sweetness", label: "Sweetness", lo: "Dry", hi: "Sweet", less: "drier", more: "sweeter" },
  { id: "balance", label: "Balance", lo: "Malty", hi: "Hoppy", less: "maltier", more: "hoppier" },
  { id: "esters", label: "Fermentation", lo: "Clean", hi: "Fruity", less: "cleaner", more: "fruitier" },
  { id: "finish", label: "Finish", lo: "Short", hi: "Lingering", less: "shorter finish", more: "more lingering finish" },
  { id: "alcohol", label: "Alcohol", lo: "Hidden", hi: "Warming", less: "less warming", more: "more warming" },
];

export const TAGS = [
  "Citrus", "Tropical", "Stone fruit", "Pine", "Floral", "Grassy", "Herbal", "Spicy",
  "Bready", "Biscuit", "Honey", "Caramel", "Toffee", "Roast", "Coffee", "Chocolate",
];

export const FAULTS = [
  { id: "diacetyl", label: "Diacetyl", hint: "butterscotch" },
  { id: "dms", label: "DMS", hint: "sweetcorn" },
  { id: "sulphur", label: "Sulphur", hint: "eggy, struck match" },
  { id: "acetaldehyde", label: "Acetaldehyde", hint: "green apple" },
  { id: "oxidised", label: "Oxidised", hint: "papery, wet cardboard" },
  { id: "phenolic", label: "Phenolic", hint: "plasters, medicinal" },
  { id: "astringent", label: "Astringent", hint: "drying, tea-like" },
  { id: "sour", label: "Sour", hint: "unexpected acidity" },
];

export const AGAIN = [
  { id: "yes", label: "Yes" },
  { id: "tweak", label: "Tweak it" },
  { id: "no", label: "No" },
];

const byId = Object.fromEntries(STYLES.map((s) => [s.id, s]));
export const styleById = (id) => (id ? byId[id] || null : null);
export { STYLES };

export function hasRatings(t) {
  return !!t && (Object.keys(t.scores || {}).length > 0 || !!t.stars || !!t.again || t.tags?.length > 0 || t.faults?.length > 0);
}

/** How a tasting compares with the style's bands: "7 of 9 in style. Fuller-bodied and sweeter." */
export function matchStyle(scores, style) {
  if (!style || !scores) return null;
  let checked = 0;
  let inside = 0;
  const off = [];
  for (const sc of SCALES) {
    const v = scores[sc.id];
    const band = style.bands[sc.id];
    if (!v || !band) continue;
    checked += 1;
    if (v < band[0]) off.push(sc.less);
    else if (v > band[1]) off.push(sc.more);
    else inside += 1;
  }
  if (!checked) return null;
  return { checked, inside, off };
}

export function sentenceCase(list) {
  if (!list.length) return "";
  const s = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return s[0].toUpperCase() + s.slice(1);
}

// Approximate beer colour for an SRM value (common SRM-to-RGB table)
const SRM_HEX = [
  "#FFE699", "#FFD878", "#FFCA5A", "#FFBF42", "#FBB123", "#F8A600", "#F39C00", "#EA8F00", "#E58500", "#DE7C00",
  "#D77200", "#CF6900", "#CB6200", "#C35900", "#BB5100", "#B54C00", "#B04500", "#A63E00", "#A13700", "#9B3200",
  "#952D00", "#8E2900", "#882300", "#821E00", "#7B1A00", "#771900", "#701400", "#6A0E00", "#660D00", "#5E0B00",
  "#5A0A02", "#600903", "#520907", "#4C0505", "#470606", "#440607", "#3F0708", "#3B0607", "#3A070B", "#36080A",
];

export function srmHex(srm) {
  const i = Math.max(1, Math.min(40, Math.round(srm))) - 1;
  return SRM_HEX[i];
}

/** Colour for a style: the middle of its SRM range. Null for styles without one (fruit, wood-aged...). */
export function styleColour(style) {
  if (!style || style.srmmin == null || style.srmmax == null) return null;
  return srmHex((style.srmmin + style.srmmax) / 2);
}
