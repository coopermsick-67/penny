// PennyScope Scan Connector core logic. Pure functions, shared by the service
// worker, popup, and unit tests. No Chrome APIs in this file.
// Rules carried from v5 and MAC Penny Scanner V7:
// - A penny fingerprint is not register confirmation. Register scan decides.
// - Scores move in 1 percent steps. Unconfirmed cap 90. 100 only when
//   Cooper records Confirmed penny at that exact store.
// - Rang normal drops that store to 5. Conflicts and invalid prices go to
//   Review, never to the alert list.
// - EXACT aisle/bay only when Home Depot returned both. Otherwise SEARCH.
//   Aisle and bay are never invented.
// - Suspect online aggregate stock shows as Stock unknown.

export const CSV_HEADER = "store,sku,itemId,name,price,clearance,status,penny,aisle,stockQty,pickupQty,availability,isInStock,isLimitedQuantity,flagPennyFingerprint,flag50PlusUnder2,flagDeep75,pctOff,stage,confidence,confidenceBand,confidenceReasons,stockSource,stockLocationId,rawPickupQty,deliveryFulfillable,pickupFulfillable,observedAt,source,aisleObservedAt,aisleSource,score,category,isNew,transition,feedback,locationLabel,registerEstimate,huntList,pullRisk,trajectory,feedbackPrice,lastSeenAgeDays,band,discountPct,wasPrice,nowPrice,retailPrice,priceVerified,clearanceBand,model,upc,photoUrl,url";

export const DEFAULT_SETTINGS = {
  enabledStores: ["3844","3812","3832","3813","2323","3823","3821","3868","3814","2324","3822","3861","2306","3863","3857","3854","3855","3856"],
  concurrency: 4,
  notifications: true,
  autoDownload: true,
  deepSunEnabled: true,
  deepSunTime: "22:00",
  deepMonEnabled: true,
  deepMonTime: "05:30",
  morningEnabled: true,
  morningTime: "07:00",
  morningScope: "full",
  watchEnabled: true,
  watchStart: "09:00",
  watchEnd: "21:00",
  watchEveryHours: 3,
  watchCap: 800,
  deepLookupCap: 300,
  morningLookupCap: 200,
  watchLookupCap: 0,
  deepAisleUnmapped: false,
  morningAisleUnmapped: false,
  watchAisleUnmapped: false,
  requireSignIn: true,
  scanMode: "all",
  huntThreshold: 75
};

