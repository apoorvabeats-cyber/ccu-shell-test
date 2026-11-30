/* Simulated patient snapshot, schema v1: the read-only copy of a Command Center patient that can be handed to the Teams (MDT) room.

   Pure functions, no DOM and no storage, so the same file runs in Node tests, the Command Center page and the shell.
   Nothing here touches the clinical engines. The engine keeps its own small copy of the room-level check (validateCtx) because
   it is spliced into the app bundle as one block and cannot import this file; a parity test keeps the two in step.

   Rules this file enforces:
   - synthetic data only (synthetic must be true; names must look like a name, with no digits; identifier-like text is dropped or refused)
   - an allow-listed copy: unknown keys, __proto__ and friends are never carried over
   - every number is checked against a plausible range and rounded to one canonical precision
   - a failure never repairs by guessing: a required problem refuses the snapshot, an optional problem drops only that field */

export const SCHEMA_VERSION = 1;
export const KIND = "ccu.sim-snapshot";
export const SOURCE = "command";
export const MAX_BYTES = 700;            // a whole snapshot, compact JSON, UTF-8
export const MAX_CTX_BYTES = 420;        // the trimmed copy that rides inside a room scenario
export const MAX_AGE_MS = 10 * 60 * 1000;
export const MAX_FUTURE_MS = 5000;       // allowed clock difference between two pages of the same browser

/* The 16 Command Center diagnoses, keyed by the display string the page stores. caseId is the MDT pool case that matches; fit says how well. */
export const DX_MAP = Object.freeze([
  { cc: "ards", dx: "ARDS", caseId: "ards", fit: "exact" },
  { cc: "asthma", dx: "Severe asthma", caseId: "asthma", fit: "exact" },
  { cc: "copd", dx: "COPD, hypercapnic failure", caseId: "copd", fit: "exact" },
  { cc: "pe", dx: "Massive pulmonary embolism", caseId: "pe", fit: "exact" },
  { cc: "pedema", dx: "Hypertensive pulmonary edema", caseId: "pedema", fit: "exact" },
  { cc: "cardiogenic", dx: "Cardiogenic shock", caseId: "cardiogenic", fit: "exact" },
  { cc: "aki", dx: "AKI, hyperkalemia", caseId: "aki", fit: "exact" },
  { cc: "dka", dx: "DKA", caseId: "dka", fit: "exact" },
  { cc: "tbi", dx: "Severe TBI", caseId: "tbi", fit: "exact" },
  { cc: "status", dx: "Status epilepticus", caseId: "status", fit: "exact" },
  { cc: "varices", dx: "Variceal bleed", caseId: "varices", fit: "exact" },
  { cc: "septic-shock", dx: "Septic shock", caseId: "clabsi", fit: "approx" },   // urosepsis against a central-line infection: disclosed to the host as approximate
  { cc: "svt", dx: "Regular SVT", caseId: null, fit: "none" },
  { cc: "bradycardia", dx: "Symptomatic bradycardia", caseId: null, fit: "none" },
  { cc: "dengue-shock", dx: "Dengue shock", caseId: null, fit: "none" },
  { cc: "organophosphate", dx: "Organophosphate poisoning", caseId: null, fit: "none" },
]);
const BY_CC = new Map(DX_MAP.map((r) => [r.cc, r]));
const BY_DX = new Map(DX_MAP.map((r) => [r.dx, r]));
export const mappingFor = (cc) => BY_CC.get(cc) || null;
export const mappingForDx = (dx) => BY_DX.get(dx) || null;

/* sex: the snapshot uses M and F, the MDT pool uses "man" and "woman" */
export const SEX_TO_CASE = Object.freeze({ M: "man", F: "woman" });
export const sexMatchesCase = (sex, caseSex) => SEX_TO_CASE[sex] === caseSex;

