import { SideNav } from "@astryxdesign/core/SideNav";
import { isWebDeployment } from "./api";
import { ConversationSidebarSection } from "./ConversationSidebarSection";
import { type useProjects } from "./hooks/useProjects";
import { type useSessions } from "./hooks/useSessions";
import { ProjectSidebarSection } from "./ProjectSidebarSection";
import { SidebarFooter } from "./SidebarFooter";
import { SidebarHeader } from "./SidebarHeader";
import { SubagentsPanel } from "./SubagentsPanel";

interface AppSidebarProps {
  usesMacTitlebarOverlay: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSearch: () => void;
  onOpenJournal: () => void;
  isJournalOpen: boolean;
  themeMode: "light" | "dark";
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  showProjects: boolean;
  showSubagents: boolean;
  sendingSessionIds: Set<string>;
  sessions: ReturnType<typeof useSessions>;
  projects: ReturnType<typeof useProjects>;
  isMobile?: boolean;
}

export function AppSidebar({
  usesMacTitlebarOverlay,
  sidebarCollapsed,
  onToggleSidebar,
  onSearch,
  onOpenJournal,
  isJournalOpen,
  themeMode,
  onToggleTheme,
  onOpenSettings,
  showProjects,
  showSubagents,
  sendingSessionIds,
  sessions,
  projects,
  isMobile = false,
}: AppSidebarProps) {
  const sidebarHeader = SidebarHeader({
    usesMacTitlebarOverlay,
    sidebarCollapsed,
    isWebDeployment,
    onToggleSidebar,
    onSearch,
    onOpenJournal,
    isJournalOpen,
    onNewConversation: sessions.startNewSession,
    isMobile,
  });

  return (
    <SideNav
      className="border-r border-line"
      header={sidebarHeader.header}
      topContent={sidebarHeader.topContent}
      footer={
        <SidebarFooter
          isWebDeployment={isWebDeployment}
          themeMode={themeMode}
          onOpenSettings={onOpenSettings}
          onToggleTheme={onToggleTheme}
        />
      }
    >
      {showProjects && <ProjectSidebarSection
        projects={projects.projects}
        sessions={sessions.sessions}
        activeProjectId={projects.activeProjectId}
        activeSessionId={sessions.sessionId}
        sendingSessionIds={sendingSessionIds}
        collapsedProjectIds={projects.collapsedProjectIds}
        editingProjectId={projects.editingProjectId}
        editingProjectValue={projects.editingProjectValue}
        editingSessionId={sessions.editingSessionId}
        editingValue={sessions.editingValue}
        onNewProject={() => {
          projects.setShowProjectForm(true);
        }}
        onToggleCollapse={projects.toggleProjectCollapsed}
        onNewProjectConversation={sessions.startProjectSession}
        onStartRenameProject={projects.startRenameProject}
        onDeleteProject={projects.setDeletingProject}
        onEditingProjectValueChange={projects.setEditingProjectValue}
        onCommitRenameProject={(id) => {
          void projects.commitRenameProject(id);
        }}
        onCancelRenameProject={projects.cancelRenameProject}
        onSwitchSession={sessions.switchSession}
        onStartRenameSession={sessions.startRename}
        onTogglePinSession={(session) => {
          void sessions.togglePin(session);
        }}
        onDeleteSession={sessions.setDeletingSession}
        onEditingValueChange={sessions.setEditingValue}
        onCommitRenameSession={(id) => {
          void sessions.commitRename(id);
        }}
        onCancelRenameSession={sessions.cancelRename}
      />}

      {showSubagents && <SubagentsPanel />}

      <ConversationSidebarSection
        sessions={sessions.topLevelSessions}
        activeSessionId={sessions.sessionId}
        sendingSessionIds={sendingSessionIds}
        editingSessionId={sessions.editingSessionId}
        editingValue={sessions.editingValue}
        onSwitchSession={sessions.switchSession}
        onStartRename={sessions.startRename}
        onTogglePin={(session) => {
          void sessions.togglePin(session);
        }}
        onDelete={sessions.setDeletingSession}
        onEditingValueChange={sessions.setEditingValue}
        onCommitRename={(id) => {
          void sessions.commitRename(id);
        }}
        onCancelRename={sessions.cancelRename}
      />
    </SideNav>
  );
}