export function num(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function cleanSku(v) {
  return String(v ?? "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
}

export function categoryOf(name) {
  const s = String(name || "").toLowerCase();
  if (/\bfaucet\b|tub filler|shower ?head|shower trim|tub spout/.test(s)) return "faucet";
  if (/pendant|chandelier|sconce|vanity light|ceiling light|track light|wall light|\blamp\b|light fixture|flush mount|path light|flood light|security light|led light|light kit|vanity fixture/.test(s)) return "light";
  return "";
}

export function exactAisle(a) {
  const parts = String(a || "").split("/");
  return parts.length === 2 && parts[0].trim() !== "" && parts[1].trim() !== "" &&
    !/search/i.test(parts[0]) && !/search/i.test(parts[1]);
}

export function locationLabel(row) {
  if (row && exactAisle(row.aisle)) {
    const [aisle, bay] = String(row.aisle).split("/");
    // Named areas (FS flooring showroom, RT racetrack, BW, EC) are exact
    // locations but not numbered aisles. Never dress one up as Aisle FS.
    if (!/^\d+$/.test(aisle.trim())) return "EXACT Area " + aisle + " Bay " + bay + " (no numbered aisle)";
    return "EXACT Aisle " + aisle + " Bay " + bay;
  }
  return "SEARCH";
}

// Stock quantity safe to show or export. Suspect online aggregate counts
// are unknown, never a shelf quantity.
export function displayStock(row) {
  if (!row || row.stockSource === "suspect_online_aggregate") return null;
  return num(row.stockQty);
}

export function aisleSortKey(row) {
  const a = String((row && row.aisle) || "");
  if (!exactAisle(a)) return [9, "", 9999, ""];
  const [aisle, bay] = a.split("/");
  const aisleNum = /^\d+$/.test(aisle) ? Number(aisle) : null;
  const bayNumMatch = String(bay).match(/\d+/);
  const bayNum = bayNumMatch ? Number(bayNumMatch[0]) : 9999;
  // Numbered aisles first in numeric order, then named areas (RT, BW, EC),
  // each in bay order. SEARCH rows last.
  return [aisleNum == null ? 1 : 0, aisleNum == null ? aisle : "", aisleNum == null ? bayNum : aisleNum, aisleNum == null ? bay : String(bayNum).padStart(6, "0") + bay];
}

export function compareAisleBay(x, y) {
  const kx = aisleSortKey(x), ky = aisleSortKey(y);
  for (let i = 0; i < kx.length; i++) {
    if (kx[i] < ky[i]) return -1;
    if (kx[i] > ky[i]) return 1;
  }
  return String(x.sku).localeCompare(String(y.sku));
}

export function isReviewRow(row) {
  if (!row) return true;
  if (row.review || row.conflict) return true;
  const status = String(row.status || "").toUpperCase();
  if (/^(DELETED|INACTIVE|DISCONTINUED|RECALLED|BLOCKED)$/.test(status)) return true;
  for (const v of [row.price, row.clearance]) {
    if (v != null && v !== "" && (num(v) == null || num(v) < 0)) return true;
  }
  const price = num(row.price), clearance = num(row.clearance);
  // A shown $0.00 price or clearance is bad data, not a penny signal.
  // The penny fingerprint is clearance price missing, never $0.00 shown.
  if (price === 0 || clearance === 0) return true;
  if (price != null && clearance != null && clearance > price) return true;
  return false;
}

// Discounts are compared in whole cents, so 49.96% is never a 50% deal.
export const cents = v => Math.round(Number(v) * 100);
export function offAtLeast(was, now, pct) {
  const w = cents(was), n = cents(now);
  return w > 0 && n > 0 && n < w && (w - n) * 100 >= w * pct;
}

export function stageOf(row) {
  if (!row) return "normal";
  if (isReviewRow(row)) return "review";
  const price = num(row.price), clearance = num(row.clearance);
  if (clearance === 0.01 || price === 0.01) return "cent";
  // Lowe's usually ends at two cents.
  if (/^L/.test(row.store || "") && ((clearance != null && clearance <= 0.02) || (price != null && price <= 0.02))) return "cent";
  if (row.penny && clearance == null) return "penny";
  const status = String(row.status || "").toUpperCase();
  if (status === "CLEARANCE" && clearance == null) return "price_gone";
  if (price > 0 && clearance != null) {
    if (price >= 50 && clearance < 2) return "dollar";
    if (offAtLeast(price, clearance, 90)) return "90";
    if (offAtLeast(price, clearance, 75)) return "75";
    if (offAtLeast(price, clearance, 50)) return "50";
    if (offAtLeast(price, clearance, 25)) return "25";
  }
  if (status === "CLEARANCE" || clearance != null) return "clearance";
  return "normal";
}

export const STAGE_RANK = { review: -1, normal: 0, clearance: 1, "25": 2, "50": 3, "75": 4, "90": 5, dollar: 6, price_gone: 7, penny: 8, cent: 9 };

export function pctOff(row) {
  const price = num(row && row.price), clearance = num(row && row.clearance);
  if (!(price > 0) || clearance == null) return null;
  // Rounded down, so a real price never shows as 100% off.
  return Math.floor((cents(price) - cents(clearance)) * 100 / cents(price));
}

export function verifiedPricePair(row) {
  const was = num(row && row.price), now = num(row && row.clearance);
  return was > 0 && now != null && now > 0 && now < was ? { was, now, pct: pctOff(row) } : null;
}
export function bandOf(row) {
  if (!row || isReviewRow(row)) return "review";
  const stage = stageOf(row);
  if (stage === "cent" || stage === "penny") return "penny";
  const pair = verifiedPricePair(row);
  if (!pair) return (String(row.status||"").toUpperCase()==="CLEARANCE" || num(row.clearance)!=null || stage==="price_gone") ? "unverified_clearance" : "normal";
  if (pair.now < 1) return "under_1";
  if (pair.was >= 50 && pair.now < 2) return "dollar_deal";
  if (pair.pct >= 75) return "clearance_75_plus";
  if (pair.pct >= 50) return "clearance_50_74";
  return "clearance_under_50";
}
export function bandCounts(rows) {
  const c={penny:0,under_1:0,clearance_50_74:0,clearance_75_plus:0,clearance50Plus:0,unverified_clearance:0,total:0};
  for(const r of rows||[]){const b=bandOf(r); if(c[b]!=null)c[b]++; if(["clearance_50_74","clearance_75_plus","dollar_deal"].includes(b))c.clearance50Plus++; c.total++;}
  return c;
}
export function clearanceEnding(row) {
  const clearance = num(row && row.clearance);
  if (clearance == null) return null;
  return Math.round(clearance * 100) % 100;
}

export function isFiftyPlusUnder2(row) {
  const price = num(row && row.price), clearance = num(row && row.clearance);
  return price >= 50 && clearance != null && clearance < 2;
}

export function isFlagged(row) {
  const stage = stageOf(row);
  return ["cent", "penny", "price_gone", "dollar", "90", "75", "50"].includes(stage) || bandOf(row)==="under_1";
}

export function isHotRow(row) {
  if (!row || isReviewRow(row)) return false;
  const stage = stageOf(row);
  if (["cent", "penny", "price_gone", "dollar", "90", "75", "50"].includes(stage)) return true;
  if (bandOf(row) === "under_1") return true;
  const ending = clearanceEnding(row);
  if (ending === 2 || ending === 3) return true;
  if (isFiftyPlusUnder2(row)) return true;
  const cat = categoryOf(row.name);
  if ((cat === "faucet" || cat === "light") &&
      (String(row.status || "").toUpperCase() === "CLEARANCE" || num(row.clearance) != null)) return true;
  return false;
}

export function hotReason(row) {
  const stage = stageOf(row);
  if (stage === "cent") return "1 cent reported";
  if (stage === "penny") return "penny fingerprint";
  if (stage === "price_gone") return "price gone";
  if (stage === "dollar") return "$50+ under $2";
  if (stage === "90" || stage === "75" || stage === "50") return stage + "% clearance stage";
  const ending = clearanceEnding(row);
  if (ending === 2 || ending === 3) return "clearance ending ." + String(ending).padStart(2, "0");
  const cat = categoryOf(row.name);
  if (cat) return cat + " on clearance";
  return "clearance";
}

// Diff classification. prev is the last persisted state for SKU+store,
// curr is the new observation. Returns whether this is genuinely new and
// worth an alert. Refreshed rows and Review rows never alert.
export function classifyTransition(prev, curr) {
  const none = { isNew: false, type: "none", reason: "" };
  if (!curr || curr.status === "AISLEBAY") return none;
  if (isReviewRow(curr)) return { isNew: false, type: "review", reason: curr.reason || "Conflicting or invalid data. Review before acting." };
  const currStage = stageOf(curr);
  const currPenny = currStage === "penny" || currStage === "cent";
  if (!prev) {
    if (currPenny) return { isNew: true, type: currStage === "cent" ? "new_cent" : "new_penny_fingerprint", reason: "First time seen at this store with a penny signal" };
    if (isFiftyPlusUnder2(curr)) return { isNew: true, type: "fifty_plus_under2", reason: "First time seen at this store, $50+ retail under $2" };
    if (currStage === "price_gone") return { isNew: true, type: "price_gone", reason: "First time seen at this store with clearance price gone" };
    const b0 = bandOf(curr);
    if (b0 === "clearance_75_plus" || b0 === "clearance_50_74" || b0 === "under_1") return { isNew: true, type: "new_" + b0, reason: "First time seen at this store, verified " + b0.replaceAll("_"," ") };
    const ending = clearanceEnding(curr);
    if ((ending === 2 || ending === 3) && (STAGE_RANK[currStage] || 0) >= 4) {
      return { isNew: true, type: "stage_deepen_0203", reason: "First time seen at this store at a .02/.03 clearance stage" };
    }
    return none;
  }
  const prevStage = prev.stage || stageOf(prev);
  const prevPenny = prevStage === "penny" || prevStage === "cent";
  if (currStage === "cent" && prevStage !== "cent") {
    return { isNew: true, type: "new_cent", reason: "1 cent now reported at this store, was " + prevStage };
  }
  if (currPenny && !prevPenny) {
    return { isNew: true, type: currStage === "cent" ? "new_cent" : "new_penny_fingerprint", reason: "New penny signal at this store, was " + prevStage };
  }
  if (currStage === "price_gone" && prevStage !== "price_gone" && !prevPenny) {
    return { isNew: true, type: "price_gone", reason: "Clearance price disappeared at this store" };
  }
  if (isFiftyPlusUnder2(curr) && !isFiftyPlusUnder2(prev)) {
    return { isNew: true, type: "fifty_plus_under2", reason: "$50+ retail dropped under $2 at this store" };
  }
  const currEnding = clearanceEnding(curr), prevEnding = clearanceEnding(prev);
  const currClear = num(curr.clearance), prevClear = num(prev.clearance);
  const rankDeepened = (STAGE_RANK[currStage] || 0) > (STAGE_RANK[prevStage] || 0);
  const priceDropped = currClear != null && prevClear != null && currClear < prevClear;
  // Already at a .02/.03 ending: a further price drop at the same ending
  // is not a new stage. Alert again only if the stage rank deepened.
  const already0203 = prevEnding === 2 || prevEnding === 3;
  if ((currEnding === 2 || currEnding === 3) &&
      (rankDeepened || (priceDropped && !already0203))) {
    return { isNew: true, type: "stage_deepen_0203", reason: "Clearance deepened to a ." + String(currEnding).padStart(2, "0") + " stage at this store" };
  }
  const currBand = bandOf(curr), prevBand = bandOf(prev);
  if ((currBand === "clearance_75_plus" || currBand === "clearance_50_74" || currBand === "under_1") && currBand !== prevBand && (STAGE_RANK[currStage]||0) >= (STAGE_RANK[prevStage]||0)) {
    return { isNew: true, type: "new_" + currBand, reason: "Verified clearance deepened to " + currBand.replaceAll("_"," ") + " at this store" };
  }
  return none;
}

export function enteredClearance(prev, curr) {
  if (!curr || isReviewRow(curr)) return false;
  const currClear = String(curr.status || "").toUpperCase() === "CLEARANCE" || num(curr.clearance) != null || stageOf(curr) !== "normal";
  if (!currClear) return false;
  if (!prev) return true;
  const prevClear = String(prev.status || "").toUpperCase() === "CLEARANCE" || num(prev.clearance) != null || (prev.stage && prev.stage !== "normal");
  if (!prevClear) return true;
  return (STAGE_RANK[stageOf(curr)] || 0) > (STAGE_RANK[prev.stage || stageOf(prev)] || 0);
}


// --- v6.2 accuracy upgrade ---
export const PULL_RISK_CAP = 60;
export function pullRiskClass(row) {
  const n = String((row && row.name) || "").toLowerCase();
  if (/refrigerator|freezer|washer|dryer|dishwasher|oven|range|cooktop|microwave|water heater|air conditioner|furnace/.test(n)) return "appliance pull risk";
  if (/\bgrill\b|smoker|griddle(?! insert)|pellet grill|gas grill|charcoal grill/.test(n) && !/grill cover|grill brush|grill mat/.test(n)) return "grill pull risk";
  const price = num(row && row.price);
  if (price != null && price >= 500 && /vanity|tub|shower door|patio set|sofa|mattress/.test(n)) return "large item pull risk";
  return "";
}

export function ageDays(row, now = Date.now()) {
  const seen = Date.parse((row && (row.observedAt || row.lastSeenAt)) || "");
  if (!Number.isFinite(seen)) return null;
  return Math.max(0, (now - seen) / 86400000);
}

// Markdowns land on a Monday cycle. A fingerprint first seen Mon/Tue
// right after the cycle means more than one sitting for weeks.
export function freshnessAdjustment(row, now = Date.now()) {
  const days = ageDays(row, now);
  if (days == null) return { points: -6, cap: null, label: "sighting time unknown" };
  const seen = new Date(Date.parse(row.observedAt || row.lastSeenAt));
  const dow = ["Sun", "Mon", "Tue"].indexOf(new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "America/New_York" }).format(seen));
  let points = 0; const why = [];
  if (days <= 1) { points += 5; why.push("fresh within 24 hours"); }
  else if (days <= 3) { points += 2; why.push("seen within 3 days"); }
  else if (days <= 7) { points -= 6; why.push("aging, over 3 days old"); }
  else { points -= 25; why.push("stale over 7 days, hard decay"); }
  if (days <= 3 && (dow === 1 || dow === 2)) { points += 3; why.push("fresh after Monday markdown cycle"); }
  else if (days <= 3 && dow === 0) { points += 1; why.push("seen Sunday before Monday cycle"); }
  return { points, cap: days > 7 ? 49 : null, label: why.join(", "), days };
}