/* plausible ranges: wide on purpose, they reject corrupt or hostile values, not unusual patients */
export const BOUNDS = Object.freeze({
  hr: [20, 250], sbp: [40, 260], dbp: [20, 150], spo2: [50, 100], rr: [4, 60], t: [30, 42], gcs: [3, 15],
  ph: [6.8, 7.8], paco2: [10, 120], hco3: [3, 50], lac: [0, 25], fio2: [0.21, 1], peep: [0, 20], age: [0, 110],
});
const DECIMALS = { hr: 0, sbp: 0, dbp: 0, spo2: 0, rr: 0, gcs: 0, t: 1, ph: 2, paco2: 0, hco3: 0, lac: 1, fio2: 2, peep: 0, age: 0 };
const LAB_BOUNDS = { k: [1, 9], na: [100, 180], cr: [0.1, 20], glu: [20, 1000], hb: [2, 20], plt: [1, 1500], wbc: [0.1, 100] };

/* ---------------------------------------------------------------- small helpers */
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlain = (o) => { if (o === null || typeof o !== "object" || Array.isArray(o)) return false; const p = Object.getPrototypeOf(o); return p === Object.prototype || p === null; };
const num = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, d) => { const f = 10 ** d; return Math.round(v * f) / f; };
const inBounds = (k, v) => num(v) && v >= BOUNDS[k][0] && v <= BOUNDS[k][1];
const bytesOf = (text) => new TextEncoder().encode(text).length;
export const snapshotBytes = (obj) => { try { return bytesOf(JSON.stringify(obj)); } catch (e) { return Infinity; } };

const CTRL = /[\u0000-\u001f\u007f-\u009f]/g;
const HIDDEN = /[​-‏‪-‮⁠-⁩﻿]/g;
const cleanText = (s, max) => typeof s === "string" ? s.normalize("NFC").replace(CTRL, " ").replace(HIDDEN, "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max) : null;
/* text that looks like an identifier (a long number, an e-mail, a link, a phone or ID-card pattern) never travels */
export const looksIdentifying = (s) => /\d{6,}/.test(s) || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/.test(s) || /(https?:|www\.)/i.test(s)
  || /(?:\d[\s.-]?){9,}/.test(s);          // nine or more digits, however they are spaced: a phone, an ID card or a record number
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,39}$/u;

/* A bounded walk: a hostile object can be deep, wide or full of long strings. Refuse before doing anything with it. */
function tooBig(raw) {
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > 200 || depth > 4) return true;
    if (typeof v === "string") return v.length > 400;
    if (Array.isArray(v)) return v.length > 16 || v.some((x) => walk(x, depth + 1));
    if (v && typeof v === "object") { const ks = Object.keys(v); return ks.length > 24 || ks.some((k) => k.length > 24 || walk(v[k], depth + 1)); }
    return false;
  };
  try { return walk(raw, 0); } catch (e) { return true; }
}

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); }
  return o;
}

/* read one number field with its bound; returns undefined when absent or invalid */
const field = (src, k, boundKey = k) => {
  if (!isPlain(src) || !hasOwn(src, k) || !inBounds(boundKey, src[k])) return undefined;
  return round(src[k], DECIMALS[boundKey]);
};

/* Henderson-Hasselbalch: pH = 6.1 + log10(HCO3 / (0.03 x PaCO2)) */
const hhPh = (paco2, hco3) => 6.1 + Math.log10(hco3 / (0.03 * paco2));

/* ---------------------------------------------------------------- the snapshot validator */
/* validateSnapshot(raw, { now, requireFresh }) -> { ok: true, snap, notes } or { ok: false, reason }.
   snap is a new, deep-frozen object holding only allow-listed, range-checked, canonically rounded fields. */
