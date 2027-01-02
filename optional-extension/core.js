// PennyTool v6 Monitor core logic. Pure functions, shared by the service
// worker, dashboard, and unit tests. No Chrome APIs in this file.
// Rules carried from v5 and MAC Penny Scanner V7:
// - A penny fingerprint is not register confirmation. Register scan decides.
// - Scores move in 1 percent steps. Unconfirmed cap 90. 100 only when
//   Cooper records Confirmed penny at that exact store.
// - Rang normal drops that store to 5. Conflicts and invalid prices go to
//   Review, never to the alert list.
// - EXACT aisle/bay only when Home Depot returned both. Otherwise SEARCH.
//   Aisle and bay are never invented.
// - Suspect online aggregate stock shows as Stock unknown.

export const CSV_HEADER = "store,sku,itemId,name,price,clearance,status,penny,aisle,stockQty,pickupQty,availability,isInStock,isLimitedQuantity,flagPennyFingerprint,flag50PlusUnder2,flagDeep75,pctOff,stage,confidence,confidenceBand,confidenceReasons,stockSource,stockLocationId,rawPickupQty,deliveryFulfillable,pickupFulfillable,observedAt,source,aisleObservedAt,aisleSource,score,category,isNew,transition,feedback,locationLabel,registerEstimate,retailer,lastClearance,lastClearanceAt";

export const DEFAULT_SETTINGS = {
  enabledStores: ["3844","3812","3832","3813","2323","3823","3821","3868","3814","2324","3822","3861","2306","3863","3857","3854","3855","3856","3843"],
  areaMode: "site",
  zip: "45150", radius: 50, remoteScans: true, discovery: true, topics: "",
  concurrency: 4,
  notifications: true,
  autoDownload: true,
  macSync: true,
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
  deepLookupCap: 1200,
  morningLookupCap: 200,
  watchLookupCap: 0,
  deepAisleUnmapped: true,
  morningAisleUnmapped: false,
  watchAisleUnmapped: false,
  requireSignIn: false,
  clearanceEnabled: true,
  clearanceEveryHours: 4,
  clearanceInDeep: true,
  lowesEnabled: true,
  lowesEveryHours: 6,
  lowesPages: 30,
  lowesChecks: 25,
  lowesStores: "",
  autoResume: true,
  siteUrl: "",
  settingsVersion: 7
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
  if (!row || row.stockSource === "suspect_online_aggregate" ||
      (row.stockLocationId && String(row.stockLocationId).padStart(4,"0")!==String(row.store).padStart(4,"0")) ||
      ["out_of_stock","unavailable"].includes(row.availability)) return null;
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
  if (price === 0 || clearance === 0 || (row.penny && clearance != null && clearance !== 0.01)) return true;
  if (price != null && clearance != null && clearance > price) return true;
  return false;
}

export function stageOf(row) {
  if (!row) return "normal";
  if (isReviewRow(row)) return "review";
  const price = num(row.price), clearance = num(row.clearance);
  const cents = row.retailer === "lowes" && !row.unit ? 0.02 : 0.01;
  if ((clearance > 0 && clearance <= cents) || (price > 0 && price <= cents)) return "cent";
  const status = String(row.status || "").toUpperCase();
  if (status === "CLEARANCE" && clearance == null) {
    // Live responses show many clearance items with no store price that are
    // simply shipped from a warehouse. Two things separate a real lead: this
    // store showed a markdown before and it is gone, or units are on its shelf.
    if (num(row.lastClearance) != null) return "price_gone";
    if (num(displayStock(row)) > 0) return "penny";
    return "unpriced";
  }
  if (price > 0 && clearance != null) {
    if (price >= 50 && clearance < 2) return "dollar";
    // Retail halves like $22.74 of $45.47 are 49.99 percent. Round first.
    const pct = Math.round((1 - clearance / price) * 100) / 100;
    if (pct >= 0.9) return "90";
    if (pct >= 0.75) return "75";
    if (pct >= 0.5) return "50";
    if (pct >= 0.25) return "25";
  }
  if (status === "CLEARANCE" || clearance != null) return "clearance";
  return "normal";
}

