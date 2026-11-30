/* Listens for the messages existing pages already send to their parent when they are shown in a frame
   ("universe-home", "universe-team", "universe-hub") and turns them into shell tab selections.
   Only messages from the shell's own content frame and from the same origin are accepted. Everything else is ignored,
   including "ccu-shown" and "ccu-aud-ready".

   Simulated patient hand-over (optional, off unless main.js passes `sim`): two more messages are understood.
     ccu-sim-snapshot          {type, snapshot}  from the Command Center page itself; the shell validates it and holds a copy in memory
     ccu-sim-snapshot-request  {type}            from the Teams page or a frame nested inside it; the shell answers once with
                                                  ccu-sim-snapshot-offer {type, ctx}, where ctx is the trimmed, display-only copy (or null)
   Every one of these checks, in order: strict origin, the sender's frame relationship, the page the frame is showing, the shell's tab, the exact
   message keys, and then the payload itself. A same-origin sender is not trusted merely for being same-origin. Any failure ends silently and
   changes nothing else: the existing tab and close messages work exactly as before whether or not `sim` is given. */

const TARGETS = { "universe-home": "home", "universe-team": "teams", "universe-hub": "hub" };
/* The building's hub gate opens the door lobby itself (when the shell can open destinations); only the tab bar's Hub shows the tile screen. */
const OPENS = { "universe-hub": "hub.doors" };
/* Phase 8: the close buttons of two modules (Pathodynamics, Memory Lab) already tell their parent to close them; in the shell that now returns to where the module was opened from. */
const CLOSES = new Set(["ccpatho-close", "ccmem-close"]);

export const SIM_CAPTURE = "ccu-sim-snapshot", SIM_REQUEST = "ccu-sim-snapshot-request", SIM_OFFER = "ccu-sim-snapshot-offer";
/* The only two pages involved, as exact paths worked out from where the shell itself lives (shell/index.html): a look-alike path never matches. */
const COMMAND_PAGE = "../universe/living-command.html";          // the only page whose snapshot the shell will hold
const TEAMS_PAGE = "../index.html";                               // the app, opened as index.html?to=team

const isPlain = (o) => { if (o === null || typeof o !== "object" || Array.isArray(o)) return false; const p = Object.getPrototypeOf(o); return p === Object.prototype || p === null; };
const onlyKeys = (o, keys) => { const k = Object.keys(o); return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x)); };
const strictOrigin = (origin, own) => typeof own === "string" && origin === own && /^https?:\/\//.test(own);   // an opaque origin ("null", file:) never matches
const parseUrl = (url, base) => { try { return new URL(url, base); } catch (err) { return null; } };

/* is `w` the content frame's window, or a frame nested inside it (the hall inside the app)? Walks the parent chain by identity only; it never reads a nested page. */
export function descendsFrom(w, fw) {
  let x = w;
  for (let i = 0; i < 6 && x; i++) {
    if (x === fw) return true;
    let p;
    try { p = x.parent; } catch (err) { return false; }
    if (!p || p === x) return false;
    x = p;
  }
  return false;
}

/* The decision logic, separate from the window listener so it can be tested with plain objects. Returns a short string saying what happened. */
export function handleSimMessage({ origin, source, data, fw, ownOrigin, sim, baseHref }) {
  try {
    if (!strictOrigin(origin, ownOrigin)) return "origin";
    if (!fw || !source || !isPlain(data)) return "shape";
    const url = parseUrl(sim.getFrameUrl(), baseHref);
    if (!url || url.origin !== ownOrigin) return "frame-url";

    if (data.type === SIM_CAPTURE) {
      if (source !== fw) return "sender";                                  // the page itself, never a nested frame
      if (url.pathname !== parseUrl(COMMAND_PAGE, baseHref).pathname) return "frame-url";
      if (!onlyKeys(data, ["type", "snapshot"])) return "shape";
      const r = sim.capture(data.snapshot);
      return r && r.ok ? "captured" : "refused:" + ((r && r.reason) || "invalid");
    }

    if (data.type === SIM_REQUEST) {
      if (!descendsFrom(source, fw)) return "sender";
      if (url.pathname !== parseUrl(TEAMS_PAGE, baseHref).pathname || url.searchParams.get("to") !== "team") return "frame-url";
      if (sim.getTab() !== "teams") return "tab";
      if (!onlyKeys(data, ["type"])) return "shape";
      const ctx = sim.take();                                              // one delivery: asking again gets null
      source.postMessage({ type: SIM_OFFER, ctx: ctx || null }, ownOrigin);
      return ctx ? "offered" : "offered-none";
    }
    return "ignored";
  } catch (err) {
    return "error";
  }
}

export function createBridge({ getFrameWindow, onTab, onOpen = null, onClose = () => {}, sim = null }) {
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (sim && d && typeof d === "object" && (d.type === SIM_CAPTURE || d.type === SIM_REQUEST)) {
      handleSimMessage({ origin: ev.origin, source: ev.source, data: d, fw: getFrameWindow(), ownOrigin: window.location.origin, sim, baseHref: window.location.href });
      return;
    }
    if (ev.origin !== window.location.origin) return;
    const fw = getFrameWindow();
    if (!fw || ev.source !== fw) return;
    const key = typeof d === "string" ? d : d && typeof d.type === "string" ? d.type : "";
    const tab = TARGETS[key];
    if (OPENS[key] && onOpen) onOpen(OPENS[key]);
    else if (tab) onTab(tab);
    else if (CLOSES.has(key)) onClose();
  });
}
