import { API_BASE } from "./api";

export interface ChatRequest {
  session_id: string | null;
  message: string;
  project_id: string | null;
  attachments: { name: string; data_url: string }[];
  edit_turn_index: number | null;
  model: string | null;
}

/** Owns the HTTP boundary of a streaming chat request; event handling stays separate. */
export function startChatStream(request: ChatRequest, signal: AbortSignal): Promise<Response> {
  return fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
}

export interface TurnSummary {
  session_id: string;
  user_message: string;
  started_at: number;
  finished_at: number | null;
  running: boolean;
  events: number;
}

export function followTurnStream(sessionId: string, after: number, signal: AbortSignal): Promise<Response> {
  return fetch(`${API_BASE}/chat/turns/${encodeURIComponent(sessionId)}/stream?after=${String(after)}`, {
    signal,
  });
}

export async function fetchTurn(sessionId: string): Promise<TurnSummary | null> {
  const response = await fetch(`${API_BASE}/chat/turns/${encodeURIComponent(sessionId)}`);
  if (!response.ok) throw new Error(`Erreur ${String(response.status)}`);
  return (await response.json()) as TurnSummary | null;
}

export async function fetchRunningTurns(): Promise<TurnSummary[]> {
  const response = await fetch(`${API_BASE}/chat/turns`);
  if (!response.ok) return [];
  return (await response.json()) as TurnSummary[];
}
