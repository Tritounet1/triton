import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { AppShell } from "@astryxdesign/core/AppShell";
import { ChatLayout, ChatLayoutScrollButton } from "@astryxdesign/core/Chat";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import { API_BASE, isWebDeployment } from "./api";
import { AppSidebar } from "./AppSidebar";
import { createChatCommands, type PendingAttachment } from "./chatCommands";
import { ChatComposerBar } from "./ChatComposerBar";
import { ChatHeader } from "./ChatHeader";
import {
  formatSessionLabel,
  historyToMessages,
  type ChatMsg,
  type RawSessionMessage,
} from "./chatMessages";
import { ChatSidePanel, type OpenFormaScene } from "./ChatSidePanel";
import { navigate, onRouteChange, useRoute } from "./router";
import { ChatThread } from "./ChatThread";
import {
  attachmentsFromUserMessage,
  buildOutgoingText,
} from "./composerAttachments";
import { DesktopTitlebar } from "./DesktopTitlebar";
import { type OpenFile } from "./fileViewer";
import { useBackgroundTasks } from "./hooks/useBackgroundTasks";
import { useChatStream } from "./hooks/useChatStream";
import { useComposerAttachments } from "./hooks/useComposerAttachments";
import { useIsMobile } from "./hooks/useIsMobile";
import { useLayoutPreferences } from "./hooks/useLayoutPreferences";
import { useModelSettings } from "./hooks/useModelSettings";
import { useProjects } from "./hooks/useProjects";
import { useScrollToBottom } from "./hooks/useScrollToBottom";
import { SESSION_STORAGE_KEY, useSessions } from "./hooks/useSessions";
import { useDeploymentCapabilities } from "./useDeploymentCapabilities";
import { isFormaShowSceneTool, latestFormaScene, parseShowSceneResult } from "./formaApi";
import { useFormaStatus } from "./useFormaStatus";
import { HomeHero } from "./HomeHero";
import { FileIcon } from "./icons";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { MobileSheet } from "./MobileSheet";
import { ModelComparisonModal } from "./ModelComparisonModal";
import { NewProjectModal } from "./NewProjectModal";
import { notifyIfBackground } from "./notifications";
import { SearchPage } from "./SearchPage";
import { TelemetryPage } from "./TelemetryPage";
import { SettingsModal } from "./SettingsModal";
import { routeSlashCommand } from "./slashCommandRouter";
import {
  describeSnapshotDiff,
  type SnapshotDiff,
  type SnapshotPoint,
} from "./snapshotDiff";
import { SnapshotHistoryView } from "./SnapshotHistoryView";
import { TaskView } from "./TaskView";
import { ToolConfirmationPrompt } from "./ToolConfirmationPrompt";

async function saveConversationModel(sessionId: string, model: string | null): Promise<void> {
  await fetch(`${API_BASE}/sessions/${sessionId}/model`, {
    method: model ? "PUT" : "DELETE",
    headers: model ? { "Content-Type": "application/json" } : undefined,
    body: model ? JSON.stringify({ model }) : undefined,
  }).catch((error: unknown) => {
    console.error("Impossible d’enregistrer le modèle de la conversation", error);
  });
}