// Price trajectory: clearance price shown, then price gone, then
// fingerprint is the real penny path. Fingerprint appearing from
// nowhere with no prior clearance history is weaker.
export function trajectoryAdjustment(row, history) {
  const entries = Array.isArray(history) ? history : (history && history.entries) || [];
  if (!entries.length) return { points: 0, label: "no price history yet" };
  const stage = row.stage || stageOf(row);
  const prior = entries.filter(e => e && (e.stage !== stage || num(e.clearance) !== num(row.clearance)));
  const hadClearancePrice = prior.some(e => num(e.clearance) != null && num(e.clearance) > 0.01);
  const hadPriceGone = prior.some(e => e.stage === "price_gone");
  const hadPenny = prior.some(e => e.stage === "penny" || e.stage === "cent");
  const prices = prior.map(e => num(e.clearance)).filter(v => v != null);
  const declining = prices.length >= 2 && prices[prices.length - 1] < prices[0];
  let points = 0; const why = [];
  if ((stage === "penny" || stage === "cent") && hadClearancePrice && hadPriceGone) { points += 12; why.push("full markdown path: clearance price, then price gone, then fingerprint"); }
  else if ((stage === "penny" || stage === "cent") && hadClearancePrice) { points += 9; why.push("clearance price seen before fingerprint"); }
  else if ((stage === "penny" || stage === "cent") && hadPriceGone) { points += 6; why.push("price gone seen before fingerprint"); }
  else if (stage === "price_gone" && hadClearancePrice) { points += 7; why.push("clearance price seen before price gone"); }
  else if ((stage === "penny" || stage === "cent") && !hadClearancePrice && !hadPriceGone && !hadPenny) { points -= 6; why.push("fingerprint with no prior clearance history"); }
  if (declining && num(row.clearance) != null) { points += 4; why.push("clearance price declining over time"); }
  if (hadPenny && stage !== "penny" && stage !== "cent" && num(row.clearance) != null && num(row.clearance) >= 2) { points -= 8; why.push("was fingerprint, price shown again"); }
  return { points: Math.max(-10, Math.min(14, points)), label: why.join(", ") || "price history neutral" };
}

