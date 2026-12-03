"""Turn the BJCP 2021 guidelines (JSON) into tasting-scale bands for the brewputer.

Each scale runs 1..5 between two opposites. For each style we read the guideline wording
("medium-light body", "medium to high carbonation", "brilliant clarity"...) and, where the words
don't say, fall back on the vital statistics (IBU, OG/FG, ABV). Output: src/styles.js
"""
import json, re, sys

SRC, OUT = sys.argv[1], sys.argv[2]

T = [
    "very light", "very low", "very high", "very full", "moderately strong", "moderately-strong", "strong", "medium-light", "medium-low", "moderately-low",
    "moderately low", "medium-high", "moderately-high", "moderately high", "medium-full", "medium full",
    "moderate", "medium", "low", "high", "light", "full", "none",
]
TERM = "(?:" + "|".join(re.escape(t) for t in T) + ")"
RANGE = rf"({TERM})(?:\s*(?:to|-|–)\s*({TERM}))?"

INTENSITY = {
    "none": 1, "very low": 1, "low": 1, "very light": 1, "light": 2, "medium-low": 2, "moderately-low": 2,
    "moderately low": 2, "moderate": 3, "medium": 3, "medium-light": 2, "medium-high": 4, "moderately-high": 4,
    "moderately high": 4, "moderately strong": 4, "moderately-strong": 4, "strong": 5, "medium-full": 4, "medium full": 4, "high": 5, "full": 5, "very high": 5, "very full": 5,
}
BODY = {**INTENSITY, "light": 1, "very light": 1, "medium-light": 2, "low": 1, "medium-low": 2}


def phrase(text, keyword, table=INTENSITY):
    """Band from '<a> to <b> <keyword>' phrases, e.g. 'medium to high carbonation' -> (3, 5)."""
    vals = []
    for m in re.finditer(RANGE + r"[\s,]+(?:[a-z\-]+,?\s+){0,3}?" + keyword, text):
        a, b = m.group(1), m.group(2) or m.group(1)
        vals += [table[a], table[b]]
    return (min(vals), max(vals)) if vals else None


def clamp(b):
    return (max(1, min(5, b[0])), max(1, min(5, b[1])))


def band_from(v, cuts):
    """Map a number to 1..5 using 4 cut points."""
    for i, c in enumerate(cuts):
        if v < c:
            return i + 1
    return 5


