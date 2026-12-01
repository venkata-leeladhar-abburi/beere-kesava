import { COOKIE_AUTH } from "./authMode";
import { defaultCodeForStatus, isErrorCode, type ErrorCode } from "./errors";
import { acquireSlot, isPriorityRequest } from "./requestQueue";
import { notifyRequestSettled, notifyRequestStarted } from "./requestActivity";

const API_BASE_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

/**
 * Hard ceiling on a single request. Without one, a request to a backend that
 * accepted the connection and then stopped responding hangs forever and the
 * screen shows a skeleton with no end — indistinguishable from a hung app.
 * Generous, because report/export endpoints legitimately take a while.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * For the few calls a person sits and waits on that can legitimately outlast
 * REQUEST_TIMEOUT_MS: OTP login and the WhatsApp bill. The backend runs on
 * Render's free plan, which sleeps when idle and takes 30-60s to wake; the
 * first request after a quiet spell is held for that whole boot. At 30s the
 * browser gave up mid-boot and showed "The server took too long to respond",
 * even though the server was about to answer. Both calls also wait on
 * AiSensy, which can take several seconds per message.
 */
export const SLOW_REQUEST_TIMEOUT_MS = 90_000;

export interface RequestOptions {
  timeoutMs?: number;
  /**
   * Send ahead of queued background reads (see requestQueue.ts). Writes and
   * scans already are; this is for a read someone is standing at the counter
   * waiting on.
   */
  priority?: boolean;
}

interface ApiSuccessBody<T> {
  success: true;
  statusCode: number;
  data: T;
}