export function appendHistory(prevHistory, row, cap = 40) {
  const entries = [...(((prevHistory && prevHistory.entries) || []))];
  const entry = { stage: row.stage || stageOf(row), price: num(row.price), clearance: num(row.clearance), at: row.observedAt || new Date().toISOString() };
  const last = entries[entries.length - 1];
  if (!last || last.stage !== entry.stage || last.clearance !== entry.clearance) entries.push(entry);
  return { key: row.store + "|" + row.sku, store: String(row.store), sku: String(row.sku), entries: entries.slice(-cap) };
}

// Known register labels from Cooper, seeded once, never overwriting
// a label Cooper records himself.
export const SEED_LABELS = [
  { key: "3844|1010206761", store: "3844", sku: "1010206761", type: "confirmed", price: 0.01, at: "2026-12-28T19:36:00.000Z", source: "seed: Cooper register confirmed Milford Dec 28 2026" },
  { key: "3812|1010206761", store: "3812", sku: "1010206761", type: "confirmed", price: 0.01, at: "2026-12-29T21:16:00.000Z", source: "seed: Cooper register confirmed Beechmont Dec 29 2026, 6 bought" },
  { key: "3844|1012594747", store: "3844", sku: "1012594747", type: "rang_normal", price: 18.03, at: "2026-12-30T21:57:00.000Z", source: "seed: Cooper rang $18.03 Milford Dec 30 2026, not penny" },
  { key: "3844|1012536687", store: "3844", sku: "1012536687", type: "associate_not_found", price: 0.01, at: "2026-12-30T22:28:00.000Z", source: "seed: associate lookup $0.01 Milford Dec 30 2026, Cooper did not find it" },
  { key: "3844|1008815239", store: "3844", sku: "1008815239", type: "rang_normal", price: 18.03, at: "2026-12-29T17:00:00.000Z", source: "seed: Bratten sink rang $18.03 Milford Dec 29 2026, not penny" }
];

export function labelOutcome(type) {
  // Only a register scan proves a price. A lookup, a tag or an empty shelf does not.
  if (type === "confirmed") return "hit";
  if (type === "rang_normal") return "miss";
  return "excluded";
}

// Score bands vs actual register outcomes. Under 30 scored labels the
// calibration is not measured yet and the popup must say so.
export function calibrationReport(labels) {
  const bands = [[0,49],[50,64],[65,74],[75,84],[85,90],[91,100]];
  const rows = bands.map(([lo,hi]) => ({ band: lo + "-" + hi, hits: 0, misses: 0, excluded: 0, hitRate: null }));
  let scored = 0;
  for (const l of labels || []) {
    const outcome = labelOutcome(l.type);
    const score = num(l.scoreAtLabel);
    if (outcome === "excluded" || score == null) { if (score != null) { const r = rows.find(r => score >= Number(r.band.split("-")[0]) && score <= Number(r.band.split("-")[1])); if (r) r.excluded++; } continue; }
    const r = rows.find(r => score >= Number(r.band.split("-")[0]) && score <= Number(r.band.split("-")[1]));
    if (!r) continue;
    scored++;
    if (outcome === "hit") r.hits++; else r.misses++;
  }
  for (const r of rows) { const n = r.hits + r.misses; r.hitRate = n ? Math.round(r.hits / n * 100) : null; }
  return { bands: rows, scoredLabels: scored, totalLabels: (labels || []).length,
    measured: scored >= 30,
    warning: scored >= 30 ? "" : "Calibration not yet measured: " + scored + " scored register labels, need 30. Scores are a ranking model, not a measured hit rate." };
}

export function labelsToCsv(labels) {
  const lines = ["store,sku,type,price,scoreAtLabel,at,source"];
  for (const l of labels || []) lines.push([l.store, l.sku, l.type, l.price ?? "", l.scoreAtLabel ?? "", l.at || "", l.source || ""].map(csvCell).join(","));
  return lines.join("\n") + "\n";
}

// Precision Hunt list: only rows worth a drive. Everything else is Watch.
export function huntEligible(row, opts = {}) {
  const threshold = opts.threshold ?? 75;
  const now = opts.now || Date.now();
  if (!row || isReviewRow(row)) return false;
  const stage = row.stage || stageOf(row);
  if (row.feedback === "confirmed") return true;
  if (stage !== "penny" && stage !== "cent") return false;
  if (["rang_normal", "not_found", "associate_not_found", "tag_price"].includes(row.feedback || "")) return false;
  if ((row.score ?? 0) < threshold) return false;
  if (pullRiskClass(row)) return false;
  const clearance = num(row.clearance);
  if (clearance != null && clearance >= 2) return false;
  const days = ageDays(row, now);
  if (days == null || days > 7) return false;
  if (!exactAisle(row.aisle) && !row.confirmedNearby) return false;
  if (!exactAisle(row.aisle) && displayStock(row) == null && days > 3) return false;
  return true;
}

// Both register pennies that were scanned first had no price and could not be ordered,
// so price_gone is not a weaker lead than the orderable fingerprint.
const SCORE_BASE = { cent: 82, penny: 55, price_gone: 55, dollar: 48, "90": 38, "75": 28, "50": 18, "25": 10, clearance: 8, normal: 5, review: 0 };

export function scoreBand(score) {
  return score >= 80 ? "very likely" : score >= 65 ? "likely" : score >= 50 ? "possible" : score >= 35 ? "watch" : "low";
}

