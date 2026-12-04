import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { ToggleButton } from "@astryxdesign/core/ToggleButton";
import { useEffect, useRef, useState } from "react";
import {
  fetchFormaSceneFile,
  fetchFormaScenes,
  formaSceneFileUrl,
  type FormaSceneMeta,
} from "./formaApi";
import {
  FormaViewer,
  formatDimensions,
  type FormaDimensions,
  type FormaViewerSettings,
} from "./formaViewerEngine";
import { CubeIcon, DownloadIcon, PauseIcon, PlayIcon, XIcon } from "./icons";

export interface FormaViewerPanelProps {
  sessionId: string;
  sceneId: string;
  onClose: () => void;
}

const INITIAL_SETTINGS: FormaViewerSettings = {
  wireframe: false,
  grid: true,
  autoRotate: false,
  night: false,
};

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

export default function FormaViewerPanel({ sessionId, sceneId, onClose }: FormaViewerPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<FormaViewer | null>(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [settings, setSettings] = useState<FormaViewerSettings>(INITIAL_SETTINGS);
  const settingsRef = useRef(settings);
  const [selectedId, setSelectedId] = useState(sceneId);
  const [lastSceneProp, setLastSceneProp] = useState(sceneId);
  const [loaded, setLoaded] = useState<{ id: string; dims: FormaDimensions; clips: string[] } | null>(null);
  const [activeClip, setActiveClip] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const [scenes, setScenes] = useState<FormaSceneMeta[]>([]);
  const [scenesError, setScenesError] = useState<string | null>(null);

  if (sceneId !== lastSceneProp) {
    setLastSceneProp(sceneId);
    setSelectedId(sceneId);
  }

  useEffect(() => {
    settingsRef.current = settings;
    viewerRef.current?.update(settings);
  }, [settings]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let viewer: FormaViewer;
    try {
      viewer = new FormaViewer(container, settingsRef.current);
    } catch {
      queueMicrotask(() => {
        setViewerError("WebGL n’est pas disponible dans ce navigateur.");
      });
      return;
    }
    viewerRef.current = viewer;
    queueMicrotask(() => {
      setViewerReady(true);
    });
    return () => {
      viewerRef.current = null;
      viewer.dispose();
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewerReady || !viewer) return;
    const controller = new AbortController();
    const isAborted = () => controller.signal.aborted;
    void (async () => {
      try {
        const buffer = await fetchFormaSceneFile(sessionId, selectedId, "glb", controller.signal);
        if (isAborted()) return;
        const result = await viewer.load(buffer);
        if (isAborted()) return;
        const first = result.clips[0] ?? null;
        viewer.setPaused(false);
        viewer.playClip(first);
        setPaused(false);
        setActiveClip(first);
        setLoaded({ id: selectedId, dims: result.dims, clips: result.clips });
      } catch {
        if (isAborted()) return;
        setFailed({ id: selectedId, message: "Impossible de charger cette scène." });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [sessionId, selectedId, viewerReady]);

  useEffect(() => {
    let cancelled = false;
    fetchFormaScenes(sessionId)
      .then((data) => {
        if (cancelled) return;
        setScenes([...data.scenes].sort((a, b) => b.index - a.index));
        setScenesError(null);
      })
      .catch(() => {
        if (!cancelled) setScenesError("Historique indisponible.");
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, sceneId]);

  const loading = loaded?.id !== selectedId && failed?.id !== selectedId && !viewerError;
  const error = viewerError ?? (failed?.id === selectedId ? failed.message : null);
  const selected = scenes.find((scene) => scene.id === selectedId);
  const dims = loaded?.id === selectedId ? loaded.dims : null;
  const clips = loaded?.id === selectedId ? loaded.clips : [];

  function chooseClip(name: string) {
    const next = activeClip === name ? null : name;
    setActiveClip(next);
    viewerRef.current?.playClip(next);
  }

  function togglePaused() {
    const next = !paused;
    setPaused(next);
    viewerRef.current?.setPaused(next);
  }

  function toggle(key: keyof FormaViewerSettings) {
    setSettings((current) => ({ ...current, [key]: !current[key] }));
  }

  return (
    <div className="flex h-full w-[46rem] shrink-0 flex-col border-l border-line bg-ground" data-testid="forma-viewer">
      <div className="flex min-h-[52px] items-center justify-between gap-2.5 border-b border-line py-2 pl-4 pr-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <CubeIcon className="h-4 w-4 shrink-0 text-ink-secondary" />
          <div className="flex min-w-0 flex-col leading-tight">
            <Text weight="semibold" className="block truncate">
              {selected?.title ?? selectedId}
            </Text>
            {selected && (
              <Text size="2xs" color="secondary" className="block truncate">
                {selected.part_count} pièces · {selected.triangles.toLocaleString("fr-FR")} triangles
                {selected.clips?.length ? ` · ${selected.clips.length} animation${selected.clips.length > 1 ? "s" : ""}` : ""}
              </Text>
            )}
          </div>
        </div>
        <IconButton label="Fermer" icon={<XIcon />} variant="ghost" size="sm" onClick={onClose} />
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
        <Button
          label="Recadrer"
          size="sm"
          variant="secondary"
          onClick={() => {
            viewerRef.current?.fit();
          }}
        />
        <span aria-hidden="true" className="mx-1 h-[18px] w-px bg-line-strong" />
        <div role="group" aria-label="Affichage" className="flex items-center gap-0.5 rounded-[9px] bg-raised p-0.5">
        <ToggleButton
          label="Filaire"
          size="sm"
          isPressed={settings.wireframe}
          onPressedChange={() => {
            toggle("wireframe");
          }}
        />
        <ToggleButton
          label="Grille"
          size="sm"
          isPressed={settings.grid}
          onPressedChange={() => {
            toggle("grid");
          }}
        />
        <ToggleButton
          label="Rotation"
          size="sm"
          isPressed={settings.autoRotate}
          onPressedChange={() => {
            toggle("autoRotate");
          }}
        />
        <ToggleButton
          label="Nuit"
          size="sm"
          isPressed={settings.night}
          onPressedChange={() => {
            toggle("night");
          }}
        />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <a
            href={formaSceneFileUrl(sessionId, selectedId, "glb")}
            download={`${selectedId}.glb`}
            className="flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-ink-secondary hover:bg-overlay-hover hover:text-primary"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            GLB
          </a>
          <a
            href={formaSceneFileUrl(sessionId, selectedId, "stl")}
            download={`${selectedId}.stl`}
            className="flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-ink-secondary hover:bg-overlay-hover hover:text-primary"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            STL
          </a>
        </div>
      </div>

      {clips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          <IconButton
            label={paused ? "Lire" : "Pause"}
            icon={paused ? <PlayIcon /> : <PauseIcon />}
            variant="ghost"
            size="sm"
            isDisabled={activeClip === null}
            onClick={togglePaused}
          />
          <div role="group" aria-label="Animations" className="flex flex-wrap items-center gap-0.5 rounded-[9px] bg-raised p-0.5">
            {clips.map((name) => (
              <ToggleButton
                key={name}
                label={name}
                size="sm"
                isPressed={activeClip === name}
                onPressedChange={() => {
                  chooseClip(name);
                }}
              />
            ))}
          </div>
        </div>
      )}

      <div className="relative m-3 min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-raised">
        <div ref={containerRef} className="absolute inset-0" />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/20">
            <Spinner size="md" />
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <Text size="sm" className="rounded-lg bg-error-muted px-3 py-2 text-error">
              {error}
            </Text>
          </div>
        )}
        {dims && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-md bg-black/70 px-[7px] py-[3px] font-mono text-[11px] text-white">
            {formatDimensions(dims)}
          </div>
        )}
      </div>

      <div className="flex max-h-52 shrink-0 flex-col gap-1.5 px-3 pb-3">
        <Text size="2xs" weight="medium" color="secondary" className="block px-1">
          Versions de la scène
        </Text>
        {scenesError && (
          <Text size="2xs" className="block px-2 text-error">
            {scenesError}
          </Text>
        )}
        <ul className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto rounded-xl border border-line bg-surface p-1">
          {scenes.map((scene) => (
            <li key={scene.id}>
              <button
                type="button"
                aria-current={scene.id === selectedId}
                onClick={() => {
                  setSelectedId(scene.id);
                }}
                className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-overlay-hover ${
                  scene.id === selectedId ? "bg-accent-muted font-medium text-primary" : "text-ink-secondary"
                }`}
              >
                <span className="truncate">
                  #{scene.index} · {scene.title}
                  {scene.animated ? " · animée" : ""}
                </span>
                <span className="shrink-0 text-xs font-normal text-ink-secondary tabular-nums">
                  {scene.part_count} pièces · {formatTime(scene.created_at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
