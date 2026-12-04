import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "../api";
import { formatSessionLabel } from "../chatMessages";
import { currentRoute, navigate, onRouteChange, routeSessionId } from "../router";

export interface Session {
  id: string;
  title: string | null;
  project_id: string | null;
  pinned: boolean;
}

export const SESSION_STORAGE_KEY = "triton_session_id";

interface UseSessionsOptions {
  onConversationReset: (sessionId: string | null, projectId: string | null) => void;
}

function initialSessionId(): string | null {
  const fromRoute = routeSessionId(currentRoute());
  if (fromRoute) {
    localStorage.setItem(SESSION_STORAGE_KEY, fromRoute);
    return fromRoute;
  }
  const stored = localStorage.getItem(SESSION_STORAGE_KEY);
  if (fromRoute === null && stored) navigate({ page: "chat", sessionId: stored }, { replace: true });
  return stored;
}

export function useSessions({ onConversationReset }: UseSessionsOptions) {
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [deletingSession, setDeletingSession] = useState<Session | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const onConversationResetRef = useRef(onConversationReset);
  const sessionIdRef = useRef(sessionId);
  const sessionsRef = useRef(sessions);
  useEffect(() => {
    onConversationResetRef.current = onConversationReset;
    sessionsRef.current = sessions;
  });

  const applySession = useCallback((id: string | null, projectId: string | null) => {
    sessionIdRef.current = id;
    setSessionId(id);
    if (id) localStorage.setItem(SESSION_STORAGE_KEY, id);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
    onConversationResetRef.current(id, projectId);
  }, []);

  useEffect(
    () =>
      onRouteChange(() => {
        const id = routeSessionId(currentRoute());
        if (id === undefined || id === sessionIdRef.current) return;
        applySession(id, sessionsRef.current.find((s) => s.id === id)?.project_id ?? null);
      }),
    [applySession],
  );

  useEffect(() => {
    sessionIdRef.current = sessionId;
    const route = currentRoute();
    if (routeSessionId(route) === undefined || routeSessionId(route) === sessionId) return;
    if (route.page === "history" && sessionId) navigate({ page: "history", sessionId }, { replace: true });
    else navigate({ page: "chat", sessionId }, { replace: true });
  }, [sessionId]);

  // returns the loaded list (in addition to updating state) so the initial
  // mount can read the restored session's project_id off it - `setSessions`
  // alone wouldn't be visible yet within the same effect pass.
  const loadSessions = useCallback((): Promise<Session[]> => {
    return fetch(`${API_BASE}/sessions`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: Session[]) => {
        const reversed = [...list].reverse();
        setSessions(reversed);
        return reversed;
      })
      .catch(() => {
        // API unreachable: sidebar stays empty, app doesn't crash
        return [];
      });
  }, []);

  const markSessionCreated = useCallback((id: string) => {
    setSessionId(id);
    localStorage.setItem(SESSION_STORAGE_KEY, id);
  }, []);

  function switchSession(id: string) {
    if (id !== sessionIdRef.current) {
      applySession(id, sessions.find((s) => s.id === id)?.project_id ?? null);
    }
    navigate({ page: "chat", sessionId: id });
  }

  const startNewSession = useCallback(() => {
    applySession(null, null);
    navigate({ page: "chat", sessionId: null });
  }, [applySession]);

  function startProjectSession(projectId: string) {
    applySession(null, projectId);
    navigate({ page: "chat", sessionId: null });
  }

  function startRename(session: Session) {
    setEditingSessionId(session.id);
    setEditingValue(session.title ?? formatSessionLabel(session.id));
  }

  function cancelRename() {
    setEditingSessionId(null);
  }

  async function commitRename(id: string) {
    const title = editingValue.trim();
    setEditingSessionId(null);
    if (!title) return;

    await fetch(`${API_BASE}/sessions/${id}/title`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
  }

  async function togglePin(session: Session) {
    const pinned = !session.pinned;
    // optimistic: sidebar re-sorts immediately, no waiting on the
    // round-trip for a low-risk boolean toggle
    setSessions((prev) =>
      prev.map((s) => (s.id === session.id ? { ...s, pinned } : s)),
    );
    await fetch(`${API_BASE}/sessions/${session.id}/pin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned }),
    });
  }

  async function confirmDeleteSession() {
    if (!deletingSession) return;
    setIsDeleting(true);

    try {
      await fetch(`${API_BASE}/sessions/${deletingSession.id}`, {
        method: "DELETE",
      });
      setSessions((prev) => prev.filter((s) => s.id !== deletingSession.id));
      if (deletingSession.id === sessionId) {
        startNewSession();
      }
    } finally {
      setIsDeleting(false);
      setDeletingSession(null);
    }
  }

  const currentSession = sessions.find((s) => s.id === sessionId);
  const currentTitle =
    currentSession?.title ??
    (sessionId ? formatSessionLabel(sessionId) : "Nouvelle conversation");
  const topLevelSessions = sessions.filter((s) => s.project_id === null);

  return {
    sessionId,
    setSessionId,
    markSessionCreated,
    sessions,
    setSessions,
    topLevelSessions,
    currentTitle,
    loadSessions,
    switchSession,
    startNewSession,
    startProjectSession,
    editingSessionId,
    editingValue,
    setEditingValue,
    startRename,
    cancelRename,
    commitRename,
    togglePin,
    deletingSession,
    setDeletingSession,
    isDeleting,
    confirmDeleteSession,
  };
}