// context: { otherPenny, otherFlagged, otherNormal, feedback, now }
export function scoreRow(row, context = {}) {
  const stage = row.stage || stageOf(row);
  const feedback = context.feedback || row.feedback || "";
  if (feedback === "confirmed") return { score: 100, band: "register confirmed", reasons: "Confirmed penny at this store by register check" };
  if (feedback === "rang_normal") return { score: 5, band: "rang normal here", reasons: "Rang normal at this store. Score dropped for this store only" };
  if (feedback === "associate_cent") return { score: 90, band: "associate lookup 1 cent", reasons: "Associate lookup showed $0.01 at this store. Not register confirmed, capped 90" };
  if (stage === "review") return { score: 0, band: "review", reasons: row.reason || "Conflicting or invalid data" };
  const reasons = [];
  let score = SCORE_BASE[stage] ?? 5;
  reasons.push(stage + " base " + score);
  const add = (n, why) => { if (n) { score += n; reasons.push((n > 0 ? "+" : "") + n + " " + why); } };
  if (exactAisle(row.aisle)) add(7, "exact aisle/bay");
  const stock = displayStock(row);
  if (stock != null && stock > 0) add(row.stockSource === "pickup_anchor" ? 8 : 5, "store stock reported " + stock);
  else if (row.availability === "limited") add(5, "limited quantity flag");
  else if (row.availability === "in_stock") add(4, "in stock flag, no quantity");
  else if (stock === 0) add(-4, "stock reported 0, penny items often show 0");
  else if (row.availability === "unavailable" || row.availability === "out_of_stock") add(-8, "unavailable flag");
  if (row.deliveryFulfillable && stage === "penny") add(3, "delivery fulfillable");
  const cat = categoryOf(row.name);
  if (cat === "faucet" || cat === "light") add(2, cat + " priority category");
  if (isFiftyPlusUnder2(row)) add(4, "$50+ retail under $2");
  const ending = clearanceEnding(row);
  if (ending === 2 || ending === 3) add(3, "clearance ending ." + String(ending).padStart(2, "0"));
  const otherPenny = context.otherPenny || 0;
  if (otherPenny >= 2) add(9, "penny signal at " + otherPenny + " other stores");
  else if (otherPenny === 1) add(5, "penny signal at 1 other store");
  else if ((context.otherFlagged || 0) >= 1) add(3, "flagged at other stores");
  const now = context.now || Date.now();
  const fresh = freshnessAdjustment(row, now);
  add(fresh.points, fresh.label);
  const traj = trajectoryAdjustment(row, context.history);
  add(traj.points, traj.label);
  if (context.confirmedNearby) add(context.confirmedNearbyPoints || 9, "register confirmed penny at a nearby store");
  else if (context.associateNearby) add(5, "associate $0.01 lookup at a nearby store");
  if (context.rangNormalElsewhere) add(context.confirmedNearby ? -10 : -20, "rang normal at another store");
  const track = context.storeTrack;
  if (track && track.total >= 3) {
    const rate = track.confirmed / track.total;
    add(Math.round((rate - 0.5) * 10), "store register track record " + track.confirmed + "/" + track.total + " confirmed");
  }
  if ((context.otherNormal || 0) >= 3) add(-8, "normal price at other stores");
  else if ((context.otherNormal || 0) >= 1) add(-4, "normal price at another store");
  const clearance = num(row.clearance);
  if (clearance != null && clearance >= 2 && score > 64) { score = 64; reasons.push("capped 64, clearance price still shown, not penny now"); }
  const pull = pullRiskClass(row);
  if (pull && score > PULL_RISK_CAP) { score = PULL_RISK_CAP; reasons.push("capped " + PULL_RISK_CAP + ", " + pull + ", often pulled before sale"); }
  else if (pull) reasons.push(pull);
  if (fresh.cap != null && score > fresh.cap) { score = fresh.cap; reasons.push("capped " + fresh.cap + ", stale over 7 days"); }
  if (!exactAisle(row.aisle) && displayStock(row) == null && (fresh.days ?? 99) > 3 && score > 49) {
    score = 49; reasons.push("capped 49, no exact aisle, stock unknown, stale");
  }
  score = Math.max(0, Math.min(90, Math.round(score)));
  if (feedback === "not_found" || feedback === "associate_not_found") {
    score = Math.min(score, 15);
    reasons.push(feedback === "associate_not_found"
      ? "associate lookup $0.01 but not found at this store, capped 15"
      : "not found at this store, capped 15");
  }
  if (feedback === "tag_price") {
    score = Math.min(score, 35);
    reasons.push("found with tag price shown, capped 35, scan decides");
  }
  return { score, band: scoreBand(score), reasons: reasons.join("; ") };
}

export function scoreRows(rows, feedbackByKey = {}, nowOrOpts = Date.now()) {
  const opts = typeof nowOrOpts === "object" && nowOrOpts !== null ? nowOrOpts : { now: nowOrOpts };
  const now = opts.now || Date.now();
  const historyByKey = opts.historyByKey || {};
  const huntThreshold = opts.huntThreshold ?? 75;
  // Store register track record from labels, and per-SKU label signals.
  const storeTrack = {}, skuLabels = {};
  for (const fb of Object.values(feedbackByKey || {})) {
    if (!fb || !fb.store) continue;
    const t = storeTrack[fb.store] = storeTrack[fb.store] || { confirmed: 0, total: 0 };
    if (fb.type === "confirmed") { t.confirmed++; t.total++; }
    else if (fb.type === "rang_normal" || fb.type === "tag_price") t.total++;
    (skuLabels[fb.sku] = skuLabels[fb.sku] || []).push(fb);
  }
  const bySku = {};
  for (const r of rows) {
    r.stage = stageOf(r);
    r.category = categoryOf(r.name);
    (bySku[r.sku] = bySku[r.sku] || []).push(r);
  }
  for (const r of rows) {
    let otherPenny = 0, otherFlagged = 0, otherNormal = 0;
    for (const o of bySku[r.sku] || []) {
      if (String(o.store) === String(r.store)) continue;
      if (o.stage === "penny" || o.stage === "cent") otherPenny++;
      else if ((STAGE_RANK[o.stage] || 0) >= 4) otherFlagged++;
      else if (o.stage === "normal") otherNormal++;
    }
    const fb = feedbackByKey[r.store + "|" + r.sku];
    const others = (skuLabels[r.sku] || []).filter(l => String(l.store) !== String(r.store));
    const confirmedNearby = others.some(l => l.type === "confirmed");
    const associateNearby = others.some(l => l.type === "associate_cent" || l.type === "associate_not_found");
    const rangNormalElsewhere = others.some(l => l.type === "rang_normal");
    const s = scoreRow(r, { otherPenny, otherFlagged, otherNormal, feedback: fb ? fb.type : "", now,
      history: historyByKey[r.store + "|" + r.sku], confirmedNearby, associateNearby,
      rangNormalElsewhere, storeTrack: storeTrack[r.store] });
    r.score = s.score;
    r.confidence = s.score;
    r.confidenceBand = s.band;
    r.confidenceReasons = s.reasons;
    r.feedback = fb ? fb.type : "";
    r.feedbackAt = fb ? (fb.at || "") : "";
    r.feedbackPrice = fb && fb.price != null ? fb.price : "";
    r.confirmedNearby = confirmedNearby;
    r.pullRisk = pullRiskClass(r);
    r.trajectory = trajectoryAdjustment(r, historyByKey[r.store + "|" + r.sku]).label;
    const days = ageDays(r, now);
    r.lastSeenAgeDays = days == null ? "" : Math.round(days * 10) / 10;
    r.huntList = huntEligible(r, { threshold: huntThreshold, now }) ? "hunt" : "watch";
  }
  return rows;
}