def style_bands(s):
    app = s["appearance"].lower()
    mf = s["mouthfeel"].lower()
    fl = s["flavor"].lower()
    ar = s["aroma"].lower()
    oi = s["overallimpression"].lower()
    allt = " ".join([oi, ar, app, fl, mf])
    b = {}
    have_stats = bool(s.get("ogmin"))
    og = (float(s["ogmin"]) + float(s["ogmax"])) / 2 if have_stats else None
    fg = (float(s["fgmin"]) + float(s["fgmax"])) / 2 if have_stats else None

    # Appearance: hazy (1) - bright (5)
    if re.search(r"(?:little|slight|light|low|some|faint) haze (?:is )?(?:acceptable|allowable|allowed|permissible)|light haze allowable|haze (?:is )?(?:acceptable|allowable)", app):
        b["clarity"] = (3, 5)
    elif re.search(r"very cloudy|milky|turbid|opalescent", app):
        b["clarity"] = (1, 2)
    elif re.search(r"(?<!no )(?<!without )\bhazy|\bcloudy|substantial haze|\bhaze\b", app) and not re.search(r"no haze|free of haze|haze-free", app):
        if re.search(r"(?:may|can) (?:be|have)[a-z ,]{0,20}(?:hazy|haze|cloudy)|slight(?:ly)? (?:hazy|haze)|light haze|low haze|some haze|chill haze", app):
            b["clarity"] = (2, 4)
        else:
            b["clarity"] = (1, 2)
    elif re.search(r"brilliant to (?:very )?clear|clear to brilliant|bright to clear|good clarity|very clear", app):
        b["clarity"] = (4, 5)
    elif re.search(r"brilliant|crystal", app):
        b["clarity"] = (5, 5)
    elif re.search(r"opaque|clarity (?:is )?(?:usually )?(?:obscured|irrelevant|not important)", app):
        pass  # too dark to judge clarity
    elif re.search(r"\bclear\b|bright", app):
        b["clarity"] = (4, 5)

    # Head retention: short (1) - long (5)
    if re.search(r"(?:excellent|exceptional|very good|great) (?:head )?retention|long-lasting|long lasting|persistent|lasting head|rocky", app):
        b["head"] = (4, 5)
    elif re.search(r"good (?:head )?retention|good head", app):
        b["head"] = (3, 5)
    elif re.search(r"(?:low|poor|little|limited) (?:head )?retention|little to no head|no head|dissipates quickly|fades quickly|low head", app):
        b["head"] = (1, 2)
    elif re.search(r"moderate (?:head )?retention|average (?:head )?retention|fair retention", app):
        b["head"] = (2, 4)

    # Bitterness: gentle (1) - sharp (5)
    p = phrase(fl, r"(?:hop )?bitterness")
    if p:
        b["bitterness"] = p
    elif have_stats:
        lo = band_from(float(s["ibumin"]), [12, 22, 35, 55])
        hi = band_from(float(s["ibumax"]), [12, 22, 35, 55])
        b["bitterness"] = (lo, hi)

    # Feel: thin (1) - full-bodied (5)
    p = phrase(mf, r"(?:body|bodied)", BODY)
    m = re.search(rf"({TERM})-bodied", mf)
    if p:
        b["body"] = p
    elif m:
        v = BODY[m.group(1)]
        b["body"] = (v, v)
    elif "chewy" in mf:
        b["body"] = (4, 5)

    # Carbonation: soft (1) - prickly (5)
    p = phrase(mf, r"carbonation")
    if p:
        b["carbonation"] = p
    elif re.search(r"highly carbonated|effervescent|spritzy|very high carbonation", mf):
        b["carbonation"] = (4, 5)
    elif re.search(r"low carbonation|lightly carbonated|soft carbonation", mf):
        b["carbonation"] = (1, 2)

    # Sweetness: dry (1) - sweet (5). The words if they say; otherwise apparent attenuation across the FG range.
    sw = None
    if re.search(r"very dry|bone dry|bone-dry", allt):
        sw = (1, 1)
    elif re.search(r"(?:fairly |relatively )?dry to (?:moderately |medium[- ]?|somewhat )sweet|(?:moderately |medium[- ]?)sweet to (?:fairly |relatively )?dry", allt):
        sw = (2, 4)
    elif re.search(r"medium-sweet to medium-dry|medium-dry to medium-sweet", allt):
        sw = (2, 4)
    elif re.search(r"dry to medium-dry|medium-dry to dry", allt):
        sw = (1, 2)
    elif re.search(r"(?:dry|crisp),? (?:and )?(?:crisp )?finish|finish(?:es)? (?:can be |is |should be )?(?:quite |fairly )?dry|dry finish|well-attenuated|highly attenuated|fully attenuated", allt):
        sw = (1, 2)
    elif re.search(r"medium-dry|off-dry", allt):
        sw = (2, 3)
    elif re.search(r"(?:noticeably|quite|very|rich(?:ly)?)[, ]+sweet|sweet finish|medium-sweet|residual sweetness|sweetish|sweet maltiness", allt):
        sw = (3, 5)
    if not sw and have_stats:
        hi_att = (og - float(s["fgmin"])) / (og - 1) * 100
        lo_att = (og - float(s["fgmax"])) / (og - 1) * 100
        sw = (6 - band_from(hi_att, [65, 72, 78, 82]), 6 - band_from(lo_att, [65, 72, 78, 82]))
    if sw:
        b["sweetness"] = clamp((min(sw), max(sw)))

    # Balance: malty (1) - hoppy (5). BU:GU from the vital statistics, nudged by the words.
    if have_stats and og and og > 1:
        pts = (og - 1) * 1000
        lo = band_from(float(s["ibumin"]) / pts, [0.3, 0.45, 0.6, 0.8])
        hi = band_from(float(s["ibumax"]) / pts, [0.3, 0.45, 0.6, 0.8])
        lo, hi = min(lo, hi), max(lo, hi)
        if re.search(r"(?<!more )malt(?:y)?[- ](?:forward|focused)|balance (?:is )?(?:usually |typically )?(?:towards?|toward) (?:the )?malt|(?<!more )malty balance|emphasis on malt|malt-oriented", allt):
            lo, hi = min(lo, 2), min(hi, 3)
        if re.search(r"hop[- ](?:forward|centric|focused)|balance (?:is )?(?:often |usually |typically )?(?:decidedly )?(?:towards? (?:the )?(?:hops|bitterness)|bitter)|bitter balance|hoppy balance|hop-oriented", allt):
            lo, hi = max(lo, 3), max(hi, 4)
        b["balance"] = (lo, max(lo, hi))

    # Fermentation: clean (1) - fruity (5)
    e = phrase(ar + " " + fl, r"(?:fruity )?esters?") or phrase(ar + " " + fl, r"fruit(?:y|iness)")
    lager = any(t in s.get("tags", "") for t in ("bottom-fermented", "lagered"))
    if e:
        b["esters"] = e
    elif re.search(r"(?:subtle|delicate|faint|slight|very light|light) fruit", allt):
        b["esters"] = (1, 2)
    elif re.search(r"clean (?:lager|fermentation)|clean,? (?:lager )?fermentation|no esters|clean profile", allt):
        b["esters"] = (1, 1) if lager else (1, 2)
    elif re.search(r"banana|bubblegum|pear|esters", allt):
        b["esters"] = (3, 5)
    elif lager:
        b["esters"] = (1, 2)

    # Finish: short (1) - lingering (5)
    if re.search(r"lingering|lingers|long finish|long, |lasting finish|long aftertaste", fl):
        b["finish"] = (3, 5)
    elif re.search(r"short finish|quick finish|clean finish|crisp finish|finishes quickly|refreshing finish", fl):
        b["finish"] = (1, 3)

    # Alcohol: hidden (1) - warming (5). ABV sets it; the words can narrow it.
    if have_stats:
        lo = band_from(float(s["abvmin"]), [5.5, 7, 8.5, 10])
        hi = band_from(float(s["abvmax"]), [5.5, 7, 8.5, 10])
        if re.search(r"no (?:alcohol|warmth)|should not be warming|not warming|no warming|alcohol (?:is )?(?:not|never) (?:noticeable|perceived)", mf):
            lo, hi = 1, min(hi, 2)
        elif re.search(r"(?:strong|significant|noticeable|obvious|evident) (?:alcohol )?warm", mf):
            lo = max(lo, 3)
        b["alcohol"] = (lo, max(lo, hi))

    return {k: list(clamp(v)) for k, v in b.items()}


def num(v):
    return float(v) if v not in (None, "") else None


styles = json.load(open(SRC))
out = []
for s in sorted(styles, key=lambda s: (int(s["categorynumber"]), s["number"])):
    out.append({
        "id": s["number"],
        "name": s["name"],
        "category": s["category"],
        "url": f"https://www.bjcp.org/style/2021/{s['categorynumber']}/{s['number']}/",
        **{k: num(s.get(k)) for k in ("ogmin", "ogmax", "fgmin", "fgmax", "abvmin", "abvmax", "ibumin", "ibumax", "srmmin", "srmmax")},
        "bands": style_bands(s),
    })

with open(OUT, "w") as f:
    f.write("// Generated from the BJCP 2021 Beer Style Guidelines (JSON version by Andrew Scholer).\n")
    f.write("// Bands are the brewputer's reading of each style's wording on 1-5 tasting scales: not official BJCP data.\n")
    f.write("// Vital statistics as published. Full style text: follow `url` to bjcp.org.\n")
    f.write("export const STYLES = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n")
print(len(out), "styles written")
