// Resale ESTIMATES. Category shares of retail are assumptions, not market data.
// A recorded sale of the same SKU always replaces the assumption.
export const FEE_PCT = 13;

// [pattern, label, share of retail %, velocity 0-100, season months or null]
const CATEGORIES = [
  [/christmas|halloween|holiday|inflatable|wreath|ornament/, "Seasonal holiday", 27, 42, [10, 11, 12]],
  [/space heater|heater\b/, "Heating", 38, 58, [10, 11, 12, 1, 2]],
  [/air conditioner|window ac|portable ac|dehumidifier/, "Cooling", 38, 55, [5, 6, 7, 8]],
  [/refrigerator|\bwasher\b|\bdryer\b|wall oven|\brange\b(?! hood)|dishwasher|freezer|water heater|microwave/, "Appliance", 38, 46, null],
  [/faucet|shower ?head|toilet|vanity(?! light)|\bsink\b|bathtub|\btub\b|mirror|towel bar/, "Faucet and fixture", 48, 78, null],
  [/drill|impact driver|circular saw|reciprocating|jigsaw|sander|grinder|nailer|compressor|battery|charger|tool kit|wrench|socket|pliers|screwdriver|trimmer|chainsaw|oscillating|rotary tool|heat gun|laser level|tape measure|flashlight|work light/, "Tools", 52, 86, null],
  [/path light|sprinkler|\bhose\b|\bgrill\b|patio|planter|grass seed|fertilizer|mulch|garden|mower|leaf blower|\bpool\b|deck box|fence/, "Garden and outdoor", 35, 54, [3, 4, 5, 6, 7, 8]],
  [/ceiling fan/, "Ceiling fan", 38, 58, [5, 6, 7, 8]],
  [/\blights?\b|lighting|lamp|sconce|pendant|chandelier|bulb|breaker|outlet|switch|\bwire\b|cable|thermostat|smoke alarm|carbon monoxide/, "Lighting and electrical", 39, 64, null],
  [/paint|stain\b|primer|cleaner|lubricant|adhesive|caulk|sealant|sealer|insecticide/, "Paint and chemicals", 28, 44, null],
  [/lumber|plywood|drywall|flooring|plank|\btile\b|\bdoor\b|window|insulation|concrete|roofing|siding/, "Building materials", 32, 42, null],
  [/storage|\bbin\b|tote|shelf|shelving|cabinet|packout|tool ?box|organizer/, "Storage", 42, 72, null],
  [/valve|\bpipe\b|fitting|cartridge|drain|supply line|shutoff|flange|\btrap\b/, "Plumbing parts", 38, 62, null],
  [/screw|bolt|hinge|\block\b|knob|bracket|filter|blade|\bbit\b|anchor|fastener|gloves/, "Hardware", 36, 58, null],
];
const STRONG = /\b(milwaukee|dewalt|makita|bosch|moen|delta|kohler|pfister|traeger|weber|klein|ridgid|ryobi|ego|toro|schlage|leviton|dremel)\b/i;
const BULKY = /toilet|vanity(?! light)|bathtub|shower door|refrigerator|\bwasher\b|\bdryer\b|wall oven|dishwasher|freezer|water heater|mower|patio set|sofa|plywood|drywall|flooring|plank|shelving unit|storage cabinet|christmas tree|generator|air conditioner|pellet grill(?! cover)/i;

export function categoryOf(name) {
  const n = String(name || "").toLowerCase();
  const hit = CATEGORIES.find(([re]) => re.test(n));
  return hit ? { label: hit[1], share: hit[2], velocity: hit[3], season: hit[4] } : { label: "General", share: 35, velocity: 55, season: null };
}

const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const units = (rows, f) => rows.flatMap((s) => Array(Math.max(1, s.qty)).fill(f(s)));

export function learnFromSales(sales) {
  const bySku = new Map(), byCat = new Map();
  for (const s of sales) {
    if (s.sku) bySku.set(s.sku, [...(bySku.get(s.sku) ?? []), s]);
    if (s.retail > 0) byCat.set(s.category, [...(byCat.get(s.category) ?? []), s]);
  }
  return {
    sku: (sku) => (bySku.has(sku) ? { cents: median(units(bySku.get(sku), (s) => s.sold)), units: bySku.get(sku).reduce((n, s) => n + s.qty, 0) } : null),
    category: (c) => { const r = byCat.get(c) ?? [], n = r.reduce((t, s) => t + s.qty, 0); return n >= 2 ? { pct: median(units(r, (s) => Math.round((s.sold * 100) / s.retail))), units: n } : null; },
  };
}

/** retail and buy in cents. Returns null when retail or buy price is not proven. */
export function resaleEstimate({ sku, name, retail, buy }, learned, month) {
  if (!(retail > 0) || !(buy > 0)) return null;
  const cat = categoryOf(name), why = [`Assumed ${cat.share}% of retail for ${cat.label.toLowerCase()}`];
  let share = cat.share, v = cat.velocity;
  const bulky = BULKY.test(name || "");
  if (STRONG.test(name || "")) { share += 6; v += 8; why.push("Strong brand: +6 points"); }
  if (bulky) { share -= 6; v -= 16; why.push("Bulky, local pickup: -6 points"); }
  if (cat.season) {
    const on = cat.season.includes(month);
    share += on ? 5 : -8; v += on ? 14 : -18; why.push(on ? "In season: +5 points" : "Out of season: -8 points");
  }
  if (retail >= 30000) { share -= 5; v -= 8; why.push("High retail, fewer buyers: -5 points"); }
  if (retail < 2000) { share -= 5; v -= 6; why.push("Low retail: -5 points"); }
  share = Math.max(15, Math.min(60, share));
  const c = learned.category(cat.label);
  if (c) { const to = Math.max(share - 15, Math.min(share + 15, Math.round((share + c.pct) / 2))); why.push(`${c.units} recorded ${cat.label.toLowerCase()} sales at ${c.pct}% of retail: ${share}% to ${to}%`); share = to; }
  const own = learned.sku(sku);
  let price = Math.round((retail * share) / 100);
  if (own) { price = own.cents; why.push(`${own.units} recorded sale${own.units > 1 ? "s" : ""} of this exact SKU set the price`); }
  if (price >= 2500 && price <= 9000) v += 8; else if (price > 30000) v -= 16; else if (price > 16000) v -= 8; else if (price < 1500) v -= 10;
  v = Math.max(5, Math.min(98, v));
  const profit = price - Math.round((price * FEE_PCT) / 100) - buy;
  const [velocity, days] = v >= 72 ? ["Fast", v >= 85 ? [3, 10] : [7, 21]] : v >= 48 ? ["Medium", v >= 60 ? [14, 35] : [30, 75]] : ["Slow", v >= 35 ? [60, 150] : [90, 240]];
  let score = profit <= 0 ? Math.round(v * 0.2) : Math.round(40 * (1 - Math.exp(-profit / 2500)) + 25 * Math.sqrt(Math.min(1, profit / retail / 0.45)) + v * 0.35);
  if (profit <= 0) score = Math.min(score, 20); else if (profit < 500) score = Math.min(score, 45);
  why.push(`Minus ${FEE_PCT}% selling fee and the buy price. Shipping, tax and your time are not included`);
  return { price, profit, velocity, days, score: Math.max(0, Math.min(100, score)), category: cat.label, soldBased: Boolean(own), bulky, why };
}
