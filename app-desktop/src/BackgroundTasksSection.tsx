import { Badge } from "@astryxdesign/core/Badge";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { StopIcon, TerminalIcon, XIcon } from "./icons";

export interface BackgroundTask {
  id: string;
  session_id: string;
  name: string;
  command: string;
  directory: string;
  status: "running" | "exited" | "error" | "stopped";
  exit_code: number | null;
  created_at: string;
}

function statusVariant(status: BackgroundTask["status"]): "success" | "error" | "neutral" | "warning" {
  if (status === "running") return "success";
  if (status === "error") return "error";
  if (status === "stopped") return "neutral";
  return "warning";
}

function statusLabel(status: BackgroundTask["status"]): string {
  if (status === "running") return "en cours";
  if (status === "error") return "erreur";
  if (status === "stopped") return "arrêtée";
  return "terminée";
}

interface BackgroundTasksSectionProps {
  tasks: BackgroundTask[];
  onOpen: (id: string) => void;
  onStop: (id: string) => void;
  onDelete: (id: string) => void;
}

/** Taches lancees par le modele (start_background_task, ex. un serveur de
 * dev) : affichees dans le panneau lateral droit de la conversation, un
 * clic ouvre la vue terminal plein ecran (voir TaskView.tsx). */
export function BackgroundTasksSection({
  tasks,
  onOpen,
  onStop,
  onDelete,
}: BackgroundTasksSectionProps) {
  if (tasks.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5 px-3 pt-3.5">
      <Text size="2xs" weight="medium" color="secondary" className="block px-1">
        Tâches en arrière-plan
      </Text>
      {tasks.map((t) => (
        <div
          key={t.id}
          className="flex cursor-pointer items-center gap-2.5 rounded-[10px] border border-line bg-surface px-2.5 py-2 hover:border-line-strong hover:bg-overlay-hover"
          onClick={() => { onOpen(t.id); }}
        >
          <TerminalIcon className="h-4 w-4 shrink-0 text-ink-secondary" />
          <Text size="sm" className="min-w-0 flex-1 truncate font-mono text-xs">
            {t.name}
          </Text>
          <Badge variant={statusVariant(t.status)} label={statusLabel(t.status)} />
          {t.status === "running" ? (
            <IconButton
              label="Arrêter"
              icon={<StopIcon />}
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onStop(t.id);
              }}
            />
          ) : (
            <IconButton
              label="Supprimer"
              icon={<XIcon className="h-3 w-3" />}
              variant="destructive"
              size="sm"
              className="h-5 w-5 min-w-0 rounded-full p-0"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(t.id);
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}
