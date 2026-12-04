import { reportClientError } from "./telemetryApi";

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
let windowStart = 0;
let sentInWindow = 0;
const recent = new Map<string, number>();

export function sendClientError(source: string, error: unknown, context?: Record<string, unknown>): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error ? error.stack ?? null : null;
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    sentInWindow = 0;
  }
  const key = `${source}|${message}`;
  const last = recent.get(key);
  if (sentInWindow >= MAX_PER_WINDOW || (last !== undefined && now - last < 5000)) return;
  recent.set(key, now);
  sentInWindow += 1;
  void reportClientError({ message, source, stack, context });
}

export function installClientErrorReporting(): void {
  window.addEventListener("error", (event) => {
    sendClientError("window", event.error ?? event.message, {
      file: event.filename,
      line: event.lineno,
      column: event.colno,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    sendClientError("promise", event.reason);
  });
}