function App() {
  const capabilities = useDeploymentCapabilities();
  // on macOS/Tauri the window uses an overlay titlebar. Keeps the native
  // bar in the dev browser and other platforms, while leaving room for
  // the traffic-light buttons on desktop.
  const usesMacTitlebarOverlay =
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    navigator.userAgent.includes("Mac");
  const [input, setInput] = useState("");
  const [pendingChatModel, setPendingChatModelState] = useState<string | null>(null);
  const pendingChatModelRef = useRef<string | null>(null);
  const [comparisonPrompt, setComparisonPrompt] = useState<string | null>(null);
  const [oneShotImageModel, setOneShotImageModel] = useState<string | null>(null);
  const [imageMode, setImageMode] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  // confirmation for /undo (see handleUndoCommand) - same AlertDialog as
  // the deletions above, a destructive action so no shortcut without
  // confirmation even from the composer. /undo always targets the most
  // recent restore point (undo the last message) - "undo the whole
  // session" is a file panel action (SnapshotSection.tsx), not this
  // text command.
  const [undoTarget, setUndoTarget] = useState<SnapshotPoint | null>(null);
  const [undoing, setUndoing] = useState(false);
  // same diff as SnapshotSection.tsx for the same confirmation - loaded
  // on open, not on mount (see snapshotDiff.ts).
  const [undoDiff, setUndoDiff] = useState<SnapshotDiff | null>(null);
  const [fileRefreshTick, setFileRefreshTick] = useState(0);
  // file open in the viewer (PDF/HTML/Markdown) - replaces
  // ProjectFilePanel in the same slot while open (see FileViewerPanel.tsx).
  const [openFile, setOpenFile] = useState<OpenFile | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  // turnIndex (1-based, see groupMessages) of the user message being
  // edited, null if none - only one at a time, edited in place in its
  // own bubble (see the "user" group render below).
  const [editingTurnIndex, setEditingTurnIndex] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const route = useRoute();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [formaScene, setFormaScene] = useState<OpenFormaScene | null>(null);
  const formaEnabled = useFormaStatus();
  const layout = useLayoutPreferences();
  const isMobile = useIsMobile();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const isPanelOpen = isMobile ? mobilePanelOpen : layout.isSidePanelOpen;

  function openPanel() {
    if (isMobile) setMobilePanelOpen(true);
    else layout.openSidePanel();
  }

  function togglePanel() {
    if (isMobile) setMobilePanelOpen((open) => !open);
    else layout.toggleSidePanel();
  }

  useEffect(
    () =>
      onRouteChange(() => {
        setMobileNavOpen(false);
        setMobilePanelOpen(false);
      }),
    [],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = layout.themeMode;
    const color = layout.themeMode === "dark" ? "#17181b" : "#ffffff";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  }, [layout.themeMode]);

  const sessionsApi = useSessions({
    onConversationReset: resetConversation,
  });
  const { sessionId, loadSessions, startNewSession } = sessionsApi;
  const projectsApi = useProjects({ loadSessions });
  const { activeProjectId, setActiveProjectId, activeProject, loadProjects } =
    projectsApi;
  const models = useModelSettings(sessionId);
  const {
    apiModel,
    imageModel,
    modelsCatalog,
    sessionModelOverride,
    setSessionModelOverride,
    setYoloEnabled,
    refreshApiModel,
    refreshImageModel,
    loadModelCatalogs,
  } = models;
  const attachToTurnRef = useRef<(id: string, historyRequestedAt: number) => void>(() => undefined);
  const reloadHistoryRef = useRef<(id: string) => void>(() => undefined);
  const attachRunningTurnsRef = useRef<() => void>(() => undefined);
  const chat = useChatStream({
    sessionId,
    reloadHistory: (id) => {
      reloadHistoryRef.current(id);
    },
    onSessionCreated: (id) => {
      sessionsApi.markSessionCreated(id);
      const pending = pendingChatModelRef.current;
      if (!pending) return;
      setPendingChatModel(null);
      setSessionModelOverride(pending);
    },
    setSessions: sessionsApi.setSessions,
    loadSessions,
    setFileRefreshTick,
    onToolCall: (tool, result, toolSessionId) => {
      if (!formaEnabled || !toolSessionId || !isFormaShowSceneTool(tool)) return;
      const scene = parseShowSceneResult(result);
      if (!scene) return;
      setFormaScene({ sessionId: toolSessionId, sceneId: scene.sceneId });
      openPanel();
    },
  });
  const {
    messages,
    setMessages,
    sending,
    pendingConfirmation,
    displayedSessionIdRef,
    abortControllersRef,
    pendingSubagentIdsRef,
  } = chat;
  const latestScene = useMemo(() => latestFormaScene(messages), [messages]);
  const tasks = useBackgroundTasks(capabilities.background_tasks, sessionId);
  const scroll = useScrollToBottom(sessionId, messages.length);

  // THIS conversation's model, once the /model override is factored in -
  // this is what should drive display (badge, avatar, attachment
  // capabilities), not just the global apiModel default.
  const effectiveModel = sessionModelOverride ?? apiModel;
  const displayedInFlightModel =
    chat.inFlightModels[sessionId ?? ""] ?? effectiveModel;
  const currentModelInfo = modelsCatalog.find((m) => m.id === effectiveModel);
  const supportsImages = currentModelInfo?.supports_images ?? false;
  const supportsFiles = currentModelInfo?.supports_files ?? false;
  const attachments = useComposerAttachments({
    imageMode,
    supportsImages,
    supportsFiles,
    setMessages,
  });
  const { pendingAttachments, pendingTextAttachments } = attachments;

  // kept up to date after each render (effect with no dependency array),
  // read from a standalone timer (setInterval) rather than a closure
  // frozen at render/effect start - avoids restarting that timer on every
  // keystroke/state change (see cancelMessage/useCallback above for the
  // same issue). Direct mutation during render is forbidden by
  // react-hooks/refs, hence the effect.
  const sendingRef = useRef(sending);
  const inputRef = useRef(input);
  const sendMessageRef = useRef((_text: string): void => undefined);
  useEffect(() => {
    sendingRef.current = sending;
    inputRef.current = input;
  });

  function setPendingChatModel(model: string | null) {
    pendingChatModelRef.current = model;
    setPendingChatModelState(model);
  }

  function changeConversationChatModel(model: string | null) {
    if (!sessionId) {
      setPendingChatModel(model);
      return;
    }
    setSessionModelOverride(model);
    void saveConversationModel(sessionId, model);
  }

  function resetConversation(id: string | null, projectId: string | null) {
    setPendingChatModel(null);
    setActiveProjectId(projectId);
    tasks.setBackgroundTasks([]);
    setOpenFile(null);
    setFormaScene(null);
    setSessionModelOverride(null);
    setYoloEnabled(false);
    chat.resetForSession(id);
    if (id !== null) loadHistory(id);
  }

  const loadHistory = useCallback(
    (id: string) => {
      const requestedAt = Date.now();
      fetch(`${API_BASE}/sessions/${id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((raw: RawSessionMessage[] | null) => {
          if (raw) setMessages(historyToMessages(raw));
          attachToTurnRef.current(id, requestedAt);
        })
        .catch((error: unknown) => {
          // session not found server-side: keep local history as-is
          console.error("Impossible de charger la conversation", error);
        });
    },
    [setMessages],
  );

  useEffect(() => {
    refreshApiModel();
    refreshImageModel();
    loadModelCatalogs();

    // only on startup, for an already-known session (localStorage) - must
    // not re-trigger when sendMessage() sets sessionId itself, or it races
    // the ongoing stream.
    const stored = localStorage.getItem(SESSION_STORAGE_KEY);
    if (stored) loadHistory(stored);

    // switchSession() normally derives activeProjectId from the in-memory
    // session list, but the restored session at startup doesn't go through
    // switchSession - without this the project folder panel stays hidden
    // until the user switches conversations and back (user-reported bug).
    void loadSessions().then((list) => {
      if (stored)
        setActiveProjectId(
          list.find((s) => s.id === stored)?.project_id ?? null,
        );
    });
    if (!isWebDeployment || capabilities.projects) {
      loadProjects();
    }
  }, [
    capabilities.projects,
    loadHistory,
    loadModelCatalogs,
    loadProjects,
    loadSessions,
    refreshApiModel,
    refreshImageModel,
    setActiveProjectId,
  ]);

  // auto-nudges the model once a subagent dispatched from the active
  // conversation finishes: otherwise the turn ends as soon as the model
  // replies in text (no tool call) and nothing brings it back to check the
  // result until the user sends a new message. Reads sending/input via refs
  // (kept current on each render above) rather than restarting this timer
  // on every keystroke/state change.
  useEffect(() => {
    const interval = setInterval(() => {
      if (pendingSubagentIdsRef.current.size === 0) return;
      if (sendingRef.current || inputRef.current.trim()) return;

      fetch(`${API_BASE}/subagents`)
        .then((r) => (r.ok ? r.json() : []))
        .then((data: { id: string; task: string; status: string }[]) => {
          const finished = data.find(
            (t) =>
              pendingSubagentIdsRef.current.has(t.id) && t.status !== "running",
          );
          if (!finished) return;
          pendingSubagentIdsRef.current.delete(finished.id);
          notifyIfBackground("Sous-agent terminé", finished.task);
          sendMessageRef.current(
            `(vérification automatique) Le sous-agent ${finished.id} a terminé, ` +
              "regarde son résultat avec check_subagent et continue la tâche.",
          );
        })
        .catch(() => {
          // offline: retried on the next interval
        });
    }, 4000);
    return () => {
      clearInterval(interval);
    };
  }, [pendingSubagentIdsRef]);

  function openTask(id: string) {
    navigate({ page: "task", taskId: id });
  }

  function openChat() {
    navigate({ page: "chat", sessionId });
  }

  function openSearch() {
    navigate({ page: "search" });
  }

  function openJournal(focusSessionId: string | null = null) {
    navigate({
      page: "journal",
      tab: focusSessionId ? "conversations" : "overview",
      sessionId: focusSessionId,
      eventId: null,
    });
  }

  async function copyToClipboard(text: string, index: number) {
    await navigator.clipboard.writeText(text);
    setCopiedIndex(index);
    setTimeout(() => {
      setCopiedIndex((current) => (current === index ? null : current));
    }, 1500);
  }

  function startEditingMessage(turnIndex: number, text: string) {
    setEditingTurnIndex(turnIndex);
    setEditingText(text);
  }

  function cancelEditingMessage() {
    setEditingTurnIndex(null);
    setEditingText("");
  }

  async function submitEditedMessage() {
    if (editingTurnIndex === null) return;
    const turnIndex = editingTurnIndex;
    const text = editingText;
    setEditingTurnIndex(null);
    setEditingText("");
    await sendMessage(text, turnIndex);
  }

  /** Resends the exact same turn (same text, same attachments) - turnIndex/msg
   * come from the "user" group preceding the response being regenerated
   * (see precedingTurnIndex in groupMessages). */
  async function regenerateResponse(
    turnIndex: number,
    msg: Extract<ChatMsg, { kind: "user" }>,
  ) {
    await sendMessage(msg.text, turnIndex, attachmentsFromUserMessage(msg));
  }

  const commands = createChatCommands({
    sessionId,
    activeProjectId,
    activeProject,
    modelsCatalog,
    undoTarget,
    sending,
    pendingAttachments,
    pendingTextAttachments,
    oneShotImageModel,
    imageModel,
    getDisplayedSessionId: () => displayedSessionIdRef.current,
    setDisplayedSessionId: (id: string) => {
      displayedSessionIdRef.current = id;
    },
    getAbortControllers: () => abortControllersRef.current,
    setInput,
    setMessages,
    setSessions: sessionsApi.setSessions,
    setSessionId: sessionsApi.setSessionId,
    setSessionModelOverride,
    setUndoDiff,
    setUndoTarget,
    setUndoing,
    setFileRefreshTick,
    setYoloEnabled,
    setSendingSessionIds: chat.setSendingSessionIds,
    setInFlightModels: chat.setInFlightModels,
    setOneShotImageModel,
    setPendingAttachments: attachments.setPendingAttachments,
    setImageMode,
    setPreviewImage,
    loadSessions,
  });
  const {
    markSending,
    markInFlightModel,
    moveSendingKey,
    confirmUndo,
    requestImageChange,
    generateImage,
  } = commands;

  async function sendMessage(
    rawText: string,
    editTurnIndex?: number,
    attachmentsOverride?: PendingAttachment[],
  ) {
    const text = rawText.trim();
    const isEdit = editTurnIndex !== undefined;
    if (
      (!text &&
        !isEdit &&
        pendingAttachments.length === 0 &&
        pendingTextAttachments.length === 0) ||
      sending
    ) {
      // the composer stays typable while a response is in flight (see
      // ChatComposer's isDisabled below) so an Enter press here is a real
      // possibility, not just a stray event - but ChatComposerInput's own
      // Enter-to-submit clears its value unconditionally the moment it
      // calls onSubmit (this function), before it can know sending was
      // actually true. Put the text back instead of silently losing it.
      if (!isEdit && sending) setInput(rawText);
      return;
    }

    if (!isEdit && capabilities.orchestrator) {
      const command = routeSlashCommand(text, {
        openComparison: setComparisonPrompt,
        dispatchMultiAgent: commands.dispatchMultiAgent,
        handleCostCommand: commands.handleCostCommand,
        handleModelCommand: commands.handleModelCommand,
        handleUndoCommand: commands.handleUndoCommand,
        handleRememberCommand: commands.handleRememberCommand,
        handleCompactCommand: commands.handleCompactCommand,
        handleYoloCommand: commands.handleYoloCommand,
      });
      if (command) {
        await command;
        return;
      }
    }

    const requestModel = isEdit || sessionId ? null : pendingChatModel;
    const inFlightModel = requestModel ?? effectiveModel;
    const attachmentsToSend = isEdit
      ? (attachmentsOverride ?? [])
      : pendingAttachments;
    const textAttachments = isEdit ? [] : pendingTextAttachments;

    // text files don't exist as an attachment for the server (see
    // PendingTextAttachment): their content is pasted straight into the
    // message text before it's even displayed - so it's identical when
    // re-read from history, no special reconstruction needed.
    const outgoingText = buildOutgoingText(text, textAttachments);

    if (!isEdit) {
      setInput("");
      attachments.clearAttachments();
    }

    await chat.sendChatMessage({
      outgoingText,
      attachments: attachmentsToSend,
      editTurnIndex,
      projectId: activeProjectId,
      requestModel,
      inFlightModel,
      helpers: { markSending, markInFlightModel, moveSendingKey },
    });
  }

  useEffect(() => {
    const helpers = { markSending, markInFlightModel, moveSendingKey };
    attachToTurnRef.current = (id, historyRequestedAt) => {
      void chat.attachToTurn(id, helpers, historyRequestedAt);
    };
    reloadHistoryRef.current = loadHistory;
    attachRunningTurnsRef.current = () => {
      void chat.attachRunningTurns(helpers);
    };
  });

  useEffect(() => {
    attachRunningTurnsRef.current();
  }, []);

  useEffect(() => {
    sendMessageRef.current = (text: string) => {
      void sendMessage(text);
    };
  });

  // global shortcuts, active everywhere in the app (not just during an
  // in-flight response, unlike escape above): cmd/ctrl+K for search,
  // cmd/ctrl+N for a new conversation.
  useEffect(() => {
    function handleGlobalShortcuts(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        navigate({ page: "search" });
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        startNewSession();
      }
    }
    document.addEventListener("keydown", handleGlobalShortcuts);
    return () => {
      document.removeEventListener("keydown", handleGlobalShortcuts);
    };
  }, [startNewSession]);

  const closeMobileNav = () => {
    setMobileNavOpen(false);
  };
  const sidebarSessions = isMobile
    ? {
        ...sessionsApi,
        switchSession: (id: string) => {
          closeMobileNav();
          sessionsApi.switchSession(id);
        },
        startNewSession: () => {
          closeMobileNav();
          sessionsApi.startNewSession();
        },
        startProjectSession: (projectId: string) => {
          closeMobileNav();
          sessionsApi.startProjectSession(projectId);
        },
      }
    : sessionsApi;

  const sideNavElement = (
    <AppSidebar
      isMobile={isMobile}
      usesMacTitlebarOverlay={usesMacTitlebarOverlay}
      sidebarCollapsed={layout.sidebarCollapsed}
      onToggleSidebar={layout.toggleSidebar}
      onSearch={openSearch}
      onOpenJournal={() => {
        openJournal();
      }}
      isJournalOpen={route.page === "journal"}
      themeMode={layout.themeMode}
      onToggleTheme={layout.toggleTheme}
      onOpenSettings={() => {
        closeMobileNav();
        setSettingsOpen(true);
      }}
      showProjects={capabilities.projects}
      showSubagents={capabilities.subagents}
      sendingSessionIds={chat.sendingSessionIds}
      sessions={sidebarSessions}
      projects={projectsApi}
    />
  );

  return (
    <Theme theme={neutralTheme} mode={layout.themeMode}>
      <div className="flex h-full min-h-0 flex-col bg-surface">
        {usesMacTitlebarOverlay && (
          <DesktopTitlebar
            sidebarCollapsed={layout.sidebarCollapsed}
            onToggleSidebar={layout.toggleSidebar}
          />
        )}
        <div className="min-h-0 flex-1">
          {!isMobile && layout.sidebarCollapsed && (
            <div
              className={`fixed bottom-0 left-0 z-40 w-2 ${
                usesMacTitlebarOverlay ? "top-[44px]" : "top-0"
              }`}
              onMouseEnter={() => {
                layout.setSidebarPeeking(true);
              }}
            />
          )}
          {!isMobile && layout.sidebarCollapsed && layout.sidebarPeeking && (
            <div
              className={`fixed bottom-0 left-0 z-50 shadow-2xl ${
                usesMacTitlebarOverlay ? "top-[44px]" : "top-0"
              }`}
              onMouseLeave={() => {
                layout.setSidebarPeeking(false);
              }}
            >
              {sideNavElement}
            </div>
          )}
          <AppShell
            variant="elevated"
            height="fill"
            style={{ height: "100%" }}
            sideNav={isMobile || !layout.sidebarCollapsed ? sideNavElement : undefined}
            mobileNav={{ hasToggle: false, isOpen: mobileNavOpen, onOpenChange: setMobileNavOpen }}
          >
            {route.page === "task" && (
              <TaskView key={route.taskId} taskId={route.taskId} onBack={openChat} />
            )}
            {route.page === "search" && (
              <SearchPage
                onBack={openChat}
                onSelectSession={sessionsApi.switchSession}
                onSelectTask={openTask}
                onSelectProject={(projectId) => {
                  openChat();
                  setActiveProjectId(projectId);
                  setOpenFile(null);
                }}
              />
            )}
            {route.page === "journal" && (
              <TelemetryPage
                route={route}
                onBack={openChat}
                onOpenSession={sessionsApi.switchSession}
              />
            )}
            {route.page === "history" && (
              <SnapshotHistoryView
                key={route.sessionId}
                sessionId={route.sessionId}
                onBack={openChat}
                onRestored={() => {
                  setFileRefreshTick((t) => t + 1);
                  openChat();
                }}
              />
            )}
            {route.page === "chat" && (
              <div
                className="relative flex h-full min-h-0"
                {...attachments.dropZoneHandlers}
              >
                {attachments.isDragging && (
                  <div className="pointer-events-none absolute inset-2 z-50 flex flex-col items-center justify-center gap-2 rounded-[14px] border-2 border-dashed border-brand bg-surface/90">
                    <FileIcon className="h-8 w-8 text-brand-text" />
                    <Text weight="medium" className="text-brand-text">
                      Déposer pour joindre
                    </Text>
                  </div>
                )}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ChatHeader
                  projectName={activeProject?.name ?? null}
                  title={sessionsApi.currentTitle}
                  status={pendingConfirmation ? "awaiting" : sending ? "running" : "idle"}
                  model={effectiveModel}
                  yoloEnabled={models.yoloEnabled}
                  isPanelOpen={isPanelOpen}
                  onTogglePanel={togglePanel}
                  isMobile={isMobile}
                  showPanelToggle={
                    !isMobile ||
                    (capabilities.projects && activeProject !== null) ||
                    tasks.backgroundTasks.length > 0 ||
                    (formaEnabled && formaScene?.sessionId === sessionId)
                  }
                  onOpenMenu={() => {
                    setMobileNavOpen(true);
                  }}
                  onOpenJournal={
                    sessionId
                      ? () => {
                          openJournal(sessionId);
                        }
                      : undefined
                  }
                  onOpenFormaScene={
                    formaEnabled && sessionId && latestScene
                      ? () => {
                          setFormaScene({ sessionId, sceneId: latestScene.sceneId });
                          openPanel();
                        }
                      : undefined
                  }
                  isFormaSceneOpen={
                    isPanelOpen && formaEnabled && formaScene?.sessionId === sessionId
                  }
                />
                <ChatLayout
                  ref={scroll.chatScrollRef}
                  density="spacious"
                  style={{ marginBottom: isMobile ? "max(calc(env(safe-area-inset-bottom, 0px) - 10px), 0px)" : 52 }}
                  className="min-h-0 min-w-0 flex-1"
                  emptyState={
                    <HomeHero
                      projectName={activeProject?.name ?? null}
                      onPick={setInput}
                    />
                  }
                  scrollButton={
                    <ChatLayoutScrollButton
                      isVisible={scroll.showScrollButton}
                      label={scroll.hasNewMessage ? "Nouveaux messages" : undefined}
                      onClick={scroll.scrollToBottom}
                    />
                  }
                  composer={
                    <ChatComposerBar
                      input={input}
                      onInputChange={setInput}
                      onSubmit={(value) => {
                        if (imageMode) {
                          void generateImage(value);
                        } else {
                          void sendMessage(value);
                        }
                      }}
                      onStop={chat.cancelMessage}
                      sending={sending}
                      isDisabled={!!pendingConfirmation}
                      imageMode={imageMode}
                      onToggleImageMode={() => {
                        setImageMode((active) => !active);
                      }}
                      pendingAttachments={pendingAttachments}
                      pendingTextAttachments={pendingTextAttachments}
                      onRemoveAttachment={attachments.removeAttachment}
                      onRemoveTextAttachment={attachments.removeTextAttachment}
                      onFilesSelected={attachments.handleFilesSelected}
                      supportsImages={supportsImages}
                      supportsFiles={supportsFiles}
                      defaultChatModel={apiModel}
                      modelsCatalog={modelsCatalog}
                      conversationChatModel={sessionId ? sessionModelOverride : pendingChatModel}
                      onConversationChatModelChange={changeConversationChatModel}
                      imageModel={imageModel}
                      imageModelsCatalog={models.imageModelsCatalog}
                      oneShotImageModel={oneShotImageModel}
                      onOneShotImageModelChange={setOneShotImageModel}
                    />
                  }
                >
                  {(messages.length > 0 || chat.showTypingPlaceholder || pendingConfirmation) && (
                    <ChatThread
                      messages={messages}
                      sending={sending}
                      showTypingPlaceholder={chat.showTypingPlaceholder}
                      inFlightModel={displayedInFlightModel}
                      editingTurnIndex={editingTurnIndex}
                      editingText={editingText}
                      onEditingTextChange={setEditingText}
                      onStartEdit={startEditingMessage}
                      onCancelEdit={cancelEditingMessage}
                      onSubmitEdit={() => {
                        void submitEditedMessage();
                      }}
                      copiedIndex={copiedIndex}
                      onCopy={(text, index) => {
                        void copyToClipboard(text, index);
                      }}
                      onRegenerate={(turnIndex, msg) => {
                        void regenerateResponse(turnIndex, msg);
                      }}
                      onPreviewImage={setPreviewImage}
                      onOpenFormaScene={
                        formaEnabled && sessionId
                          ? (sceneId) => {
                              setFormaScene({ sessionId, sceneId });
                              openPanel();
                            }
                          : undefined
                      }
                      formaSessionId={formaEnabled && sessionId ? sessionId : undefined}
                      confirmation={
                        pendingConfirmation && (
                          <ToolConfirmationPrompt
                            pendingConfirmation={pendingConfirmation}
                            projectId={activeProject?.id ?? null}
                            expanded={chat.confirmationDetailsExpanded}
                            onToggleExpanded={chat.toggleConfirmationDetails}
                            approvedChangePaths={chat.approvedChangePaths}
                            onToggleApprovedPath={chat.toggleApprovedChangePath}
                            onRespond={(approved, remember) => {
                              void chat.respondToConfirmation(approved, remember);
                            }}
                          />
                        )
                      }
                    />
                  )}
                </ChatLayout>
                </div>
                {!isPanelOpen ? null : (
                  <MobileSheet
                    isMobile={isMobile}
                    onClose={() => {
                      setMobilePanelOpen(false);
                    }}
                  >
                    <ChatSidePanel
                      showProjects={capabilities.projects}
                      showSnapshots={capabilities.snapshots}
                      activeProject={activeProject}
                      openFile={openFile}
                      onOpenFile={setOpenFile}
                      fileRefreshTick={fileRefreshTick}
                      sessionId={sessionId}
                      onOpenHistory={() => {
                        if (sessionId) navigate({ page: "history", sessionId });
                      }}
                      tasks={tasks.backgroundTasks}
                      onOpenTask={openTask}
                      onStopTask={tasks.stopTask}
                      onDeleteTask={tasks.deleteTask}
                      formaScene={formaEnabled && formaScene?.sessionId === sessionId ? formaScene : null}
                      onCloseFormaScene={() => {
                        setFormaScene(null);
                      }}
                    />
                  </MobileSheet>
                )}
              </div>
            )}
          </AppShell>
        </div>
      </div>

      <ImagePreviewDialog
        image={previewImage}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPreviewImage(null);
        }}
        onRequestChange={requestImageChange}
      />

      <ModelComparisonModal
        prompt={comparisonPrompt}
        models={modelsCatalog}
        onClose={() => {
          setComparisonPrompt(null);
        }}
        onChoose={(model) => {
          changeConversationChatModel(model);
          setInput(comparisonPrompt ?? "");
          setComparisonPrompt(null);
        }}
      />

      <AlertDialog
        isOpen={sessionsApi.deletingSession !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) sessionsApi.setDeletingSession(null);
        }}
        title="Supprimer la conversation ?"
        description={`« ${sessionsApi.deletingSession?.title ?? (sessionsApi.deletingSession ? formatSessionLabel(sessionsApi.deletingSession.id) : "")} » sera définitivement supprimée. Cette action est irréversible.`}
        actionLabel="Supprimer"
        isActionLoading={sessionsApi.isDeleting}
        onAction={sessionsApi.confirmDeleteSession}
      />

      {capabilities.projects && <AlertDialog
        isOpen={projectsApi.deletingProject !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) projectsApi.setDeletingProject(null);
        }}
        title="Supprimer le projet ?"
        description={`« ${projectsApi.deletingProject?.name ?? ""} » sera supprimé. Ses conversations ne seront pas effacées, mais ne seront plus rattachées au dossier.`}
        actionLabel="Supprimer"
        onAction={projectsApi.confirmDeleteProject}
      />}

      {capabilities.snapshots && <AlertDialog
        isOpen={undoTarget !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setUndoTarget(null);
        }}
        title="Annuler le dernier message ?"
        description={`Annule les fichiers créés, modifiés ou supprimés depuis le dernier message écrit dans le dossier du projet. Cette action est irréversible.${describeSnapshotDiff(undoDiff)}`}
        actionLabel="Restaurer"
        isActionLoading={undoing}
        onAction={() => {
          void confirmUndo();
        }}
      />}

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
        }}
        isWebDeployment={isWebDeployment}
        remoteWorkspacesEnabled={capabilities.remote_workspaces}
        formaEnabled={formaEnabled}
        onModelChanged={refreshApiModel}
        onImageModelChanged={refreshImageModel}
      />

      {capabilities.projects && <NewProjectModal
        isOpen={projectsApi.showProjectForm}
        onClose={() => {
          projectsApi.setShowProjectForm(false);
        }}
        onCreated={projectsApi.setProjects}
        isWebDeployment={isWebDeployment}
      />}
    </Theme>
  );
}

export default App;
