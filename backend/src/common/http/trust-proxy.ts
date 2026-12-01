/**
 * How many proxies in front of the server Express should trust when it reads
 * the client's address from X-Forwarded-For.
 *
 * On Render every request arrives through its load balancer, so without this
 * `req.ip` is the balancer's address for everyone — and the per-IP rate limits
 * (ThrottlerModule in app.module.ts, the tighter OTP limits in
 * auth.controller.ts) became one limit shared by the whole company: a busy
 * morning could answer "too many requests" to staff who had sent a handful.
 *
 * A hop count rather than `true`: Render appends to X-Forwarded-For instead
 * of replacing it, so trusting every hop would let a client choose its own
 * address by sending the header itself, and slip past the limits. 1 is
 * Render's documented setting. TRUST_PROXY_HOPS overrides it for another
 * host; 0 turns it off (a server reached directly, with no proxy at all).
 */
export function trustProxyHops(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 1;
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0) {
    throw new Error(`TRUST_PROXY_HOPS must be a whole number of proxies, got "${raw}"`);
  }
  return hops;
}