export const STAGE_RANK = { review: -1, normal: 0, unpriced: 1, clearance: 1, "25": 2, "50": 3, "75": 4, "90": 5, dollar: 6, price_gone: 7, penny: 8, cent: 9 };

export function pctOff(row) {
  const price = num(row && row.price), clearance = num(row && row.clearance);
  if (!(price > 0) || clearance == null) return null;
  return Math.round((1 - clearance / price) * 100);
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
  return ["cent", "penny", "price_gone", "dollar", "90", "75"].includes(stage);
}

export function isHotRow(row) {
  if (!row || isReviewRow(row)) return false;
  const stage = stageOf(row);
  if (["cent", "penny", "price_gone", "dollar", "90", "75"].includes(stage)) return true;
  const ending = clearanceEnding(row);
  if (ending === 2 || ending === 3) return true;
  if (isFiftyPlusUnder2(row)) return true;
  const cat = categoryOf(row.name);
  if ((cat === "faucet" || cat === "light") &&
      (String(row.status || "").toUpperCase() === "CLEARANCE" || num(row.clearance) != null)) return true;
  return false;
}

// 2 cent amounts only mean removal at Lowe's.
export function centText(row) {
  const amount = [num(row && row.clearance), num(row && row.price)].filter(v => v > 0).sort((a, b) => a - b)[0];
  return amount === 0.02 ? "2 cents" : "1 cent";
}
export function storeLabel(store, names = {}) {
  const id = String(store || "");
  return names[id] || (/^L\d{4}$/.test(id) ? "Lowe's " + id.slice(1) : "Store " + id);
}

