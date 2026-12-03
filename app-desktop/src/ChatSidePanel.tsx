import { Spinner } from "@astryxdesign/core/Spinner";
import { lazy, Suspense } from "react";
import { BackgroundTasksPanel } from "./BackgroundTasksPanel";
import { type BackgroundTask } from "./BackgroundTasksSection";
import { type OpenFile } from "./fileViewer";
import { FileViewerPanel } from "./FileViewerPanel";
import { type Project } from "./hooks/useProjects";
import { ProjectFilePanel } from "./ProjectFilePanel";

const FormaViewerPanel = lazy(() => import("./FormaViewerPanel"));

export interface OpenFormaScene {
  sessionId: string;
  sceneId: string;
}

interface ChatSidePanelProps {
  showProjects: boolean;
  showSnapshots: boolean;
  activeProject: Project | null;
  openFile: OpenFile | null;
  onOpenFile: (file: OpenFile | null) => void;
  fileRefreshTick: number;
  sessionId: string | null;
  onOpenHistory: () => void;
  tasks: BackgroundTask[];
  onOpenTask: (id: string) => void;
  onStopTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  formaScene?: OpenFormaScene | null;
  onCloseFormaScene?: () => void;
}

export function ChatSidePanel({
  showProjects,
  showSnapshots,
  activeProject,
  openFile,
  onOpenFile,
  fileRefreshTick,
  sessionId,
  onOpenHistory,
  tasks,
  onOpenTask,
  onStopTask,
  onDeleteTask,
  formaScene = null,
  onCloseFormaScene,
}: ChatSidePanelProps) {
  if (formaScene) {
    return (
      <Suspense
        fallback={
          <div className="flex h-full w-[46rem] shrink-0 items-center justify-center border-l border-line bg-ground">
            <Spinner size="md" />
          </div>
        }
      >
        <FormaViewerPanel
          key={formaScene.sessionId}
          sessionId={formaScene.sessionId}
          sceneId={formaScene.sceneId}
          onClose={() => {
            onCloseFormaScene?.();
          }}
        />
      </Suspense>
    );
  }
  if (showProjects && activeProject && openFile) {
    return (
      <FileViewerPanel
        key={`${openFile.projectId}:${openFile.path}`}
        file={openFile}
        onClose={() => {
          onOpenFile(null);
        }}
      />
    );
  }
  if (showProjects && activeProject) {
    return (
      <ProjectFilePanel
        projectId={activeProject.id}
        projectName={activeProject.name}
        folderPath={activeProject.folder_path}
        refreshSignal={fileRefreshTick}
        sessionId={sessionId}
        onOpenHistory={onOpenHistory}
        tasks={tasks}
        onOpenTask={onOpenTask}
        onStopTask={onStopTask}
        onDeleteTask={onDeleteTask}
        onOpenFile={onOpenFile}
        showSnapshots={showSnapshots}
      />
    );
  }
  return (
    <BackgroundTasksPanel
      tasks={tasks}
      onOpen={onOpenTask}
      onStop={onStopTask}
      onDelete={onDeleteTask}
    />
  );
}