export function validateSnapshot(raw, { now = Date.now(), requireFresh = true } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  if (!isPlain(raw)) return fail("not-object");
  if (tooBig(raw)) return fail("too-large");
  let data;
  try { const text = JSON.stringify(raw); if (typeof text !== "string" || bytesOf(text) > MAX_BYTES) return fail("too-large"); data = JSON.parse(text); }
  catch (e) { return fail("format"); }
  const notes = [];

  if (data.v !== SCHEMA_VERSION) return fail("version");
  if (data.kind !== KIND) return fail("kind");
  if (data.synthetic !== true) return fail("not-synthetic");
  if (data.src !== SOURCE) return fail("source");
  if (typeof data.sid !== "string" || !/^[a-z0-9]{8,16}$/.test(data.sid)) return fail("id");
  if (!Number.isInteger(data.at)) return fail("time");
  if (requireFresh) { if (data.at > now + MAX_FUTURE_MS) return fail("time-future"); if (now - data.at > MAX_AGE_MS) return fail("time-stale"); }

  const pt = isPlain(data.pt) ? data.pt : null;
  if (!pt || typeof pt.name !== "string") return fail("name");
  const name = cleanText(pt.name, 40);
  if (!name || name !== pt.name.trim() || !NAME_RE.test(name) || looksIdentifying(name)) return fail("name");
  if (pt.sex !== "M" && pt.sex !== "F") return fail("sex");
  const out = { v: SCHEMA_VERSION, kind: KIND, synthetic: true, src: SOURCE, sid: data.sid, at: data.at, pt: { name, sex: pt.sex } };
  if (hasOwn(pt, "age")) { if (Number.isInteger(pt.age) && inBounds("age", pt.age)) out.pt.age = pt.age; else notes.push("age dropped"); }
  if (hasOwn(pt, "hx")) {
    const hx = cleanText(pt.hx, 120);
    if (hx && !looksIdentifying(hx)) out.pt.hx = hx; else notes.push("history dropped");
  }

  const dx = isPlain(data.dx) ? data.dx : null, map = isPlain(data.map) ? data.map : null, row = dx && typeof dx.cc === "string" ? BY_CC.get(dx.cc) : null;
  if (!row) return fail("diagnosis");
  /* the shell's own table is the authority: the label comes from it, and a page-supplied mapping must agree with it */
  if (!map || map.caseId !== row.caseId || map.fit !== row.fit) return fail("mapping-mismatch");
  out.dx = { cc: row.cc, label: row.dx };
  out.map = { caseId: row.caseId, fit: row.fit };

  const vit = isPlain(data.vit) ? data.vit : null;
  if (!vit) return fail("vitals");
  const hr = field(vit, "hr"), sbp = field(vit, "sbp"), spo2 = field(vit, "spo2");
  if (hr === undefined || sbp === undefined || spo2 === undefined) return fail("vitals");
  out.vit = { hr, sbp, spo2 };
  for (const k of ["dbp", "rr", "t", "gcs"]) {
    if (!hasOwn(vit, k)) continue;
    const v = field(vit, k);
    if (v === undefined) notes.push(k + " dropped");
    else if (k === "dbp" && v >= sbp) notes.push("dbp dropped");
    else out.vit[k] = v;
  }

  if (hasOwn(data, "abg")) {
    const a = isPlain(data.abg) ? data.abg : null, ph = field(a, "ph"), paco2 = field(a, "paco2"), hco3 = field(a, "hco3"), lac = field(a, "lac");
    if (ph === undefined || paco2 === undefined || hco3 === undefined || lac === undefined) notes.push("abg dropped");
    else if (Math.abs(hhPh(paco2, hco3) - ph) > 0.15) notes.push("abg dropped (inconsistent)");
    else out.abg = { ph, paco2, hco3, lac };
  }
  if (hasOwn(data, "lab")) {
    const l = isPlain(data.lab) ? data.lab : {}, kept = {};
    for (const k of Object.keys(l)) {
      if (!hasOwn(LAB_BOUNDS, k) || Object.keys(kept).length >= 4) { notes.push("lab " + k.slice(0, 12) + " dropped"); continue; }
      const [lo, hi] = LAB_BOUNDS[k];
      if (num(l[k]) && l[k] >= lo && l[k] <= hi) kept[k] = round(l[k], 2); else notes.push("lab " + k + " dropped");
    }
    if (Object.keys(kept).length) out.lab = kept;
  }
  if (hasOwn(data, "sup")) {
    const s = isPlain(data.sup) ? data.sup : {}, sup = {};
    if (typeof s.air === "string" && /^[a-z0-9_-]{1,12}$/.test(s.air)) sup.air = s.air;
    const fio2 = field(s, "fio2"), peep = field(s, "peep");
    if (fio2 !== undefined) sup.fio2 = fio2;
    if (peep !== undefined) sup.peep = peep;
    if (Object.keys(sup).length) out.sup = sup; else notes.push("support dropped");
  }
  if (hasOwn(data, "tx")) {
    const tx = Array.isArray(data.tx) ? data.tx.filter((x) => typeof x === "string" && /^[a-z0-9:_-]{1,32}$/.test(x)).slice(0, 8) : [];
    if (tx.length) out.tx = tx; else notes.push("orders dropped");
  }
  if (hasOwn(data, "prog")) {
    const p = isPlain(data.prog) ? data.prog : {}, prog = {};
    if (Number.isInteger(p.step) && p.step >= 0 && p.step <= 99) prog.step = p.step;
    if (typeof p.recovered === "boolean") prog.recovered = p.recovered;
    if (Object.keys(prog).length) out.prog = prog; else notes.push("progress dropped");
  }

  if (snapshotBytes(out) > MAX_BYTES) return fail("too-large");
  return { ok: true, snap: deepFreeze(out), notes };
}