export function registerEstimate(row, feedback = "", now = Date.now()) {
  if (feedback === "confirmed") return "Register confirmed penny at this store";
  if (feedback === "rang_normal") return "Rang normal at this store";
  if (feedback === "not_found") return "Not found at this store";
  if (feedback === "associate_cent") return "Associate lookup showed $0.01, register not verified";
  if (feedback === "associate_not_found") return "Associate lookup $0.01, item not found at this store";
  if (feedback === "tag_price") return "Found with tag price shown, scan decides";
  const stage = row.stage || stageOf(row);
  const seen = Date.parse(row.observedAt || "");
  const ageH = Number.isFinite(seen) ? (now - seen) / 3600000 : null;
  if (stage === "review") return "Review required, sources conflict or data invalid";
  if (ageH != null && ageH > 24) return "Register price unknown, saved evidence over 24 hours old";
  if (stage === "cent") return "1 cent reported, register not verified";
  if (stage === "penny") return "Possible penny item, clearance price missing, scan decides";
  if (stage === "price_gone") return "Clearance price gone, register price unknown";
  const clearance = num(row.clearance), price = num(row.price);
  if (clearance != null) return "$" + clearance.toFixed(2) + " clearance listed, register may differ";
  if (price != null) return "$" + price.toFixed(2) + " listed";
  return "Register price unknown";
}

export function evidenceAge(row, now = Date.now()) {
  const seen = Date.parse((row && row.observedAt) || "");
  if (!Number.isFinite(seen)) return "evidence time unknown";
  const mins = Math.max(0, Math.round((now - seen) / 60000));
  if (mins < 60) return "seen " + mins + " min ago";
  const hours = Math.round(mins / 60);
  if (hours < 48) return "seen " + hours + " hours ago";
  return "seen " + Math.round(hours / 24) + " days ago";
}

export function parseSkuText(text) {
  const skus = [], map = {}, seen = new Set();
  for (const line of String(text || "").split(/\r?\n/)) {
    const cleaned = line.replace(/(\d{4})-(\d{3})-(\d{3})/g, "$1$2$3");
    const nums = cleaned.match(/\d{5,12}/g) || [];
    if (!nums.length) continue;
    const sku = cleanSku(nums[0]);
    if (!sku || sku.length < 5) continue;
    if (!seen.has(sku)) { seen.add(sku); skus.push(sku); }
    if (nums[1] && nums[1].length >= 8) map[sku] = nums[1];
  }
  return { skus, map };
}