interface ApiErrorBody {
  success: false;
  statusCode: number;
  code?: string;
  message: string | string[];
  fields?: Record<string, string[]>;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    /**
     * Machine-readable state selector from the backend. Always populated —
     * falls back to the status default for any response predating the
     * backend's `code` field.
     */
    public readonly code: ErrorCode = defaultCodeForStatus(statusCode),
    /** Per-field validation messages, keyed by the DTO's dotted field path. */
    public readonly fields?: Record<string, string[]>
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The request never reached the server. statusCode is 0 because there was no
 * HTTP response — checking `statusCode >= 500` must not treat this as a
 * server error, since the recovery is different (wait for connectivity vs.
 * retry now).
 */
export class NetworkError extends ApiError {
  constructor(code: Extract<ErrorCode, "NETWORK_OFFLINE" | "NETWORK_TIMEOUT">, message: string) {
    super(0, message, code);
    this.name = "NetworkError";
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isNetworkError(error: unknown): error is NetworkError {
  return (
    error instanceof NetworkError ||
    (isApiError(error) && (error.code === "NETWORK_OFFLINE" || error.code === "NETWORK_TIMEOUT"))
  );
}

/** 401 — not signed in, or the session ended. */
export function isAuthError(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.code === "AUTH_REQUIRED" ||
      error.code === "AUTH_SESSION_EXPIRED" ||
      error.code === "AUTH_INVALID_CREDENTIALS")
  );
}

export function isSessionExpired(error: unknown): boolean {
  return isApiError(error) && error.code === "AUTH_SESSION_EXPIRED";
}

/** 403 — signed in, but not allowed. Renders AccessDeniedState, never /login. */
export function isForbidden(error: unknown): boolean {
  return isApiError(error) && (error.code === "FORBIDDEN_ROLE" || error.code === "FORBIDDEN_SCOPE");
}

export function isNotFound(error: unknown): boolean {
  return isApiError(error) && error.code === "NOT_FOUND";
}

export function isValidationError(error: unknown): boolean {
  return isApiError(error) && error.code === "VALIDATION_FAILED";
}

export function isServerError(error: unknown): boolean {
  return isApiError(error) && error.statusCode >= 500;
}

/** Worth retrying automatically: transient by nature. A 4xx never is. */
export function isRetryable(error: unknown): boolean {
  return (
    isNetworkError(error) ||
    isServerError(error) ||
    (isApiError(error) && error.code === "RATE_LIMITED")
  );
}

/** The bearer token in storage right now, or null (always null in cookie mode). */
function storedToken(): string | null {
  if (COOKIE_AUTH || typeof window === "undefined") return null;
  try {
    return localStorage.getItem("token") || sessionStorage.getItem("token");
  } catch {
    return null;
  }
}

function getAuthHeaders(): Record<string, string> {
  // Cookie mode: the browser attaches the httpOnly session cookie itself. The
  // CSRF header proves to the backend that the request came from this app
  // (see backend auth/session.ts), and X-Auth-Mode asks login and
  // switch-role to answer with a cookie instead of a token in the body.
  if (COOKIE_AUTH) return { "X-BK-CSRF": "1", "X-Auth-Mode": "cookie" };
  const token = storedToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Sends a request, and sends it once more if it went out with no token but a
 * token has been stored while it was in flight.
 *
 * Signing in sets the token in React state first and storage a moment later,
 * and the data providers mounted above the router start their queries in that
 * gap. Those requests left with no Authorization header and came back 401
 * AUTH_REQUIRED — and, since a token existed by the time the answer arrived,
 * nothing signed anyone out either: the query just sat in "Please sign in"
 * for the rest of the session (auth errors are never retried). A 401 is
 * returned before any handler runs, so sending again is safe for writes too.
 */
async function sendAuthenticated(send: () => Promise<Response>): Promise<Response> {
  const sentWithToken = storedToken() !== null;
  const res = await send();
  if (res.status === 401 && !COOKIE_AUTH && !sentWithToken && storedToken() !== null) {
    return send();
  }
  return res;
}

function clearSession() {
  try {
    localStorage.removeItem("token");
    localStorage.removeItem("bk_auth_state");
    localStorage.removeItem("bk_original_admin_role");
    sessionStorage.removeItem("token");
  } catch {
    // ignore storage access failures
  }
}

/**
 * Called on a 401 response. Only wipes auth state and bounces to /login when
 * there is genuinely no token to speak of — a session that was never
 * established or has already been cleared elsewhere.
 *
 * Deliberately does NOT nuke the session just because *a* request 401'd
 * while a token IS present. A hard refresh (and a fresh login) fires a dozen
 * queries in parallel (weavers, batches, payments, QC, …); a single
 * transient 401 on any one of them (backend cold-start reconnecting to the
 * DB, a brief race between storing the token and the first request reading
 * it, a role-scoped endpoint) used to clear localStorage and redirect
 * immediately, logging the user out and wiping every other query's data
 * with it — indistinguishable from "my details got erased on refresh", and
 * (confirmed the hard way) capable of bouncing a just-completed login
 * straight back out before the portal ever rendered. With a token present,
 * that one request is left to fail as an ApiError (the caller's own
 * error/retry UI handles it) instead of tearing down the whole session.
 * Kept dependency-free (no useAuth import) since this module is used
 * outside React component trees.
 *
 * The one exception is AUTH_SESSION_EXPIRED, which the backend reports
 * distinctly (jwt-auth.guard.ts) only for a token passport's own JWT
 * verification recognises as *expired* — never for a race, a cold start, or
 * a role check. That case tears the session down and routes to
 * /session-expired — a screen that says what happened and returns the user
 * where they were, rather than a bare login form that looks like they were
 * signed out at random.
 */
function handleUnauthorized(code: ErrorCode) {
  if (typeof window === "undefined") return;

  if (code === "AUTH_SESSION_EXPIRED") {
    clearSession();
    if (window.location.pathname !== "/session-expired") {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/session-expired?returnTo=${encodeURIComponent(returnTo)}`);
    }
    return;
  }

  // Cookie mode has none of the races described above: the cookie is set by
  // the login response itself, before the app marks anyone signed in. So
  // AUTH_REQUIRED there means the cookie is really gone and so is the session.
  const hasToken =
    !COOKIE_AUTH && !!(localStorage.getItem("token") || sessionStorage.getItem("token"));
  if (hasToken) return;
  clearSession();
  if (window.location.pathname !== "/login") {
    window.location.assign("/login");
  }
}

function parseErrorBody(body: unknown, status: number): ApiError {
  const errBody = body as ApiErrorBody | null;
  const message = errBody?.message
    ? Array.isArray(errBody.message)
      ? errBody.message.join(", ")
      : errBody.message
    : `Request failed with status ${status}`;
  const code = isErrorCode(errBody?.code) ? errBody.code : defaultCodeForStatus(status);
  return new ApiError(status, message, code, errBody?.fields);
}

/**
 * Wraps fetch with a timeout and with the activity signal that drives the
 * "still working…" hint. Turns a thrown TypeError (the only thing fetch
 * gives us for a dead network) into a typed NetworkError, so callers never
 * have to guess whether an unknown error was a connectivity problem.
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
  priority = false
): Promise<Response> {
  // Wait for a free slot first (see requestQueue.ts) — the timeout and the
  // "still working…" hint only start once the request is actually sent.
  const release = await acquireSlot(priority || isPriorityRequest(url, init.method));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestId = notifyRequestStarted();

  try {
    return await fetch(url, {
      ...init,
      // Cross-origin fetches leave cookies out unless asked; cookie mode needs them.
      ...(COOKIE_AUTH ? { credentials: "include" as const } : {}),
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted) {
      throw new NetworkError("NETWORK_TIMEOUT", "The server took too long to respond.");
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new NetworkError("NETWORK_OFFLINE", "You appear to be offline.");
    }
    throw new NetworkError("NETWORK_OFFLINE", "Could not reach the server.");
  } finally {
    clearTimeout(timeout);
    notifyRequestSettled(requestId);
    release();
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const error = parseErrorBody(body, res.status);
    if (res.status === 401) {
      handleUnauthorized(error.code);
    }
    throw error;
  }

  return (body as ApiSuccessBody<T>).data;
}

async function request<T>(path: string, init?: RequestInit, opts?: RequestOptions): Promise<T> {
  const res = await sendAuthenticated(() =>
    fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
          ...init?.headers,
        },
      },
      opts?.timeoutMs,
      opts?.priority
    )
  );

  return handleResponse<T>(res);
}

async function requestForm<T>(path: string, formData: FormData, opts?: RequestOptions): Promise<T> {
  const res = await sendAuthenticated(() =>
    fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      {
        method: "POST",
        headers: { ...getAuthHeaders() },
        body: formData,
      },
      opts?.timeoutMs,
      opts?.priority
    )
  );

  return handleResponse<T>(res);
}

export const apiClient = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>(path, undefined, opts),
  post: <T>(path: string, payload: unknown, opts?: RequestOptions) =>
    request<T>(path, { method: "POST", body: JSON.stringify(payload) }, opts),
  patch: <T>(path: string, payload: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(payload) }),
  // For endpoints that replace a record wholesale rather than merge fields
  // into it — an upsert keyed by something in the path, typically.
  put: <T>(path: string, payload: unknown) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(payload) }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  postForm: <T>(path: string, formData: FormData, opts?: RequestOptions) =>
    requestForm<T>(path, formData, opts),
};
