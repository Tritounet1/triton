import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "../api";
import { formatSessionLabel } from "../chatMessages";

export interface Session {
  id: string;
  title: string | null;
  project_id: string | null;
  pinned: boolean;
}

export const SESSION_STORAGE_KEY = "triton_session_id";

interface UseSessionsOptions {
  onNavigate: () => void;
  onConversationReset: (sessionId: string | null, projectId: string | null) => void;
}

export function useSessions({ onNavigate, onConversationReset }: UseSessionsOptions) {
  const [sessionId, setSessionId] = useState<string | null>(() =>
    localStorage.getItem(SESSION_STORAGE_KEY),
  );
  const [sessions, setSessions] = useState<Session[]>([]);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [deletingSession, setDeletingSession] = useState<Session | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const onNavigateRef = useRef(onNavigate);
  const onConversationResetRef = useRef(onConversationReset);
  useEffect(() => {
    onNavigateRef.current = onNavigate;
    onConversationResetRef.current = onConversationReset;
  });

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
    onNavigateRef.current();
    if (id === sessionId) return;
    setSessionId(id);
    localStorage.setItem(SESSION_STORAGE_KEY, id);
    onConversationResetRef.current(
      id,
      sessions.find((s) => s.id === id)?.project_id ?? null,
    );
  }

  const startNewSession = useCallback(() => {
    onNavigateRef.current();
    setSessionId(null);
    localStorage.removeItem(SESSION_STORAGE_KEY);
    onConversationResetRef.current(null, null);
  }, []);

  function startProjectSession(projectId: string) {
    onNavigateRef.current();
    setSessionId(null);
    localStorage.removeItem(SESSION_STORAGE_KEY);
    onConversationResetRef.current(null, projectId);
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
