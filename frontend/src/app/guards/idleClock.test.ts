import { describe, expect, it } from "vitest";
import { HEARTBEAT_INTERVAL_MS, IDLE_TIMEOUT_MS, IDLE_WARNING_MS, idleStep } from "./idleClock";

const now = 10_000_000;
const step = (idleMs: number, sinceHeartbeatMs = 0, warned = false) =>
  idleStep({ now, lastActivity: now - idleMs, lastHeartbeat: now - sinceHeartbeatMs, warned });

describe("idleStep", () => {
  it("logs out after 5 minutes with no activity", () => {
    expect(step(IDLE_TIMEOUT_MS).expire).toBe(true);
    expect(step(IDLE_TIMEOUT_MS - 1).expire).toBe(false);
  });

  it("warns once, 30 seconds before the logout", () => {
    expect(step(IDLE_TIMEOUT_MS - IDLE_WARNING_MS - 1).warn).toBe(false);
    expect(step(IDLE_TIMEOUT_MS - IDLE_WARNING_MS).warn).toBe(true);
    expect(step(IDLE_TIMEOUT_MS - IDLE_WARNING_MS, 0, true).warn).toBe(false);
  });

  it("tells the server every few minutes while someone is working", () => {
    expect(step(1_000, HEARTBEAT_INTERVAL_MS).heartbeat).toBe(true);
    expect(step(1_000, HEARTBEAT_INTERVAL_MS - 1).heartbeat).toBe(false);
  });

  it("stops the heartbeat once the app has gone idle", () => {
    expect(step(IDLE_TIMEOUT_MS - IDLE_WARNING_MS, HEARTBEAT_INTERVAL_MS).heartbeat).toBe(false);
  });
});
