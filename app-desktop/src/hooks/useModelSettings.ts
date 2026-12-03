import { useCallback, useEffect, useState } from "react";
import { API_BASE } from "../api";

export interface ChatModelInfo {
  id: string;
  name: string;
  supports_images: boolean;
  supports_files: boolean;
}

export interface ImageModelInfo {
  id: string;
  name: string;
  description: string;
}

export function useModelSettings(sessionId: string | null) {
  const [apiModel, setApiModel] = useState<string | null>(null);
  // same idea as the default chat model, but for the Images endpoint -
  // the two settings stay fully independent.
  const [imageModel, setImageModel] = useState<string | null>(null);
  // model specific to the current conversation, set via /model (PUT
  // /sessions/{id}/model) - overrides apiModel (the global default) while
  // set. null = no override, follows the global model.
  const [sessionModelOverride, setSessionModelOverride] = useState<
    string | null
  >(null);
  // /yolo for THIS conversation (see GET/POST /sessions/{id}/yolo) - shows
  // a persistent banner while active, not just a toggle toast, since it
  // silently changes what every following message does.
  const [yoloEnabled, setYoloEnabled] = useState(false);
  // OpenRouter catalog (id + capabilities), fetched once at startup, to
  // know if the current model supports images/PDFs (enables/filters the
  // composer's attach button) without duplicating that logic server-side.
  const [modelsCatalog, setModelsCatalog] = useState<ChatModelInfo[]>([]);
  const [imageModelsCatalog, setImageModelsCatalog] = useState<
    ImageModelInfo[]
  >([]);

  const refreshApiModel = useCallback(() => {
    fetch(`${API_BASE}/health`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok: boolean; model: string } | null) => {
        setApiModel(data?.model ?? null);
      })
      .catch(() => {
        setApiModel(null);
      });
  }, []);

  const refreshImageModel = useCallback(() => {
    fetch(`${API_BASE}/settings/image_model`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { model: string } | null) => {
        setImageModel(data?.model ?? null);
      })
      .catch(() => {
        setImageModel(null);
      });
  }, []);

  const loadModelCatalogs = useCallback(() => {
    fetch(`${API_BASE}/openrouter/models`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data: ChatModelInfo[]) => {
        setModelsCatalog(data);
      })
      .catch(() => {
        // OpenRouter API unreachable: the "attach" button stays disabled
      });

    fetch(`${API_BASE}/openrouter/image-models`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data: ImageModelInfo[]) => {
        setImageModelsCatalog(data);
      })
      .catch(() => {
        // image mode stays available, selector just keeps the configured
        // default model instead of a fresh list
      });
  }, []);

  // model override for the current conversation (see /model): no synchronous
  // reset to null here (not allowed in an effect - same guard as
  // McpSettings.tsx), so on sessionId change a stale override can briefly
  // stay shown until the request answers - same tradeoff already accepted in
  // SnapshotSection.tsx. Explicit reset happens in switchSession/
  // startNewSession/startProjectSession (event handlers, not an effect, so a
  // synchronous setState there is fine).
  useEffect(() => {
    if (!sessionId) return;
    fetch(`${API_BASE}/sessions/${sessionId}/model`)
      .then((r) => (r.ok ? r.json() : { model: null }))
      .then((data: { model: string | null }) => {
        setSessionModelOverride(data.model);
      })
      .catch(() => {
        setSessionModelOverride(null);
      });
  }, [sessionId]);

  // same principle as the sessionModelOverride effect above (no synchronous
  // reset here, done in switchSession/startNewSession/startProjectSession
  // instead).
  useEffect(() => {
    if (!sessionId) return;
    fetch(`${API_BASE}/sessions/${sessionId}/yolo`)
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((data: { enabled: boolean }) => {
        setYoloEnabled(data.enabled);
      })
      .catch(() => {
        setYoloEnabled(false);
      });
  }, [sessionId]);

  return {
    apiModel,
    imageModel,
    modelsCatalog,
    imageModelsCatalog,
    sessionModelOverride,
    setSessionModelOverride,
    yoloEnabled,
    setYoloEnabled,
    refreshApiModel,
    refreshImageModel,
    loadModelCatalogs,
  };
}
