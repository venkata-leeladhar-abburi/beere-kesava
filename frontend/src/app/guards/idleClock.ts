/** Signed-in sessions end after this long with no user activity. */
export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** How long before the logout the "still there?" warning appears. */
export const IDLE_WARNING_MS = 30 * 1000;
/**
 * How often an active app tells the server it is still in use. Well inside
 * the server's own 15-minute idle limit (backend auth/session.ts), so nobody
 * who is working is ever signed out by it.
 */
export const HEARTBEAT_INTERVAL_MS = 3 * 60 * 1000;

export interface IdleState {
  now: number;
  /** Last mouse, key, scroll or touch, from any open tab. */
  lastActivity: number;
  /** Last heartbeat sent, from any open tab. */
  lastHeartbeat: number;
  /** Whether this idle stretch has already been warned about. */
  warned: boolean;
}

export interface IdleStep {
  expire: boolean;
  warn: boolean;
  heartbeat: boolean;
}

/** What the idle clock should do on this tick — kept pure so it can be tested. */
export function idleStep({ now, lastActivity, lastHeartbeat, warned }: IdleState): IdleStep {
  const idleFor = now - lastActivity;
  if (idleFor >= IDLE_TIMEOUT_MS) return { expire: true, warn: false, heartbeat: false };
  return {
    expire: false,
    warn: !warned && idleFor >= IDLE_TIMEOUT_MS - IDLE_WARNING_MS,
    // Only for someone actually working: an app sitting idle must not keep
    // its session alive on the server.
    heartbeat: idleFor < IDLE_TIMEOUT_MS - IDLE_WARNING_MS && now - lastHeartbeat >= HEARTBEAT_INTERVAL_MS,
  };
}
