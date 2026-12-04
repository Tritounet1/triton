import { useSyncExternalStore } from "react";

export type JournalTab = "overview" | "events" | "conversations";

export type Route =
  | { page: "chat"; sessionId: string | null }
  | { page: "history"; sessionId: string }
  | { page: "search" }
  | { page: "task"; taskId: string }
  | { page: "journal"; tab: JournalTab; sessionId: string | null; eventId: number | null };

const JOURNAL_TABS: Record<string, JournalTab> = {
  "": "overview",
  evenements: "events",
  conversations: "conversations",
};

const JOURNAL_SEGMENTS: Record<JournalTab, string> = {
  overview: "",
  events: "evenements",
  conversations: "conversations",
};

function decode(segment: string): string | null {
  try {
    const value = decodeURIComponent(segment);
    return value ? value : null;
  } catch {
    return null;
  }
}

export function parseRoute(pathname: string, search = ""): Route {
  const parts = pathname.split("/").filter(Boolean);
  const [head, second, third, ...rest] = parts;
  const id = second ? decode(second) : null;

  if (head === "c" && id && !rest.length) {
    if (third === "historique") return { page: "history", sessionId: id };
    if (third === undefined) return { page: "chat", sessionId: id };
  }
  if (head === "recherche" && parts.length === 1) return { page: "search" };
  if (head === "taches" && id && parts.length === 2) return { page: "task", taskId: id };
  if (head === "journal") {
    const tab = JOURNAL_TABS[second ?? ""];
    const sessionId = tab === "conversations" && third ? decode(third) : null;
    if (tab && rest.length === 0 && (third === undefined || sessionId)) {
      const raw = new URLSearchParams(search).get("evenement");
      const eventId = raw && /^\d+$/.test(raw) ? Number(raw) : null;
      return { page: "journal", tab, sessionId, eventId };
    }
  }
  return { page: "chat", sessionId: null };
}

export function routePath(route: Route): string {
  switch (route.page) {
    case "chat":
      return route.sessionId ? `/c/${encodeURIComponent(route.sessionId)}` : "/";
    case "history":
      return `/c/${encodeURIComponent(route.sessionId)}/historique`;
    case "search":
      return "/recherche";
    case "task":
      return `/taches/${encodeURIComponent(route.taskId)}`;
    case "journal": {
      const segments = ["journal", JOURNAL_SEGMENTS[route.tab]];
      if (route.tab === "conversations" && route.sessionId) segments.push(encodeURIComponent(route.sessionId));
      const path = `/${segments.filter(Boolean).join("/")}`;
      return route.eventId === null ? path : `${path}?evenement=${String(route.eventId)}`;
    }
  }
}

const listeners = new Set<() => void>();

function currentLocation(): string {
  return window.location.pathname + window.location.search;
}

function emit() {
  for (const listener of listeners) listener();
}

export function navigate(route: Route, options: { replace?: boolean } = {}) {
  const target = routePath(route);
  if (target === currentLocation()) return;
  if (options.replace) window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

let cachedKey = "";
let cachedRoute: Route = { page: "chat", sessionId: null };

export function onRouteChange(listener: () => void) {
  return subscribe(listener);
}

export function currentRoute(): Route {
  const key = currentLocation();
  if (key !== cachedKey) {
    cachedKey = key;
    cachedRoute = parseRoute(window.location.pathname, window.location.search);
  }
  return cachedRoute;
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, currentRoute);
}

export function routeSessionId(route: Route): string | null | undefined {
  if (route.page === "chat" || route.page === "history") return route.sessionId;
  return undefined;
}