export function hotReason(row) {
  const stage = stageOf(row);
  if (stage === "cent") return centText(row) + " reported";
  if (stage === "penny") return "penny fingerprint";
  if (stage === "price_gone") return "price gone";
  if (stage === "dollar") return "$50+ under $2";
  if (stage === "90" || stage === "75") return stage + "% clearance stage";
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
  if (prev && num(curr.clearance) == null && num(curr.lastClearance) == null && num(prev.clearance) > 0) curr = { ...curr, lastClearance: prev.clearance };
  const currStage = stageOf(curr);
  const currPenny = currStage === "penny" || currStage === "cent";
  if (!prev) {
    if (currPenny) return { isNew: true, type: currStage === "cent" ? "new_cent" : "new_penny_fingerprint", reason: "First time seen at this store with a penny signal" };
    if (isFiftyPlusUnder2(curr)) return { isNew: true, type: "fifty_plus_under2", reason: "First time seen at this store, $50+ retail under $2" };
    if (currStage === "price_gone") return { isNew: true, type: "price_gone", reason: "First time seen at this store with clearance price gone" };
    const ending = clearanceEnding(curr);
    if ((ending === 2 || ending === 3) && (STAGE_RANK[currStage] || 0) >= 4) {
      return { isNew: true, type: "stage_deepen_0203", reason: "First time seen at this store at a .02/.03 clearance stage" };
    }
    if (["90","75"].includes(currStage)) return {isNew:true,type:"deep_clearance",reason:"First local markdown of at least 75%"};
    return none;
  }
  const prevStage = prev.stage || stageOf(prev);
  const prevPenny = prevStage === "penny" || prevStage === "cent";
  if (currStage === "cent" && prevStage !== "cent") {
    return { isNew: true, type: "new_cent", reason: centText(curr) + " now reported at this store, was " + prevStage };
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
  if(currPenny && prevPenny && displayStock(curr)>0 && !(displayStock(prev)>0))
    return {isNew:true,type:"pickup_returned",reason:"Matching pickup stock appeared for a penny lead"};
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
  if (["90","75"].includes(currStage) && rankDeepened)
    return {isNew:true,type:"deep_clearance",reason:"New "+currStage+"% local markdown stage"};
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

const SCORE_BASE = { cent: 82, penny: 50, price_gone: 52, dollar: 48, "90": 38, "75": 28, "50": 18, "25": 10, clearance: 8, unpriced: 6, normal: 5, review: 0 };

export function scoreBand(score) {
  return score >= 80 ? "very likely" : score >= 65 ? "likely" : score >= 50 ? "possible" : score >= 35 ? "watch" : "low";
}

// context: { otherPenny, otherFlagged, otherNormal, feedback, now }
export function scoreRow(row, context = {}) {
  const stage = row.stage || stageOf(row);
  const feedback = context.feedback || row.feedback || "";
  if (feedback === "confirmed") return { score: 100, band: "register confirmed", reasons: "Confirmed penny at this store by register check" };
  if (feedback === "rang_normal") return { score: 5, band: "rang normal here", reasons: "Rang normal at this store. Score dropped for this store only" };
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
  if (row.deliveryFulfillable && stage === "penny" && !(stock>0)) add(-8, "delivery flag without positive pickup quantity");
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
  const seen = Date.parse(row.observedAt || "");
  if (Number.isFinite(seen)) {
    const ageH = Math.max(0, (now - seen) / 3600000);
    if (ageH <= 2) add(5, "fresh observation");
    else if (ageH <= 24) add(2, "seen within 24 hours");
    else if (ageH > 24 * 7) add(-18, "stale over 7 days");
    else if (ageH > 24) add(-8, "stale over 24 hours");
  }
  if ((context.otherNormal || 0) >= 3) add(-8, "normal price at other stores");
  else if ((context.otherNormal || 0) >= 1) add(-4, "normal price at another store");
  const clearance = num(row.clearance);
  if (clearance != null && clearance >= 2 && score > 65) { score = 65; reasons.push("capped 65, clearance price still shown at $2 or more"); }
  score = Math.max(0, Math.min(90, Math.round(score)));
  if (feedback === "not_found") {
    score = Math.min(score, 15);
    reasons.push("not found at this store, capped 15");
  }
  return { score, band: scoreBand(score), reasons: reasons.join("; ") };
}

export function scoreRows(rows, feedbackByKey = {}, now = Date.now()) {
  const bySku = {};
  for (const r of rows) {
    r.stage = stageOf(r);
    r.category = categoryOf(r.name);
    const k = (r.retailer || "homedepot") + r.sku;
    (bySku[k] = bySku[k] || []).push(r);
  }
  for (const r of rows) {
    let otherPenny = 0, otherFlagged = 0, otherNormal = 0;
    for (const o of bySku[(r.retailer || "homedepot") + r.sku] || []) {
      if (String(o.store) === String(r.store)) continue;
      if (!(Date.parse(o.observedAt) >= now-86400000) || Date.parse(o.observedAt)>now) continue;
      if (o.stage === "penny" || o.stage === "cent") otherPenny++;
      else if ((STAGE_RANK[o.stage] || 0) >= 4) otherFlagged++;
      else if (o.stage === "normal") otherNormal++;
    }
    const record = feedbackByKey[r.store + "|" + r.sku];
    const fb = record && (!record.at || (Date.parse(record.at) <= now && now-Date.parse(record.at)<=86400000 &&
      Date.parse(record.at)>=Date.parse(r.observedAt||""))) ? record : null;
    r.feedback = "";
    const s = scoreRow(r, { otherPenny, otherFlagged, otherNormal, feedback: fb ? fb.type : "", now });
    r.score = s.score;
    r.confidence = s.score;
    r.confidenceBand = s.band;
    r.confidenceReasons = s.reasons;
    r.feedback = fb ? fb.type : "";
    r.feedbackAt = fb ? (fb.at || "") : "";
  }
  return rows;
}

export function registerEstimate(row, feedback = "", now = Date.now()) {
  if (feedback === "confirmed") return "Register confirmed penny at this store";
  if (feedback === "rang_normal") return "Rang normal at this store";
  if (feedback === "not_found") return "Not found at this store";
  const stage = row.stage || stageOf(row);
  const seen = Date.parse(row.observedAt || "");
  const ageH = Number.isFinite(seen) ? (now - seen) / 3600000 : null;
  if (stage === "review") return "Review required, sources conflict or data invalid";
  if (ageH != null && ageH > 24) return "Register price unknown, saved evidence over 24 hours old";
  if (stage === "cent") return centText(row) + " reported, register not verified";
  if (stage === "penny") return "Possible penny item, on the shelf with no clearance price, scan decides";
  if (stage === "unpriced") return "On clearance with no price at this store and none on the shelf";
  if (stage === "price_gone") return "Clearance price gone" + (num(row.lastClearance) != null ? ", last seen $" + num(row.lastClearance).toFixed(2) : "") + ", register price unknown";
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
    const nums = cleaned.trim().match(/^(?:store\s*)?(?:sku\s*#?\s*:?\s*)?"?(\d{10}|\d{6})"?(?:[,\t ]+"?(\d{9})"?)?\s*$/i)?.slice(1) || [];
    if (!nums.length) continue;
    const sku = nums[0];
    if (!sku || !/^(?:\d{6}|\d{10})$/.test(sku) || /^0+$/.test(sku)) continue;
    if (!seen.has(sku)) { seen.add(sku); skus.push(sku); }
    if (nums[1] && nums[1].length >= 8) map[sku] = nums[1];
  }
  return { skus, map };
}

function csvCell(v) {
  if (v == null) return "";
  const s = String(v);
  if (/^\s*[=+@-]/.test(s)) return String.fromCharCode(34,39) + s.replace(/"/g, '""') + '"';
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function rowsToCsv(rows, feedbackByKey = {}) {
  scoreRows(rows, feedbackByKey);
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
      r.retailer || "homedepot", r.lastClearance ?? "", r.lastClearanceAt || ""
    ].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

export function notificationSummary(finds, storeName = {}, opts = {}) {
  if (!finds || !finds.length) return null;
  const byStore = {};
  for (const f of finds) byStore[f.store] = (byStore[f.store] || 0) + 1;
  const topStores = Object.entries(byStore).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([store, n]) => storeLabel(store, storeName) + " " + n).join(", ");
  const top = [...finds].sort((a, b) => (b.score || 0) - (a.score || 0) || (num(b.price) || 0) - (num(a.price) || 0))[0];
  return {
    title: finds.length + (finds.every(f=>stageOf(f)==="cent") ? " new penny listing" : " new clearance or penny lead") + (finds.length===1?"":"s"),
    message: (opts.staleDays ? "Baseline was " + opts.staleDays + " days old, some finds may not be fresh. " : "") + topStores + ". Top: " + (top.name || ("SKU " + top.sku)) + " at " +
      storeLabel(top.store, storeName) + ", " + locationLabel(top) +
      ", score " + (top.score ?? "") + "/100. Scan decides."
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
  // Sweeps run a few minutes off the watch slots so they queue less often.
  const spaced = (hours, shift) => new Date(nextWatch({ ...settings, watchEveryHours: hours }, new Date(now.getTime() - shift * 60000)).getTime() + shift * 60000);
  if (settings.clearanceEnabled) plan.push({ alarm: "clearance", type: "clearance", when: spaced(settings.clearanceEveryHours, 20) });
  if (settings.lowesEnabled) plan.push({ alarm: "lowes", type: "lowes", when: spaced(settings.lowesEveryHours, 40) });
  if (settings.deepSunEnabled) plan.push({ alarm: "deep-sun", type: "deep", when: nextWeekly(0, settings.deepSunTime, now) });
  if (settings.deepMonEnabled) plan.push({ alarm: "deep-mon", type: "deep", when: nextWeekly(1, settings.deepMonTime, now) });
  if (settings.morningEnabled) plan.push({ alarm: "morning", type: "morning", when: nextDaily(settings.morningTime, now) });
  if (settings.watchEnabled) plan.push({ alarm: "watch", type: "watch", when: nextWatch(settings, now) });
  return plan;
}

export function cleanSiteUrl(value) {
  try {
    const u = new URL(String(value || "").trim());
    const local = ["localhost", "127.0.0.1"].includes(u.hostname);
    return (u.protocol === "https:" || (u.protocol === "http:" && local)) && !u.username && !u.password ? u.origin + "/" : "";
  } catch { return ""; }
}

// After a block the scanner waits, then tries once. Each new block waits
// longer. Nothing works around the block itself.
export function resumeAt(ck) {
  if (!ck || ck.status !== "blocked") return null;
  const at = Number(ck.blockedAt) || Date.parse(ck.updatedAt || "");
  const hours = [6, 12, 24][Math.min(2, Math.max(0, (ck.blockCount || 1) - 1))];
  return Number.isFinite(at) ? at + hours * 3600000 : null;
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
  for (const key of ["deepLookupCap", "morningLookupCap", "watchLookupCap"]) {
    s[key] = clampInt(s[key], 0, 5000, DEFAULT_SETTINGS[key]);
  }
  if (!["site","zip","manual"].includes(s.areaMode)) s.areaMode="site";
  if (raw && !raw.areaMode && Array.isArray(raw.enabledStores) &&
      !(raw.enabledStores.length===18 && DEFAULT_SETTINGS.enabledStores.slice(0,18).every(id=>raw.enabledStores.includes(id)))) s.areaMode="manual";
  if (!/^\d{5}$/.test(s.zip)) s.zip="45150";
  if (![5,10,15,25,35,50,75,100].includes(s.radius)) s.radius=50;
  s.topics=String(s.topics||"").slice(0,800);
  // Prices load without an account, so a signed-out tab no longer has to stop a scan.
  if (raw && !(raw.settingsVersion >= 7)) s.requireSignIn = false;
  s.settingsVersion = 7;
  s.clearanceEveryHours = clampInt(s.clearanceEveryHours, 2, 12, 4);
  s.lowesEveryHours = clampInt(s.lowesEveryHours, 3, 12, 6);
  s.lowesPages = clampInt(s.lowesPages, 1, 120, 30);
  s.lowesChecks = clampInt(s.lowesChecks, 0, 100, 25);
  s.lowesStores = [...new Set(String(s.lowesStores || "").match(/\b\d{1,4}\b/g) || [])].filter(x => Number(x) > 0).map(x => x.padStart(4, "0")).slice(0, 12).join(", ");
  s.siteUrl = cleanSiteUrl(s.siteUrl);
  s.discovery=!!s.discovery; s.remoteScans=!!s.remoteScans;
  if (s.morningScope !== "hot") s.morningScope = "full";
  for (const key of ["notifications", "autoDownload", "macSync", "deepSunEnabled", "deepMonEnabled",
    "morningEnabled", "watchEnabled", "deepAisleUnmapped", "morningAisleUnmapped",
    "watchAisleUnmapped", "requireSignIn", "clearanceEnabled", "clearanceInDeep", "lowesEnabled", "autoResume"]) s[key] = !!s[key];
  const stores = Array.isArray(s.enabledStores) ? s.enabledStores.map(String) : [];
  s.enabledStores = [...new Set(validStoreIds ? stores.filter(id => validStoreIds.includes(id)) : stores)];
  delete s.radiusPreset;
  return s;
}

// A store with no priced state yet is a baseline store. Its first-scan
// finds are recorded for the dashboard but must not flood alerts, because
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

const ALARM_TYPE = { "deep-sun": "deep", "deep-mon": "deep", morning: "morning", watch: "watch", clearance: "clearance", lowes: "lowes" };
const TYPE_PRIORITY = { deep: 0, morning: 1, clearance: 2, lowes: 3, discovery: 4, watch: 5 };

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
  return [...new Set([...(builtin || []), ...(extra || [])].map(x=>String(x).trim()).filter(x=>/^(?:\d{6}|\d{10})$/.test(x) && !/^0+$/.test(x)))];
}
