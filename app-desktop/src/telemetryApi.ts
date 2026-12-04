import { API_BASE } from "./api";

export type TelemetryLevel = "info" | "warning" | "error";

export interface TelemetryEvent {
  id: number;
  started_at: number;
  ended_at: number | null;
  duration_ms: number | null;
  kind: string;
  level: TelemetryLevel;
  name: string | null;
  status: string | null;
  session_id: string | null;
  turn_id: string | null;
  request_id: string | null;
  project_id: string | null;
  message: string | null;
  data: Record<string, unknown>;
  has_payload: boolean;
  session_title?: string | null;
}

export interface RelatedEvent {
  id: number;
  kind: string;
  level: TelemetryLevel;
  name: string | null;
  status: string | null;
  started_at: number;
  duration_ms: number | null;
}

export interface TelemetryEventDetail extends TelemetryEvent {
  payload: { request: unknown; response: unknown } | null;
  related: RelatedEvent[];
}

export interface EventPage {
  events: TelemetryEvent[];
  next_before_id: number | null;
  now: number;
}

export interface Latency {
  p50: number | null;
  p95: number | null;
  max: number | null;
  count: number;
}

export interface SeriesBucket {
  t: number;
  http: number;
  model: number;
  tool: number;
  turn: number;
  errors: number;
  warnings: number;
}

export interface ModelStats {
  model: string;
  calls: number;
  errors: number;
  length_cuts: number;
  tokens: number;
  cost_usd: number;
  latency: Latency;
  first_token: Latency;
}

export interface ToolStats {
  tool: string;
  calls: number;
  errors: number;
  latency: Latency;
}

export interface RouteStats {
  route: string;
  count: number;
  errors: number;
  latency: Latency;
}

export interface TelemetryStats {
  period: { since: number; until: number; bucket_seconds: number; key: string };
  totals: Partial<Record<string, number>>;
  latency: Partial<Record<"http" | "model" | "first_token" | "tool" | "turn", Latency>>;
  series: SeriesBucket[];
  models: ModelStats[];
  tools: ToolStats[];
  routes: RouteStats[];
  recent_errors: TelemetryEvent[];
  storage: StorageInfo;
}

export interface StorageInfo {
  events: number;
  oldest: number | null;
  bytes: number;
}

export interface SessionActivity {
  session_id: string;
  title: string | null;
  project_id: string | null;
  project_name: string | null;
  first_at: number;
  last_at: number;
  turns: number;
  running: number;
  model_calls: number;
  tool_calls: number;
  errors: number;
  warnings: number;
  tokens: number;
  cost_usd: number;
  busy_ms: number;
  models: string[];
}

export interface SessionTrace {
  session_id: string;
  title: string | null;
  events: TelemetryEvent[];
  now: number;
}

export interface TelemetrySettings {
  capture_payloads: boolean;
  retention_days: number;
  storage: StorageInfo;
}

export type Period = "1h" | "6h" | "24h" | "7d" | "30d";

export const PERIODS: { value: Period; label: string; seconds: number }[] = [
  { value: "1h", label: "1 heure", seconds: 3600 },
  { value: "6h", label: "6 heures", seconds: 6 * 3600 },
  { value: "24h", label: "24 heures", seconds: 86400 },
  { value: "7d", label: "7 jours", seconds: 7 * 86400 },
  { value: "30d", label: "30 jours", seconds: 30 * 86400 },
];

export interface EventQuery {
  since?: number;
  until?: number;
  kinds?: string[];
  levels?: string[];
  sessionId?: string;
  turnId?: string;
  requestId?: string;
  q?: string;
  beforeId?: number;
  limit?: number;
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init);
  if (!response.ok) throw new Error(`${String(response.status)} ${response.statusText}`);
  return (await response.json()) as T;
}

export function fetchEvents(query: EventQuery): Promise<EventPage> {
  const params = new URLSearchParams();
  if (query.since !== undefined) params.set("since", String(query.since));
  if (query.until !== undefined) params.set("until", String(query.until));
  if (query.kinds?.length) params.set("kinds", query.kinds.join(","));
  if (query.levels?.length) params.set("levels", query.levels.join(","));
  if (query.sessionId) params.set("session_id", query.sessionId);
  if (query.turnId) params.set("turn_id", query.turnId);
  if (query.requestId) params.set("request_id", query.requestId);
  if (query.q) params.set("q", query.q);
  if (query.beforeId !== undefined) params.set("before_id", String(query.beforeId));
  params.set("limit", String(query.limit ?? 150));
  return getJson(`/telemetry/events?${params.toString()}`);
}

export function fetchEvent(id: number): Promise<TelemetryEventDetail> {
  return getJson(`/telemetry/events/${String(id)}`);
}

