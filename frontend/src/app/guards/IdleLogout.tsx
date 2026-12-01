import { useEffect } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useAuth } from "../../contexts/AuthContext";
import { authApi } from "../../shared/api/auth";
import { IDLE_TIMEOUT_MS, idleStep } from "./idleClock";

export { IDLE_TIMEOUT_MS };
const LAST_ACTIVITY_KEY = "bk_last_activity";
const LAST_HEARTBEAT_KEY = "bk_last_heartbeat";
const WARNING_TOAST_ID = "idle-logout-warning";
const ACTIVITY_EVENTS = [
  "mousemove",
  "mousedown",
  "keydown",
  "scroll",
  "touchstart",
  "wheel",
] as const;

function readTime(key: string): number {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function writeTime(key: string, ts: number) {
  try {
    localStorage.setItem(key, String(ts));
  } catch {
    /* ignore */
  }
}

const readLastActivity = () => readTime(LAST_ACTIVITY_KEY);
const writeLastActivity = (ts: number) => writeTime(LAST_ACTIVITY_KEY, ts);

/**
 * Logs the user out after 5 minutes of inactivity. The last-activity time
 * lives in localStorage so every open tab shares it — working in one tab
 * keeps the others alive, and a tab reopened after a long gap logs out
 * immediately instead of resuming a stale session.
 *
 * Thirty seconds before the logout it warns, so someone mid-bill can move the
 * mouse and stay. While someone is working it also sends a heartbeat every
 * few minutes: the server ends sessions unused for 15 minutes by itself
 * (covering a laptop closed mid-session, where this code never runs), and
 * the heartbeat stops a person reading one long screen from tripping that.
 */
export function IdleLogout() {
  const { isAuthenticated, logout } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!isAuthenticated) return;

    const expire = () => {
      try {
        localStorage.removeItem(LAST_ACTIVITY_KEY);
      } catch {
        /* ignore */
      }
      logout();
      toast.info("You were logged out after 5 minutes of inactivity.");
      navigate("/login", { replace: true });
    };

    const last = readLastActivity();
    if (last && Date.now() - last >= IDLE_TIMEOUT_MS) {
      expire();
      return;
    }
    if (!last) writeLastActivity(Date.now());

    // Throttled: mousemove fires constantly, storage writes need not.
    let lastWrite = 0;
    let warned = false;
    const onActivity = () => {
      const now = Date.now();
      if (warned) {
        warned = false;
        toast.dismiss(WARNING_TOAST_ID);
      }
      if (now - lastWrite > 5_000) {
        lastWrite = now;
        writeLastActivity(now);
      }
    };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    onActivity();

    const timer = window.setInterval(() => {
      const now = Date.now();
      const next = idleStep({
        now,
        lastActivity: readLastActivity(),
        lastHeartbeat: readTime(LAST_HEARTBEAT_KEY),
        warned,
      });
      if (next.expire) {
        toast.dismiss(WARNING_TOAST_ID);
        expire();
        return;
      }
      if (next.warn) {
        warned = true;
        toast.warning("You'll be logged out in 30 seconds. Move the mouse or tap to stay.", {
          id: WARNING_TOAST_ID,
          duration: Infinity,
        });
      }
      if (next.heartbeat) {
        // Shared across tabs, so several open tabs send one between them.
        writeTime(LAST_HEARTBEAT_KEY, now);
        void authApi.heartbeat().catch(() => {
          /* a missed beat is retried on the next interval */
        });
      }
    }, 5_000);

    return () => {
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity));
      window.clearInterval(timer);
      toast.dismiss(WARNING_TOAST_ID);
    };
  }, [isAuthenticated, logout, navigate]);

  return null;
}
