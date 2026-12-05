import { IconButton } from "@astryxdesign/core/IconButton";
import { ActivityIcon, CubeIcon, MenuIcon, PanelRightIcon } from "./icons";
import { ProjectTile } from "./ProjectTile";

export type AgentStatus = "idle" | "running" | "awaiting";

interface ChatHeaderProps {
  projectName: string | null;
  title: string;
  status: AgentStatus;
  model: string | null;
  yoloEnabled: boolean;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
  onOpenFormaScene?: () => void;
  isFormaSceneOpen?: boolean;
  onOpenJournal?: () => void;
  isMobile?: boolean;
  onOpenMenu?: () => void;
  showPanelToggle?: boolean;
}

const STATUS_LABEL: Record<Exclude<AgentStatus, "idle">, string> = {
  running: "Agent en cours",
  awaiting: "Attend ton accord",
};

export function ChatHeader({
  projectName,
  title,
  status,
  model,
  yoloEnabled,
  isPanelOpen,
  onTogglePanel,
  onOpenFormaScene,
  isFormaSceneOpen = false,
  onOpenJournal,
  isMobile = false,
  onOpenMenu,
  showPanelToggle = true,
}: ChatHeaderProps) {
  if (isMobile) {
    return (
      <header className="flex h-[52px] shrink-0 items-center gap-1 border-b border-line bg-surface px-1.5">
        {onOpenMenu && (
          <IconButton label="Ouvrir le menu" icon={<MenuIcon className="h-5 w-5" />} variant="ghost" size="lg" onClick={onOpenMenu} />
        )}
        <div className="flex min-w-0 flex-1 flex-col items-center px-1">
          <span className="max-w-full truncate text-[15px] font-semibold text-primary">{title}</span>
          {(projectName !== null || status !== "idle" || yoloEnabled) && (
            <span className="flex max-w-full items-center gap-1.5 truncate text-[11px] text-ink-secondary">
              {status !== "idle" && (
                <span
                  role="status"
                  aria-label={STATUS_LABEL[status]}
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${status === "awaiting" ? "bg-[#d9711e]" : "animate-pulse bg-brand"}`}
                />
              )}
              {projectName && <span className="truncate">{projectName}</span>}
              {status === "awaiting" && <span className="shrink-0 text-warn-text">attend ton accord</span>}
              {yoloEnabled && <span className="shrink-0 font-semibold text-warn-text">YOLO</span>}
            </span>
          )}
        </div>
        {onOpenFormaScene && (
          <IconButton
            label="Voir la scène 3D"
            icon={<CubeIcon />}
            variant={isFormaSceneOpen ? "secondary" : "ghost"}
            size="lg"
            onClick={onOpenFormaScene}
          />
        )}
        {onOpenJournal && (
          <IconButton label="Journal de cette conversation" icon={<ActivityIcon />} variant="ghost" size="lg" onClick={onOpenJournal} />
        )}
        {showPanelToggle && (
          <IconButton
            label={isPanelOpen ? "Masquer le panneau" : "Afficher le panneau"}
            icon={<PanelRightIcon />}
            variant={isPanelOpen ? "secondary" : "ghost"}
            size="lg"
            onClick={onTogglePanel}
          />
        )}
      </header>
    );
  }
  return (
    <header className="flex min-h-[52px] shrink-0 flex-wrap items-center gap-2.5 border-b border-line bg-surface px-5 py-2">
      <nav aria-label="Fil d’Ariane" className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        {projectName && (
          <>
            <span className="flex shrink-0 items-center gap-2 text-ink-secondary">
              <ProjectTile name={projectName} />
              {projectName}
            </span>
            <span aria-hidden="true" className="shrink-0 text-disabled">
              /
            </span>
          </>
        )}
        <span className="truncate font-semibold text-primary">{title}</span>
        {status !== "idle" && (
          <span
            role="status"
            className={`ml-1.5 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium ${
              status === "awaiting" ? "bg-warn-bg text-warn-text ring-1 ring-warn-border ring-inset" : "bg-brand-muted text-brand-text"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status === "awaiting" ? "bg-[#d9711e]" : "animate-pulse bg-brand"
              }`}
            />
            {STATUS_LABEL[status]}
          </span>
        )}
        {yoloEnabled && (
          <span className="inline-flex h-6 shrink-0 items-center rounded-full border border-warn-border px-2.5 text-[11px] font-semibold tracking-[0.04em] text-warn-text">
            YOLO
          </span>
        )}
      </nav>
      <div className="flex items-center gap-2">
        {model && (
          <span className="hidden max-w-56 truncate rounded-[7px] border border-line px-2 py-[3px] font-mono text-xs text-ink-secondary sm:inline">
            {model}
          </span>
        )}
        {onOpenFormaScene && (
          <IconButton
            label="Voir la scène 3D"
            icon={<CubeIcon />}
            variant={isFormaSceneOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={onOpenFormaScene}
          />
        )}
        {onOpenJournal && (
          <IconButton
            label="Journal de cette conversation"
            icon={<ActivityIcon />}
            variant="ghost"
            size="sm"
            onClick={onOpenJournal}
          />
        )}
        <IconButton
          label={isPanelOpen ? "Masquer le panneau" : "Afficher le panneau"}
          icon={<PanelRightIcon />}
          variant={isPanelOpen ? "secondary" : "ghost"}
          size="sm"
          onClick={onTogglePanel}
        />
      </div>
    </header>
  );
}