export function fetchStats(period: Period): Promise<TelemetryStats> {
  return getJson(`/telemetry/stats?period=${period}`);
}

export function fetchSessions(period: Period): Promise<SessionActivity[]> {
  return getJson(`/telemetry/sessions?period=${period}`);
}

export function fetchTrace(sessionId: string): Promise<SessionTrace> {
  return getJson(`/telemetry/sessions/${encodeURIComponent(sessionId)}/trace`);
}

export function fetchTelemetrySettings(): Promise<TelemetrySettings> {
  return getJson("/telemetry/settings");
}

export function saveTelemetrySettings(
  settings: Pick<TelemetrySettings, "capture_payloads" | "retention_days">,
): Promise<TelemetrySettings> {
  return getJson("/telemetry/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
}

export async function clearTelemetry(): Promise<void> {
  await getJson("/telemetry/events", { method: "DELETE" });
}

export interface KindInfo {
  label: string;
  short: string;
  color: string | null;
}

export const KIND_INFO: Record<string, KindInfo> = {
  turn: { label: "Tour de conversation", short: "Tour", color: null },
  model_call: { label: "Appel modèle", short: "Modèle", color: "var(--tele-model)" },
  tool_call: { label: "Appel d'outil", short: "Outil", color: "var(--tele-tool)" },
  http_request: { label: "Requête HTTP", short: "HTTP", color: "var(--tele-http)" },
  compression: { label: "Compression d'historique", short: "Compression", color: "var(--tele-compression)" },
  info: { label: "Message de la boucle", short: "Info", color: null },
  loop_error: { label: "Erreur de la boucle", short: "Erreur", color: null },
  exception: { label: "Exception", short: "Exception", color: null },
  confirmation: { label: "Demande d'accord", short: "Accord", color: null },
  chat_rejected: { label: "Message refusé", short: "Refus", color: null },
  log: { label: "Log serveur", short: "Log", color: null },
  client_error: { label: "Erreur de l'interface", short: "Interface", color: null },
  server: { label: "Serveur", short: "Serveur", color: null },
  subagent_model_call: { label: "Appel modèle (sous-agent)", short: "Sous-agent", color: "var(--tele-model)" },
  subagent_tool_call: { label: "Appel d'outil (sous-agent)", short: "Sous-agent", color: "var(--tele-tool)" },
  image_generation: { label: "Génération d'image", short: "Image", color: "var(--tele-model)" },
};

export function kindInfo(kind: string): KindInfo {
  return KIND_INFO[kind] ?? { label: kind.replace(/_/g, " "), short: kind.replace(/_/g, " "), color: null };
}

export interface KindFilter {
  value: string;
  label: string;
  kinds: string[];
  levels?: TelemetryLevel[];
}

export const KIND_FILTERS: KindFilter[] = [
  { value: "all", label: "Tout", kinds: [] },
  { value: "problems", label: "Problèmes", kinds: [], levels: ["warning", "error"] },
  { value: "turns", label: "Tours", kinds: ["turn"] },
  { value: "model", label: "Modèle", kinds: ["model_call", "subagent_model_call", "orchestrator_plan_call", "orchestrator_subtask_call", "orchestrator_synthesis_call", "image_generation", "image_generation_error"] },
  { value: "tools", label: "Outils", kinds: ["tool_call", "subagent_tool_call", "orchestrator_subtask_tool_call"] },
  { value: "http", label: "HTTP", kinds: ["http_request"] },
  { value: "loop", label: "Boucle", kinds: ["info", "loop_error", "compression", "confirmation", "chat_rejected"] },
  { value: "system", label: "Système", kinds: ["log", "exception", "client_error", "server"] },
];

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "-";
  if (ms < 1) return "<1\u00a0ms";
  if (ms < 1000) return `${String(Math.round(ms))}\u00a0ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)}\u00a0s`;
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes)}\u00a0min\u00a0${String(Math.round(seconds % 60)).padStart(2, "0")}\u00a0s`;
}

export function elapsedMs(event: TelemetryEvent, now: number): number {
  return event.duration_ms ?? Math.max(0, (now - event.started_at) * 1000);
}

const timeFormat = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateTimeFormat = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short" });

export function formatClock(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${timeFormat.format(date)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function formatDateTime(epochSeconds: number): string {
  return dateTimeFormat.format(new Date(epochSeconds * 1000));
}

export function formatPreciseDateTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${dateTimeFormat.format(date)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function formatDay(epochSeconds: number): string {
  return dayFormat.format(new Date(epochSeconds * 1000));
}

export function isToday(epochSeconds: number): boolean {
  return new Date(epochSeconds * 1000).toDateString() === new Date().toDateString();
}

export function formatWhen(epochSeconds: number): string {
  return isToday(epochSeconds) ? formatClock(epochSeconds) : formatDateTime(epochSeconds);
}

export function formatRelative(epochSeconds: number, now: number): string {
  const delta = Math.max(0, now - epochSeconds);
  if (delta < 60) return "à l'instant";
  if (delta < 3600) return `il y a ${String(Math.floor(delta / 60))} min`;
  if (delta < 86400) return `il y a ${String(Math.floor(delta / 3600))} h`;
  return `il y a ${String(Math.floor(delta / 86400))} j`;
}

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} k`;
  return `${(value / 1_000_000).toFixed(2)} M`;
}