/* ---------------------------------------------------------------- the trimmed room copy */
/* What rides inside a room scenario (sc.ctx): small enough for the relay's 3,800-character limit, and display-only.
   cc and cid let the engine pick the matching pool case; hand is the read-only "handed over from Command Center" panel. */
export function trimForRoom(snap) {
  if (!snap || !snap.pt || !snap.vit || !snap.dx || !snap.map) return null;
  const hand = { hr: snap.vit.hr, sbp: snap.vit.sbp, spo2: snap.vit.spo2 };
  for (const k of ["dbp", "rr", "t"]) if (snap.vit[k] !== undefined) hand[k] = snap.vit[k];
  if (snap.pt.hx) hand.hx = snap.pt.hx;
  const pt = { name: snap.pt.name, sex: snap.pt.sex };
  if (snap.pt.age !== undefined) pt.age = snap.pt.age;
  return { v: SCHEMA_VERSION, sid: snap.sid, fit: snap.map.fit, cc: snap.dx.cc, cid: snap.map.caseId, pt, hand };
}

/* validateCtx(raw) -> { ok: true, ctx, notes } or { ok: false, reason }. Used wherever a room's sc.ctx is read: the relay is a public channel,
   so this runs every time, never once. It checks the shape and the mapping, copies allow-listed fields and never throws. */
export function validateCtx(raw) {
  const fail = (reason) => ({ ok: false, reason });
  try {
    if (!isPlain(raw)) return fail("not-object");
    if (tooBig(raw)) return fail("too-large");
    const text = JSON.stringify(raw);
    if (typeof text !== "string" || bytesOf(text) > MAX_CTX_BYTES) return fail("too-large");
    const d = JSON.parse(text), notes = [];
    if (d.v !== SCHEMA_VERSION) return fail("version");
    if (typeof d.sid !== "string" || !/^[a-z0-9]{8,16}$/.test(d.sid)) return fail("id");
    const row = typeof d.cc === "string" ? BY_CC.get(d.cc) : null;
    if (!row || d.cid !== row.caseId || d.fit !== row.fit) return fail("mapping-mismatch");
    const pt = isPlain(d.pt) ? d.pt : null;
    if (!pt || typeof pt.name !== "string") return fail("name");
    const name = cleanText(pt.name, 40);
    if (!name || name !== pt.name.trim() || !NAME_RE.test(name) || looksIdentifying(name)) return fail("name");
    if (pt.sex !== "M" && pt.sex !== "F") return fail("sex");
    const outPt = { name, sex: pt.sex };
    if (hasOwn(pt, "age")) { if (Number.isInteger(pt.age) && inBounds("age", pt.age)) outPt.age = pt.age; else notes.push("age dropped"); }
    const h = isPlain(d.hand) ? d.hand : null;
    if (!h) return fail("vitals");
    const hr = field(h, "hr"), sbp = field(h, "sbp"), spo2 = field(h, "spo2");
    if (hr === undefined || sbp === undefined || spo2 === undefined) return fail("vitals");
    const hand = { hr, sbp, spo2 };
    for (const k of ["dbp", "rr", "t"]) {
      if (!hasOwn(h, k)) continue;
      const v = field(h, k);
      if (v === undefined || (k === "dbp" && v >= sbp)) notes.push(k + " dropped"); else hand[k] = v;
    }
    if (hasOwn(h, "hx")) { const hx = cleanText(h.hx, 120); if (hx && !looksIdentifying(hx)) hand.hx = hx; else notes.push("history dropped"); }
    return { ok: true, ctx: deepFreeze({ v: SCHEMA_VERSION, sid: d.sid, fit: row.fit, cc: row.cc, cid: row.caseId, pt: outPt, hand }), notes };
  } catch (e) {
    return fail("format");
  }
}

