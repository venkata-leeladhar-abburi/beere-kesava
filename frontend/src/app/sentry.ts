/**
 * Error tracking; a no-op unless VITE_SENTRY_DSN is set at build time. The SDK
 * is imported dynamically so it never weighs on the initial bundle (or loads at
 * all) when no DSN is configured.
 */
type SentryModule = typeof import("@sentry/react");

let sentry: Promise<SentryModule> | null = null;

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn) return;
  sentry = import("@sentry/react").then((Sentry) => {
    Sentry.init({
      dsn,
      environment: import.meta.env.MODE,
      // The deployed commit, so an issue names the deploy that introduced it.
      // Vercel exposes it to Vite builds as VITE_VERCEL_GIT_COMMIT_SHA.
      release: (import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA as string | undefined) || undefined,
      // Errors only. Tracing would spend the free plan's quota on every page
      // load; turn it on deliberately if it's ever needed.
      tracesSampleRate: 0,
    });
    return Sentry;
  });
}

/**
 * Reports an error the app caught itself. The SDK sees uncaught errors on its
 * own, but a crash an ErrorBoundary catches never reaches it: in a production
 * build React swallows it, so without this a page that crashed for a customer
 * left no trace anywhere.
 */
export function reportError(error: unknown, componentStack?: string | null): void {
  if (!sentry) return;
  void sentry.then((Sentry) => {
    Sentry.withScope((scope) => {
      if (componentStack) scope.setContext("react", { componentStack });
      Sentry.captureException(error);
    });
  });
}