function csvCell(v) {
  if (v == null) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function rowsToCsv(rows, feedbackByKey = {}, opts = {}) {
  scoreRows(rows, feedbackByKey, opts);
  const lines = [CSV_HEADER];
  for (const r of rows) {
    const pct = pctOff(r);
    lines.push([
      r.store, r.sku, r.itemId || "", r.name || "", r.price ?? "", r.clearance ?? "",
      r.status || "", r.penny ? "true" : "false", exactAisle(r.aisle) ? r.aisle : "",
      displayStock(r) ?? "", displayStock(r) == null ? "" : (r.pickupQty ?? ""), r.availability || "unknown",
      r.isInStock ?? "", r.isLimitedQuantity ?? "",
      r.stage === "penny" || r.stage === "cent" ? "true" : "false",
      isFiftyPlusUnder2(r) ? "true" : "false",
      pct != null && pct >= 75 ? "true" : "false",
      pct ?? "", r.stage, r.confidence, r.confidenceBand, r.confidenceReasons,
      r.stockSource || "unknown", r.stockLocationId || "", r.rawPickupQty ?? "",
      r.deliveryFulfillable ? "true" : "false", r.pickupFulfillable ? "true" : "false",
      r.observedAt || "", r.source || "", r.aisleObservedAt || "", r.aisleSource || "",
      r.score, r.category || "", r.isNew ? "true" : "false", r.transition || "",
      r.feedback || "", locationLabel(r), registerEstimate(r, r.feedback || ""),
      r.huntList || "watch", r.pullRisk || "", r.trajectory || "", r.feedbackPrice ?? "", r.lastSeenAgeDays ?? "", bandOf(r), verifiedPricePair(r) ? verifiedPricePair(r).pct : "", verifiedPricePair(r) ? verifiedPricePair(r).was : "", num(r.clearance) ?? (stageOf(r)==="cent" ? 0.01 : ""), num(r.price) ?? "", verifiedPricePair(r) ? "true" : "false", bandOf(r),
      r.model || "", r.upc || "", r.photoUrl || "", r.url || ""
    ].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

export function notificationSummary(finds, storeName = {}, opts = {}) {
  if (!finds || !finds.length) return null;
  const byStore = {};
  for (const f of finds) byStore[f.store] = (byStore[f.store] || 0) + 1;
  const topStores = Object.entries(byStore).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([store, n]) => (storeName[store] || ("Store " + store)) + " " + n).join(", ");
  const top = [...finds].sort((a, b) => (b.score || 0) - (a.score || 0) || (num(b.price) || 0) - (num(a.price) || 0))[0];
  return {
    title: finds.length + " new penny " + (finds.length === 1 ? "find" : "finds"),
    message: (opts.staleDays ? "Baseline was " + opts.staleDays + " days old, some finds may not be fresh. " : "") + topStores + ". Top: " + (top.name || ("SKU " + top.sku)) + " at " +
      (storeName[top.store] || ("Store " + top.store)) + ", " + locationLabel(top) +
      ", score " + (top.score ?? "") + "%. Scan decides."
  };
}

function parseTime(t) {
  const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return { h: 7, min: 0 };
  return { h: Math.min(23, Number(m[1])), min: Math.min(59, Number(m[2])) };
}

export function nextDaily(time, now = new Date()) {
  const { h, min } = parseTime(time);
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}

export function nextWeekly(day, time, now = new Date()) {
  const { h, min } = parseTime(time);
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  let add = (day - d.getDay() + 7) % 7;
  if (add === 0 && d <= now) add = 7;
  d.setDate(d.getDate() + add);
  return d;
}

export function nextWatch(settings, now = new Date()) {
  const start = parseTime(settings.watchStart), end = parseTime(settings.watchEnd);
  const every = Math.min(12, Math.max(1, Math.round(Number(settings.watchEveryHours) || 3)));
  const startMin = start.h * 60 + start.min, endMin = end.h * 60 + end.min;
  // Window length in minutes. End before start means the window crosses
  // midnight (for example 21:00 to 03:00). Equal start and end is one slot.
  const span = endMin >= startMin ? endMin - startMin : endMin + 1440 - startMin;
  const slots = [];
  for (let dayOffset = -1; dayOffset <= 1; dayOffset++) {
    for (let off = 0; off <= span; off += every * 60) {
      const d = new Date(now);
      d.setDate(d.getDate() + dayOffset);
      d.setHours(0, startMin + off, 0, 0);
      slots.push(d);
    }
  }
  slots.sort((a, b) => a - b);
  return slots.find(d => d > now) || nextDaily(settings.watchStart, now);
}

export function schedulePlan(settings, now = new Date()) {
  const plan = [];
  if (settings.deepSunEnabled) plan.push({ alarm: "deep-sun", type: "deep", when: nextWeekly(0, settings.deepSunTime, now) });
  if (settings.deepMonEnabled) plan.push({ alarm: "deep-mon", type: "deep", when: nextWeekly(1, settings.deepMonTime, now) });
  if (settings.morningEnabled) plan.push({ alarm: "morning", type: "morning", when: nextDaily(settings.morningTime, now) });
  if (settings.watchEnabled) plan.push({ alarm: "watch", type: "watch", when: nextWatch(settings, now) });
  return plan;
}

const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
function clampInt(v, lo, hi, fallback) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

// Settings from storage or the form are never trusted raw. Bad times fall
// back to defaults, caps and speed are clamped, unknown stores drop out.
export function sanitizeSettings(raw, validStoreIds = null) {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  for (const key of ["deepSunTime", "deepMonTime", "morningTime", "watchStart", "watchEnd"]) {
    if (!TIME_RE.test(String(s[key] || ""))) s[key] = DEFAULT_SETTINGS[key];
  }
  s.concurrency = clampInt(s.concurrency, 1, 6, DEFAULT_SETTINGS.concurrency);
  s.watchEveryHours = clampInt(s.watchEveryHours, 1, 12, 3);
  s.watchCap = clampInt(s.watchCap, 50, 3000, 800);
  if (s.scanMode !== "clearance") s.scanMode = "all";
  s.huntThreshold = clampInt(s.huntThreshold, 50, 95, 75);
  for (const key of ["deepLookupCap", "morningLookupCap", "watchLookupCap"]) {
    s[key] = clampInt(s[key], 0, 5000, DEFAULT_SETTINGS[key]);
  }
  if (s.morningScope !== "hot") s.morningScope = "full";
  for (const key of ["notifications", "autoDownload", "deepSunEnabled", "deepMonEnabled",
    "morningEnabled", "watchEnabled", "deepAisleUnmapped", "morningAisleUnmapped",
    "watchAisleUnmapped", "requireSignIn"]) s[key] = !!s[key];
  const stores = Array.isArray(s.enabledStores) ? s.enabledStores.map(String) : [];
  s.enabledStores = [...new Set(validStoreIds ? stores.filter(id => validStoreIds.includes(id)) : stores)];
  delete s.radiusPreset;
  return s;
}

// A store with no priced state yet is a baseline store. Its first-scan
// finds are recorded but must not flood alerts, because
// first sighting is not the same as genuinely new.
export function storeHasPricedState(rows, store) {
  return (rows || []).some(r => String(r.store) === String(store) && r.status !== "AISLEBAY");
}

// Days since the last finished run, when that gap makes the diff stale.
export function staleBaselineDays(lastFinishedAt, now = Date.now(), thresholdDays = 7) {
  const t = Date.parse(lastFinishedAt || "");
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now - t) / 86400000);
  return days >= thresholdDays ? days : null;
}

const ALARM_TYPE = { "deep-sun": "deep", "deep-mon": "deep", morning: "morning", watch: "watch" };
const TYPE_PRIORITY = { deep: 0, morning: 1, watch: 2 };

// Alarms that came due while Chrome was closed. Deep wins over morning
// wins over watch, so one catch-up run covers the missed window.
export function overdueAlarm(alarms, now = Date.now()) {
  const due = (alarms || [])
    .filter(a => ALARM_TYPE[a.name] && a.scheduledTime <= now)
    .map(a => ({ name: a.name, type: ALARM_TYPE[a.name], when: a.scheduledTime }))
    .sort((a, b) => TYPE_PRIORITY[a.type] - TYPE_PRIORITY[b.type] || a.when - b.when);
  return due[0] || null;
}

// One queued run per type. A scan that comes due during another scan is
// queued, never dropped, and deep runs before morning before watch.
export function enqueueRun(queue, type) {
  const q = Array.isArray(queue) ? queue.filter(t => TYPE_PRIORITY[t] != null) : [];
  if (TYPE_PRIORITY[type] != null && !q.includes(type)) q.push(type);
  return q.sort((a, b) => TYPE_PRIORITY[a] - TYPE_PRIORITY[b]);
}
export function dequeueRun(queue) {
  const q = enqueueRun(queue, null);
  return { type: q[0] || null, rest: q.slice(1) };
}

// Retention: seen finds older than 90 days and runs past the newest 200
// are safe to delete. Unseen finds are never pruned.
export function pruneSelection(finds, runs, now = Date.now()) {
  const cutoff = now - 90 * 86400000;
  const findIds = (finds || [])
    .filter(f => f.seen && f.id != null && Date.parse(f.foundAt || "") < cutoff)
    .map(f => f.id);
  const sortedRuns = [...(runs || [])]
    .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
  const runIds = sortedRuns.slice(200).map(r => r.id);
  return { findIds, runIds };
}

export function mergeCatalog(builtin, extra) {
  return [...new Set([...(builtin || []), ...(extra || [])].map(cleanSku).filter(Boolean))];
}

// --- PennyScope Scan Connector import validation ---
// Home Depot store SKUs are 6 digits (older) or 10 digits (current,
// often written 1234-567-890). A 12-digit number is a UPC, a 9-digit
// number is usually an Internet itemId. Neither is a SKU, reject both.
export function upcCheckDigitOk(code) {
  const s = String(code || "");
  if (!/^\d{12}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 11; i++) sum += Number(s[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(s[11]);
}

export function validateSkuImport(text, existing = []) {
  const have = new Set((existing || []).map(cleanSku));
  const added = [], already = [], rejected = [];
  const seenAdded = new Set(), seenAlready = new Set();
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const dashed = line.replace(/(\d{4})-(\d{3})-(\d{3})/g, "$1$2$3");
    const tokens = dashed.match(/\d{5,14}/g) || [];
    if (!tokens.length) { rejected.push({ value: line.slice(0, 40), reason: "no number found" }); continue; }
    let sku = null;
    for (const t of tokens) {
      const c = cleanSku(t);
      if (c.length === 6 || c.length === 10) { sku = c; break; }
    }
    if (!sku) {
      const t = tokens[0];
      const reason = t.length === 12 ? (upcCheckDigitOk(t) ? "12-digit UPC, not a SKU" : "12 digits, not a SKU") :
        t.length === 9 ? "9 digits, looks like an Internet itemId, not a SKU" :
        t.length + " digits, not a 6 or 10 digit store SKU";
      rejected.push({ value: t, reason });
      continue;
    }
    if (have.has(sku)) { if (!seenAlready.has(sku)) { seenAlready.add(sku); already.push(sku); } }
    else if (!seenAdded.has(sku)) { seenAdded.add(sku); added.push(sku); }
    else if (!seenAlready.has(sku)) { seenAlready.add(sku); already.push(sku); }
  }
  return { added, already, rejected };
}

// Header-only CSV guard. An export with zero data rows must never
// download as a silent empty file.
export function csvExportGuard(rows) {
  const n = (rows || []).length;
  if (n > 0) return { ok: true, rows: n };
  return { ok: false, rows: 0, message: "No new finds to export. Download the full results CSV instead." };
}

// What the full export carries: every deal, plus rows that used to be one, so
// the app can retire a lead whose price went back to normal.
export function exportRows(rows, historyByKey = {}, mode = "all") {
  const wasDeal = r => ((historyByKey[r.store + "|" + r.sku] || {}).entries || []).some(e => e.stage && e.stage !== "normal");
  return (rows || []).filter(r => r.status !== "AISLEBAY" && (isFlagged(r) || wasDeal(r)))
    .filter(r => mode !== "clearance" || !["penny", "cent", "price_gone"].includes(stageOf(r)));
}

// Products already on a homedepot.com page the person opened. Runs inside that
// page, reads what it holds and sends no request.
export function readPageProducts() {
  const out = new Map();
  const note = p => { const o = out.get(p.itemId) || {}; for (const k in p) if (p[k] != null && p[k] !== "") o[k] = p[k]; out.set(p.itemId, o); };
  const img = u => String(u || "").replace("<SIZE>", "600");
  const state = window.__APOLLO_STATE__ || {};
  for (const p of Object.values(state)) {
    const ids = p && p.identifiers;
    if (!ids || !p.itemId || !ids.storeSkuNumber) continue;
    const args = name => Object.keys(p).filter(k => k.startsWith(name + "(")).map(k => { const m = k.match(/"storeId":"(\d+)"/); return { store: m && m[1], v: p[k] }; }).filter(x => x.store && x.v);
    const price = args("pricing")[0], ful = args("fulfillment").find(x => !price || x.store === price.store);
    const opts = (ful && ful.v.fulfillmentOptions) || [], media = p.media && p.media.images && p.media.images[0];
    note({ itemId: String(p.itemId), sku: String(ids.storeSkuNumber), name: ids.productLabel, model: ids.modelNumber, upc: ids.upc,
      photoUrl: img(media && media.url), store: price && price.store, price: price && price.v.value,
      clearance: price && price.v.clearance ? price.v.clearance.value : null, status: ful && ful.v.anchorStoreStatusType,
      penny: !!(price && ful && ful.v.anchorStoreStatusType === "CLEARANCE" && !price.v.clearance && opts.some(o => o.fulfillable)) });
  }
  return [...out.values()].filter(p => /^(\d{6}|\d{10})$/.test(String(p.sku).replace(/^0+/, "")));
}

// Home Depot list pages the person adds to the scan.
export function hdListUrl(v) {
  try {
    const u = new URL(v);
    if (u.origin !== "https://www.homedepot.com" || !/^\/(b|s|c)\/./.test(u.pathname)) return "";
    u.searchParams.delete("Nao"); u.hash = "";
    return u.href;
  } catch { return ""; }
}
export const hdPageUrl = (url, page) => { const u = new URL(url); if (page) u.searchParams.set("Nao", String(page * 24)); return u.href; };

// Runs inside a store page. Says why the store refused, or nothing.
export function pageRefusal() {
  const nav = performance.getEntriesByType("navigation")[0], status = (nav && nav.responseStatus) || 0;
  if (status === 403 || status === 429) return "HTTP " + status;
  const text = (document.title || "") + " " + ((document.body && document.body.innerText) || "").slice(0, 1500);
  return /access denied|pardon our interruption|are you a robot|verify you are (a )?human|unusual traffic/i.test(text) ? "a check page" : "";
}
