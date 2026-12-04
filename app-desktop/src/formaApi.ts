import { API_BASE } from "./api";

export const FORMA_SHOW_SCENE_TOOL = "mcp__forma__show_scene";
export const FORMA_ANIM_SHOW_TOOL = "mcp__forma__anim_show";
export const FORMA_ANIM_PREVIEW_TOOL = "mcp__forma__anim_preview";

export type FormaFileKind = "glb" | "png" | "stl";

export interface FormaSceneRef {
  sceneId: string;
  conversationId: string;
  title: string;
  parts: number;
  triangles: number;
}

export interface FormaSceneMeta {
  id: string;
  index: number;
  title: string;
  parts: string[];
  part_count: number;
  triangles: number;
  glb_bytes: number;
  forma_version: string;
  has_png: boolean;
  animated?: boolean;
  base_scene?: string;
  clips?: FormaSceneClip[];
  created_at: string;
  urls: Partial<Record<FormaFileKind, string | null>>;
}

export interface FormaSceneClip {
  name: string;
  duration: number;
  loop: boolean;
}

export interface FormaScenesResponse {
  conversation_id: string;
  scenes: FormaSceneMeta[];
  hidden: string[];
  evals: number;
}

export interface FormaVersionEntry {
  version: string;
  published_at: string | null;
  notes: string;
  release_url: string | null;
  prerelease: boolean;
  on_npm: boolean;
  installed: boolean;
  bundled: boolean;
  active: boolean;
  installing: boolean;
}

export interface FormaVersions {
  active: string | null;
  bundled: string | null;
  installed: string[];
  available: FormaVersionEntry[];
  latest: string | null;
  updateAvailable: boolean;
  checked_at: string;
  errors: string[];
}

export interface FormaInstallResult {
  ok: boolean;
  version: string;
  already_installed: boolean;
  log: string;
}

export interface FormaActivateResult {
  ok: boolean;
  previous: string | null;
  active: string;
  replayed: { conversation_id: string; evals: number; failed_evals: number }[];
  failed: { conversation_id: string; error: string }[];
}

const SCENE_ID_RE = /^scene-\d{3,6}$/;
const PREVIEW_ID_RE = /^preview-\d{3,6}$/;

export function isFormaShowSceneTool(tool: string): boolean {
  return tool === FORMA_SHOW_SCENE_TOOL || tool === FORMA_ANIM_SHOW_TOOL;
}

function* jsonLines(result: string): Generator<Record<string, unknown>> {
  const lines = result.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim() ?? "";
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      continue;
    }
    if (data && typeof data === "object" && !Array.isArray(data)) yield data as Record<string, unknown>;
  }
}

export function formaPreviewUrl(sessionId: string, previewId: string): string {
  return `${API_BASE}/forma/sessions/${encodeURIComponent(sessionId)}/previews/${previewId}.png`;
}

export function formaToolImageUrl(tool: string, result: string, sessionId: string): string | null {
  if (tool === FORMA_ANIM_PREVIEW_TOOL || tool === FORMA_ANIM_SHOW_TOOL) {
    for (const record of jsonLines(result)) {
      const previewId = record.preview_id;
      if (typeof previewId === "string" && PREVIEW_ID_RE.test(previewId)) return formaPreviewUrl(sessionId, previewId);
    }
    if (tool === FORMA_ANIM_PREVIEW_TOOL) return null;
  }
  if (tool === FORMA_SHOW_SCENE_TOOL || tool === FORMA_ANIM_SHOW_TOOL) {
    const scene = parseShowSceneResult(result);
    return scene ? formaSceneFileUrl(sessionId, scene.sceneId, "png") : null;
  }
  return null;
}

export function parseShowSceneResult(result: string): FormaSceneRef | null {
  for (const record of jsonLines(result)) {
    const sceneId = record.scene_id;
    if (typeof sceneId !== "string" || !SCENE_ID_RE.test(sceneId)) continue;
    return {
      sceneId,
      conversationId: typeof record.conversation_id === "string" ? record.conversation_id : "",
      title: typeof record.title === "string" ? record.title : sceneId,
      parts: typeof record.parts === "number" ? record.parts : 0,
      triangles: typeof record.triangles === "number" ? record.triangles : 0,
    };
  }
  return null;
}

export function latestFormaScene(
  items: Iterable<{ kind: string; tool?: string; result?: string }>,
): FormaSceneRef | null {
  let latest: FormaSceneRef | null = null;
  for (const item of items) {
    if (item.kind !== "tool" || !item.tool || !isFormaShowSceneTool(item.tool)) continue;
    const scene = parseShowSceneResult(item.result ?? "");
    if (scene) latest = scene;
  }
  return latest;
}

export function formaSceneFileUrl(sessionId: string, sceneId: string, kind: FormaFileKind): string {
  return `${API_BASE}/forma/sessions/${encodeURIComponent(sessionId)}/scenes/${sceneId}.${kind}`;
}

export class FormaApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new FormaApiError("Impossible de contacter l’API Triton.", 0);
  }
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const message =
      typeof record.error === "string"
        ? record.error
        : typeof record.detail === "string"
          ? record.detail
          : `Erreur ${response.status}`;
    throw new FormaApiError(message, response.status);
  }
  return body as T;
}

export async function fetchFormaStatus(): Promise<boolean> {
  try {
    const data = await request<{ enabled?: unknown }>("/forma/status");
    return data.enabled === true;
  } catch {
    return false;
  }
}

export function fetchFormaVersions(): Promise<FormaVersions> {
  return request<FormaVersions>("/forma/versions");
}

export function checkFormaVersions(): Promise<FormaVersions> {
  return request<FormaVersions>("/forma/versions/check", { method: "POST" });
}

export function installFormaVersion(version: string): Promise<FormaInstallResult> {
  return request<FormaInstallResult>(`/forma/versions/${encodeURIComponent(version)}/install`, {
    method: "POST",
  });
}

export function activateFormaVersion(version: string): Promise<FormaActivateResult> {
  return request<FormaActivateResult>(`/forma/versions/${encodeURIComponent(version)}/activate`, {
    method: "POST",
  });
}

export function deleteFormaVersion(version: string): Promise<unknown> {
  return request<unknown>(`/forma/versions/${encodeURIComponent(version)}`, { method: "DELETE" });
}

export function fetchFormaScenes(sessionId: string): Promise<FormaScenesResponse> {
  return request<FormaScenesResponse>(`/forma/sessions/${encodeURIComponent(sessionId)}/scenes`);
}

export async function fetchFormaSceneFile(
  sessionId: string,
  sceneId: string,
  kind: FormaFileKind,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(formaSceneFileUrl(sessionId, sceneId, kind), { signal });
  if (!response.ok) throw new FormaApiError(`Erreur ${response.status}`, response.status);
  return response.arrayBuffer();
}

export type FormaVersionAction = "install" | "activate" | "delete";

export function versionActions(entry: FormaVersionEntry): FormaVersionAction[] {
  const available = entry.installed || entry.bundled;
  const actions: FormaVersionAction[] = [];
  if (!available && entry.on_npm) actions.push("install");
  if (available && !entry.active) actions.push("activate");
  if (entry.installed && !entry.active && !entry.bundled) actions.push("delete");
  return actions;
}

export function shouldShowUpdateBadge(versions: FormaVersions | null): boolean {
  return Boolean(versions?.updateAvailable && versions.latest && versions.latest !== versions.active);
}

export function formatReleaseDate(value: string | null): string {
  if (!value) return "date inconnue";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "date inconnue";
  return date.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}
