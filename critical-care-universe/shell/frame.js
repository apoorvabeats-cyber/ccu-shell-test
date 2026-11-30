/* The content frame. One same-origin iframe shows an existing page, untouched. The shell never reaches into the page;
   it only reads the frame's address after load so the tab highlight can follow the page.

   - a thin progress line appears if the page takes longer than 400 ms
   - after 15 s a plain failure card offers Retry and Back
   - closing the frame blanks it, so a heavy 3D page does not stay in memory behind a landing */

const SLOW_MS = 400, TIMEOUT_MS = 15000;

export function createFrame({ frame, progress, fail, onLoaded, onBack }) {
  let current = "", slowTimer = 0, failTimer = 0, token = 0;

  const clearTimers = () => { clearTimeout(slowTimer); clearTimeout(failTimer); progress.hidden = true; };

  /* location.replace, not src: setting src adds an entry to the browser's history for every page opened, which would make
     Back undo the frame before the shell. A page's own links still add entries, as they do today. */
  function navigate(url) {
    try { frame.contentWindow.location.replace(url); } catch (err) { frame.src = url; }
  }

  function open(url) {
    clearTimers();
    current = url;
    const mine = ++token;
    fail.hidden = true;
    frame.hidden = false;
    frame.classList.remove("is-ready");
    slowTimer = setTimeout(() => { if (mine === token) progress.hidden = false; }, SLOW_MS);
    failTimer = setTimeout(() => { if (mine === token) { progress.hidden = true; fail.hidden = false; } }, TIMEOUT_MS);
    navigate(url);
  }

  function close() {
    token++;
    clearTimers();
    fail.hidden = true;
    current = "";
    frame.classList.remove("is-ready");
    frame.hidden = true;
    navigate("about:blank");
  }

  frame.addEventListener("load", () => {
    if (!current) return;                                       // the blank page after close()
    clearTimers();
    fail.hidden = true;
    frame.classList.add("is-ready");
    let href = "";
    try { href = frame.contentWindow.location.href; } catch (err) { href = ""; }   // cross-origin page: cannot read, ignore
    if (href && href !== "about:blank") onLoaded(href);
  });

  fail.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.act === "retry" && current) open(current);
    else if (b.dataset.act === "back") onBack();
  });

  return { open, close, get window() { return frame.contentWindow; }, get current() { return current; } };
}