/* ---------------------------------------------------------------- the builder helper (used by the Command Center page in a later step) */
export function randomSid() {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let bytes;
  try { bytes = crypto.getRandomValues(new Uint8Array(10)); } catch (e) { bytes = Array.from({ length: 10 }, () => Math.floor(Math.random() * 256)); }
  return Array.from(bytes, (b) => alphabet[b % 36]).join("");
}

/* buildSnapshot(input) turns a normalised Command Center patient into a raw snapshot (not yet validated: run validateSnapshot on it).
   input: { name, sex ("m"|"f"|"M"|"F"), hx, dx (the page's display string), vit: {hr, sbp, dbp, spo2, rr, t}, abg: [ph, paco2, hco3, lac],
            air, fio2, peep, orderIds: [string], step, recovered }
   Returns null when the diagnosis is not one of the 16 known strings. Age is read from the start of the history text ("61F. Urosepsis...").
   Numbers are rounded here too, so a live fractional value such as dbp 61.2 is sent as a whole number. */
export function buildSnapshot(input, { now = Date.now(), sid = randomSid() } = {}) {
  if (!input || typeof input !== "object") return null;
  const row = BY_DX.get(input.dx);
  if (!row) return null;
  const sex = String(input.sex || "").toUpperCase();
  const hx = typeof input.hx === "string" ? input.hx : "";
  const m = /^\s*(\d{1,3})\s*([MF])\b/.exec(hx);
  const v = input.vit || {};
  const r = (k) => (num(v[k]) ? round(v[k], DECIMALS[k]) : undefined);
  const vit = {};
  for (const k of ["hr", "sbp", "dbp", "spo2", "rr", "t"]) { const x = r(k); if (x !== undefined) vit[k] = x; }
  const snap = { v: SCHEMA_VERSION, kind: KIND, synthetic: true, src: SOURCE, sid, at: now,
    pt: { name: typeof input.name === "string" ? input.name : "", sex }, dx: { cc: row.cc, label: row.dx }, map: { caseId: row.caseId, fit: row.fit }, vit };
  if (m) snap.pt.age = +m[1];
  if (hx) snap.pt.hx = hx;
  if (Array.isArray(input.abg) && input.abg.length === 4) snap.abg = { ph: input.abg[0], paco2: input.abg[1], hco3: input.abg[2], lac: input.abg[3] };
  const sup = {};
  if (typeof input.air === "string") sup.air = input.air;
  if (num(input.fio2)) sup.fio2 = input.fio2;
  if (num(input.peep)) sup.peep = input.peep;
  if (Object.keys(sup).length) snap.sup = sup;
  if (Array.isArray(input.orderIds)) snap.tx = input.orderIds.filter((x) => typeof x === "string").slice(0, 8);
  const prog = {};
  if (Number.isInteger(input.step)) prog.step = input.step;
  if (typeof input.recovered === "boolean" || input.recovered === 0 || input.recovered === 1) prog.recovered = !!input.recovered;
  if (Object.keys(prog).length) snap.prog = prog;
  return snap;
}
