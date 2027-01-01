(() => {
  // Reloading an unpacked extension leaves its old content scripts in open tabs.
  let stopped = false;
  const cleanups = new Set();
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const cleanup of cleanups) cleanup();
    cleanups.clear();
  }
  function active() {
    if (!stopped && (!globalThis.chrome?.runtime?.id || !globalThis.chrome?.storage?.local)) stop();
    return !stopped;
  }
  function handleError(error, action = "") {
    if (/extension context invalidated/i.test(error?.message || "") || !active()) {
      stop();
      return;
    }
    // Chromium's extension error list stringifies console arguments, so a
    // DOMException logged as an object is displayed as [object DOMException].
    const name = error?.name || "Error";
    const message = error?.message || String(error);
    const stack = typeof error?.stack === "string" ? error.stack : "";
    // Direct callers can also receive a stackless browser exception. Include
    // their reporting site without replacing an originating exception stack.
    const caller = action || (!stack && new Error().stack?.split("\n")[2]?.trim());
    const label = caller ? ` (${caller})` : "";
    console.warn(`Flawless ChatGPT action failed${label}: ${name}: ${message}${stack ? `\n${stack}` : ""}`);
  }
  async function run(action) {
    if (!active()) return;
    // Preserve the initiating call site even if an asynchronous browser API
    // rejects without an exception stack.
    const callSite = new Error();
    try { return await action(); }
    catch (error) {
      const caller = callSite.stack?.split("\n")[2]?.trim();
      handleError(error, [action.name, caller].filter(Boolean).join(" · "));
    }
  }
  globalThis.__ghrcExtensionContext = {
    active, run, handleError,
    onStop(cleanup) { if (stopped) cleanup(); else cleanups.add(cleanup); },
  };
})();
