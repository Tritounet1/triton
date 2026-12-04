import { describe, expect, it } from "vitest";
import { parseRoute, routePath, type Route } from "./router";

describe("router", () => {
  const routes: [string, Route][] = [
    ["/", { page: "chat", sessionId: null }],
    ["/c/2026-12-04_170000-abc", { page: "chat", sessionId: "2026-12-04_170000-abc" }],
    ["/c/abc/historique", { page: "history", sessionId: "abc" }],
    ["/recherche", { page: "search" }],
    ["/taches/t%201", { page: "task", taskId: "t 1" }],
    ["/journal", { page: "journal", tab: "overview", sessionId: null, eventId: null }],
    ["/journal/evenements?evenement=42", { page: "journal", tab: "events", sessionId: null, eventId: 42 }],
    ["/journal/conversations", { page: "journal", tab: "conversations", sessionId: null, eventId: null }],
    ["/journal/conversations/abc?evenement=7", { page: "journal", tab: "conversations", sessionId: "abc", eventId: 7 }],
  ];

  it.each(routes)("round-trips %s", (url, route) => {
    const [pathname, search = ""] = url.split("?");
    expect(parseRoute(pathname ?? "", search ? `?${search}` : "")).toEqual(route);
    expect(routePath(route)).toBe(url);
  });

  it.each(["/c", "/c/abc/autre", "/journal/inconnu", "/journal/evenements/abc", "/taches", "/n-importe-quoi", "/c/%E0%A4%A"])(
    "falls back to a new conversation for %s",
    (pathname) => {
      expect(parseRoute(pathname)).toEqual({ page: "chat", sessionId: null });
    },
  );

  it("ignores a malformed event id", () => {
    expect(parseRoute("/journal", "?evenement=abc")).toEqual({ page: "journal", tab: "overview", sessionId: null, eventId: null });
  });
});
