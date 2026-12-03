import { useEffect, useState } from "react";
import { TreeList, type TreeListItemData } from "@astryxdesign/core/TreeList";
import { Text } from "@astryxdesign/core/Text";
import { IconButton } from "@astryxdesign/core/IconButton";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { BackgroundTasksSection, type BackgroundTask } from "./BackgroundTasksSection";
import { isViewableFile, type OpenFile } from "./fileViewer";
import { SnapshotSection } from "./SnapshotSection";
import {
  FileIcon,
  FolderIcon,
  HtmlFileIcon,
  ImageIcon,
  MarkdownFileIcon,
  PdfFileIcon,
  RefreshIcon,
} from "./icons";

import { API_BASE } from "./api";
import { ProjectTile } from "./ProjectTile";

interface TreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children?: TreeNode[];
}

interface ProjectFilePanelProps {
  projectId: string;
  projectName: string;
  folderPath: string;
  /** Bump this number to force a tree reload (e.g. after a tool call that
   * may have created/deleted a file). */
  refreshSignal: number;
  /** Active session, to offer restoring the safety net - null outside a
   * conversation (e.g. right after picking the project). */
  sessionId: string | null;
  /** Opens the full-screen history browser (see SnapshotHistoryView.tsx)
   * for the active session. */
  onOpenHistory: () => void;
  tasks: BackgroundTask[];
  onOpenTask: (id: string) => void;
  onStopTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  onOpenFile: (file: OpenFile) => void;
  showSnapshots?: boolean;
}

/** IDE-style "file type" icon for extensions the app knows how to open
 * itself (see isViewableFile) - a generic icon for everything else, to
 * extend over time. */
function fileTypeIcon(name: string): React.ReactNode {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return <PdfFileIcon className="h-4 w-4" />;
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return <HtmlFileIcon className="h-4 w-4" />;
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return <MarkdownFileIcon className="h-4 w-4" />;
  }
  if (/\.(avif|gif|jpe?g|png|svg|webp)$/.test(lower)) {
    return <ImageIcon className="h-4 w-4" />;
  }
  return <FileIcon className="h-4 w-4 text-secondary" />;
}

function toTreeItems(
  nodes: TreeNode[],
  projectId: string,
  onOpenFile: (file: OpenFile) => void,
): TreeListItemData[] {
  return nodes.map((node) => ({
    id: node.path,
    label: node.name,
    startContent: node.is_dir ? (
      <FolderIcon className="h-4 w-4 text-secondary" />
    ) : (
      fileTypeIcon(node.name)
    ),
    children: node.children ? toTreeItems(node.children, projectId, onOpenFile) : undefined,
    onClick: node.is_dir
      ? undefined
      : () => {
          if (isViewableFile(node.name)) {
            onOpenFile({ projectId, path: node.path, name: node.name });
            return;
          }
          // non-viewable files aren't handed off to an external app: that
          // would require a Tauri permission to open the whole user folder.
        },
  }));
}

export function ProjectFilePanel({
  projectId,
  projectName,
  folderPath,
  refreshSignal,
  sessionId,
  onOpenHistory,
  tasks,
  onOpenTask,
  onStopTask,
  onDeleteTask,
  onOpenFile,
  showSnapshots = true,
}: ProjectFilePanelProps) {
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // never calls setLoading()/setError() synchronously (only inside
  // .then()/.catch()/.finally() callbacks), so it can be used as-is in the
  // effect below (see LogsPage.tsx).
  function loadTree() {
    fetch(`${API_BASE}/projects/${projectId}/tree`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { tree: TreeNode[]; truncated: boolean }) => {
        setError(null);
        setTree(data.tree);
        setTruncated(data.truncated);
      })
      .catch(() => {
        setError("dossier introuvable ou inaccessible.");
      })
      .finally(() => {
        setLoading(false);
      });
  }

  useEffect(loadTree, [projectId, refreshSignal]);

  return (
    <aside
      aria-label="Panneau du projet"
      className="flex h-full w-80 shrink-0 flex-col border-l border-line bg-ground"
    >
      <div className="flex min-h-[52px] items-center justify-between gap-2.5 border-b border-line py-2 pl-4 pr-2.5">
        <ProjectTile name={projectName} size="md" />
        <div className="min-w-0 flex-1">
          <Text weight="semibold" className="block truncate">
            {projectName}
          </Text>
          <Text size="2xs" color="secondary" className="block truncate font-mono text-[11px]">
            {folderPath}
          </Text>
        </div>
        <IconButton
          label="Rafraîchir"
          icon={<RefreshIcon />}
          variant="ghost"
          size="sm"
          onClick={() => {
            setLoading(true);
            loadTree();
          }}
        />
      </div>

      <BackgroundTasksSection
        tasks={tasks}
        onOpen={onOpenTask}
        onStop={onStopTask}
        onDelete={onDeleteTask}
      />

      {showSnapshots && <SnapshotSection sessionId={sessionId} onOpenHistory={onOpenHistory} />}

      <div className="flex-1 overflow-y-auto px-3 py-3.5">
        <Text size="2xs" weight="medium" color="secondary" className="block px-1 pb-1.5">
          Fichiers
        </Text>
        {error && (
          <Text size="sm" className="block px-2 py-2 text-error">
            {error}
          </Text>
        )}
        {!error && !loading && tree.length === 0 && (
          <EmptyState title="Dossier vide" description="Ce projet ne contient aucun fichier." />
        )}
        {!error && tree.length > 0 && (
          <TreeList items={toTreeItems(tree, projectId, onOpenFile)} density="compact" />
        )}
        {truncated && (
          <Text size="2xs" color="secondary" className="block px-2 py-2">
            Certains fichiers ne sont pas affichés (dossier trop volumineux).
          </Text>
        )}
      </div>
    </aside>
  );
}
