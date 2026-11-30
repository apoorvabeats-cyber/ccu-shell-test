/* The shell's hold for one simulated patient snapshot travelling from the Command Center page to the Teams (MDT) room.

   The shell is only the carrier. It never shows, edits or stores the snapshot:
   - memory only (a variable in this module): no localStorage, sessionStorage, cookie or network, so nothing outlives the tab
   - it validates what it receives, and holds a deep-frozen, allow-listed copy
   - one delivery: take() hands the snapshot over once and forgets it
   - it expires after ten minutes, and a newer capture replaces it
   - an invalid capture also clears whatever was held, because the learner has moved on to a different patient
   Pure and DOM-free so it can be unit tested in Node. The validator is passed in, so this file imports nothing. */

export const SIM_TTL_MS = 10 * 60 * 1000;

export function createSimContext({ validate, now = () => Date.now(), ttlMs = SIM_TTL_MS, enabled = false } = {}) {
  let held = null;                                   // { snap, at } or null

  const expire = () => { if (held && now() - held.at >= ttlMs) held = null; };

  return {
    /* capture(raw) -> { ok: true } or { ok: false, reason }. Never throws. */
    capture(raw) {
      if (!enabled || typeof validate !== "function") return { ok: false, reason: "disabled" };
      let r;
      try { r = validate(raw, { now: now() }); } catch (err) { held = null; return { ok: false, reason: "error" }; }
      if (!r || r.ok !== true || !r.snap) { held = null; return { ok: false, reason: (r && r.reason) || "invalid" }; }
      held = { snap: r.snap, at: now() };
      return { ok: true };
    },
    /* take() -> the frozen snapshot, once; null when nothing is held, it has expired, or it was already delivered */
    take() {
      if (!enabled) return null;
      expire();
      if (!held) return null;
      const snap = held.snap;
      held = null;
      return snap;
    },
    clear() { held = null; },
    get pending() { expire(); return enabled && !!held; },
  };
}