export function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  if (value === 0) return "0 $";
  if (value < 0.01) return `${value.toFixed(4)} $`;
  return `${value.toFixed(2)} $`;
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${String(value)} o`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} Ko`;
  return `${(value / 1024 / 1024).toFixed(1)} Mo`;
}

export function eventTitle(event: TelemetryEvent): string {
  switch (event.kind) {
    case "http_request":
      return event.name ?? "requête";
    case "turn":
      return event.message ?? "tour sans message";
    case "model_call":
      return event.name ?? "modèle";
    case "tool_call":
      return event.name ?? "outil";
    default:
      return event.message ?? event.name ?? kindInfo(event.kind).label;
  }
}

export function eventSubtitle(event: TelemetryEvent): string | null {
  const d = event.data;
  switch (event.kind) {
    case "model_call": {
      const parts: string[] = [];
      const tokens = num(d.total_tokens);
      if (tokens !== null) parts.push(`${formatTokens(tokens)} tokens`);
      const reasoning = num(d.reasoning_tokens);
      if (reasoning) parts.push(`${formatTokens(reasoning)} de raisonnement`);
      const ttft = num(d.first_token_seconds);
      if (ttft !== null) parts.push(`1er token ${formatMs(ttft * 1000)}`);
      const tools = Array.isArray(d.tool_names) ? (d.tool_names as unknown[]).filter((t): t is string => typeof t === "string") : [];
      if (tools.length) parts.push(`→ ${tools.join(", ")}`);
      const effort = str(d.reasoning_effort);
      if (effort) parts.push(`raisonnement ${effort}`);
      return parts.join(" · ") || null;
    }
    case "tool_call": {
      if (event.level !== "info" && event.message) return event.message;
      const chars = num(d.result_chars);
      const wait = num(d.approval_wait_seconds);
      const parts: string[] = [];
      if (chars !== null) parts.push(`${formatTokens(chars)} caractères`);
      if (wait) parts.push(`attente d'accord ${formatMs(wait * 1000)}`);
      return parts.join(" · ") || null;
    }
    case "turn": {
      const parts: string[] = [];
      const calls = num(d.model_calls);
      const tools = num(d.tool_calls);
      if (calls !== null) parts.push(`${String(calls)} appel${calls > 1 ? "s" : ""} modèle`);
      if (tools) parts.push(`${String(tools)} outil${tools > 1 ? "s" : ""}`);
      const tokens = num(d.total_tokens);
      if (tokens) parts.push(`${formatTokens(tokens)} tokens`);
      const cost = num(d.cost_usd);
      if (cost) parts.push(formatCost(cost));
      const error = str(d.error);
      if (error) parts.push(error);
      return parts.join(" · ") || null;
    }
    case "http_request":
      return event.message;
    case "compression": {
      const before = num(d.chars_before);
      const after = num(d.chars_after);
      return before !== null && after !== null ? `${formatTokens(before)} → ${formatTokens(after)} caractères` : null;
    }
    default:
      return event.kind === "info" || event.kind === "loop_error" ? null : event.message && event.name ? event.name : null;
  }
}

export function statusLabel(event: TelemetryEvent): string | null {
  if (event.ended_at === null) return "en cours";
  const status = event.status;
  if (!status) return null;
  const labels: Record<string, string> = {
    done: "terminé",
    error: "erreur",
    exception: "exception",
    cancelled: "annulé",
    disconnected: "déconnecté",
    interrupted: "interrompu",
    length: "coupé (longueur)",
    stop: "ok",
    tool_calls: "outils",
    ok: "ok",
    aborted: "abandonné",
    rejected: "refusé",
    compressed: "compressé",
  };
  return labels[status] ?? status;
}

export async function reportClientError(payload: {
  message: string;
  source: string;
  stack?: string | null;
  context?: Record<string, unknown>;
}): Promise<void> {
  try {
    await fetch(`${API_BASE}/telemetry/client`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: payload.message.slice(0, 4000),
        source: payload.source,
        stack: payload.stack?.slice(0, 20000) ?? null,
        url: window.location.href.slice(0, 2000),
        context: payload.context ?? null,
      }),
    });
  } catch {
    return;
  }
}
