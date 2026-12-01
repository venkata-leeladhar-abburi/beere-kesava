/**
 * Keeps a sleeping backend awake while the app is in use. Free hosting stops
 * the server after ~15 idle minutes, and the next request then waits 30–60s
 * for it to start — at the counter that was the first bill of the morning,
 * or the first one after a quiet hour. The GitHub scheduler pings it every
 * 10 minutes too, but GitHub often runs those late.
 *
 * So the app pings /health itself: once when it opens, every few minutes
 * while it is on screen, and straight away when someone comes back to a tab
 * that was hidden (the shop PC woken in the morning with the app still open).
 * A hidden tab sends nothing, so an app left open overnight doesn't keep the
 * server up on its own. Fire-and-forget: failures are ignored and it never
 * blocks rendering or takes a slot in the request queue.
 */
const KEEP_AWAKE_INTERVAL_MS = 10 * 60 * 1000;
/** A tab coming back sooner than this after the last ping doesn't ping again. */
const MIN_GAP_MS = 2 * 60 * 1000;

let lastPing = 0;
let started = false;

function ping(base: string): void {
  lastPing = Date.now();
  void fetch(`${base.replace(/\/+$/, "")}/health`, { method: "GET", cache: "no-store" }).catch(
    () => undefined
  );
}

function isVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

export function warmUpApi(): void {
  const base = import.meta.env.VITE_API_URL as string | undefined;
  if (!base || typeof fetch === "undefined" || started) return;
  started = true;
  ping(base);

  setInterval(() => {
    if (isVisible()) ping(base);
  }, KEEP_AWAKE_INTERVAL_MS);

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (isVisible() && Date.now() - lastPing >= MIN_GAP_MS) ping(base);
    });
  }
}

/** Test-only: forget that the keep-awake loop was started. */
export function resetWarmUpForTests(): void {
  started = false;
  lastPing = 0;
}
