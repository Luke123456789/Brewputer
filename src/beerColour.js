// Beer colours for the pint glass. A keg's colour is either picked when racking it, or guessed from its name.

export const COLOURS = [
  { id: "straw", label: "Straw", beer: "#F2C94C" },
  { id: "gold", label: "Gold", beer: "#E3A63E" },
  { id: "amber", label: "Amber", beer: "#C27424" },
  { id: "copper", label: "Copper", beer: "#9C4E17" },
  { id: "brown", label: "Brown", beer: "#5E3010" },
  { id: "black", label: "Black", beer: "#1E120B", head: "#E3CBA2" },
  { id: "red", label: "Fruit red", beer: "#A3283A", head: "#F7DDE1" },
];

const byId = Object.fromEntries(COLOURS.map((c) => [c.id, c]));

// First match wins, so the more specific words come first ("black ipa" before "ipa", "red ipa" before "red")
const RULES = [
  [/\b(stout|porter|schwarz|black|imperial russian|cda|cascadian dark)/, "black"],
  [/\b(raspberry|kriek|framboise|cherry|sour red|flanders|berliner.*(rasp|cherry))/, "red"],
  [/\b(brown|dark|mild|dunkel|doppelbock|bock|old ale|scotch|wee heavy|barley ?wine|dubbel|quad)/, "brown"],
  [/\b(bitter|esb|red|ruby|copper|m(a|ä)rzen|oktoberfest|vienna|altbier|alt\b|irish|special|winter|christmas|xmas)/, "copper"],
  [/\b(amber|best|english pale|tripel|biere de garde)/, "amber"],
  [/\b(pils|pilsner|lager|helles|k(o|ö)lsch|blonde?|light|cream ale|wit|witbier|wheat|hefe|weiss|weizen|gose|berliner)/, "straw"],
  [/\b(ipa|pale|apa|neipa|hazy|golden|summer|saison|session|xpa|dipa)/, "gold"],
];

export function guessColour(name) {
  const n = (name || "").toLowerCase();
  for (const [re, id] of RULES) if (re.test(n)) return id;
  return "gold";
}

/** Colours for a keg: an explicit hex from the database wins, otherwise guess from the name. */
export function kegColours(colour, name) {
  if (colour) {
    const preset = COLOURS.find((c) => c.beer.toLowerCase() === colour.toLowerCase());
    return withShades(preset || { beer: colour, head: lum(colour) < 0.12 ? "#E3CBA2" : undefined });
  }
  return withShades(byId[guessColour(name)]);
}

function withShades(c) {
  return { beer: c.beer, edge: shade(c.beer, -0.22), shine: shade(c.beer, 0.12), head: c.head || "#FFFDF5" };
}

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) =>
    Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f)
  );
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}

function lum(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}
