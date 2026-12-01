import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWarmUpForTests, warmUpApi } from "./warmUp";

describe("warmUpApi", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("VITE_API_URL", "https://api.example.com/");
    fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    resetWarmUpForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const pings = () => fetchMock.mock.calls.length;

  it("pings /health as soon as the app opens", () => {
    warmUpApi();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/health",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("keeps pinging every 10 minutes while the app is on screen", () => {
    warmUpApi();
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(pings()).toBe(4);
  });

  it("sends nothing from a hidden tab", () => {
    warmUpApi();
    visibility = "hidden";
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(pings()).toBe(1);
  });

  it("pings when a hidden tab comes back, but not twice in quick succession", () => {
    warmUpApi();
    visibility = "hidden";
    vi.advanceTimersByTime(60 * 60 * 1000);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pings()).toBe(2);

    vi.advanceTimersByTime(30 * 1000);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pings()).toBe(2);
  });

  it("starts only once however many times it is called", () => {
    warmUpApi();
    warmUpApi();
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(pings()).toBe(2);
  });
});
