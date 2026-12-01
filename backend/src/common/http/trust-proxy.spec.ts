import { trustProxyHops } from "./trust-proxy";

describe("trustProxyHops", () => {
  it("trusts Render's one load balancer by default", () => {
    expect(trustProxyHops(undefined)).toBe(1);
    expect(trustProxyHops("")).toBe(1);
  });

  it("takes another hop count from TRUST_PROXY_HOPS, 0 included", () => {
    expect(trustProxyHops("2")).toBe(2);
    expect(trustProxyHops("0")).toBe(0);
  });

  it("refuses anything that isn't a whole number of proxies", () => {
    expect(() => trustProxyHops("true")).toThrow(/TRUST_PROXY_HOPS/);
    expect(() => trustProxyHops("-1")).toThrow(/TRUST_PROXY_HOPS/);
    expect(() => trustProxyHops("1.5")).toThrow(/TRUST_PROXY_HOPS/);
  });
});
