import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { API_BASE } from "../api";
import { type PendingAttachment } from "../chatCommands";
import {
  HANDOVER,
  runChatConversationStream,
  type ChatConversationStreamOptions,
  type PendingConfirmation,
} from "../chatConversationStream";
import { fetchRunningTurns, fetchTurn } from "../chatTransport";
import {
  parseEditFileEdits,
  truncateBeforeTurn,
  type ChatMsg,
} from "../chatMessages";
import { splitAttachments } from "../composerAttachments";
import { notifyIfBackground } from "../notifications";
import { type Session } from "./useSessions";

// past this idle gap with no SSE event, treat it as a server-side lull
// rather than active token streaming - see awaitingSseEvent.
const SSE_IDLE_MS = 500;

export interface StreamSendingHelpers {
  markSending: (key: string, isSending: boolean) => void;
  markInFlightModel: (key: string, model: string | null) => void;
  moveSendingKey: (oldKey: string, newKey: string) => void;
}

export interface SendChatMessageParams {
  outgoingText: string;
  attachments: PendingAttachment[];
  editTurnIndex?: number;
  projectId: string | null;
  requestModel: string | null;
  inFlightModel: string | null;
  helpers: StreamSendingHelpers;
}

interface UseChatStreamOptions {
  sessionId: string | null;
  onSessionCreated: (id: string) => void;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  loadSessions: () => Promise<Session[]>;
  setFileRefreshTick: Dispatch<SetStateAction<number>>;
  onToolCall?: (tool: string, result: string, sessionId: string | null) => void;
  reloadHistory?: (sessionId: string) => void;
}

export function useChatStream({
  sessionId,
  onSessionCreated,
  setSessions,
  loadSessions,
  setFileRefreshTick,
  onToolCall,
  reloadHistory,
}: UseChatStreamOptions) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  // IDs of conversations with a send in flight ("" for a brand-new one
  // the server hasn't named yet, see sendMessage) - lets switching
  // conversations mid-stream (like ChatGPT/Claude) not block it: each
  // sendMessage tracks its own send independently of what's on screen.
  // `sending` (defined below, used everywhere else in the UI) only
  // reflects the currently displayed conversation.
  const [sendingSessionIds, setSendingSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  // model tied to a request still in flight - can differ from the
  // default chat model, e.g. a one-off Gemini image.
  const [inFlightModels, setInFlightModels] = useState<Record<string, string>>(
    {},
  );
  // true once no SSE event has arrived for SSE_IDLE_MS on the displayed
  // conversation - covers the lull while a server-side tool runs right
  // after some assistant text (e.g. "Writing file X." followed by a slow
  // write_file): showTypingPlaceholder used to hide the loader as soon as
  // assistant text showed, even with nothing following - see sendMessage's
  // noteSseEvent, called on every event.
  const [awaitingSseEvent, setAwaitingSseEvent] = useState(false);
  const sending = sendingSessionIds.has(sessionId ?? "");
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmation | null>(null);
  // collapsed by default (Claude Desktop style) - args/diff hidden until
  // clicked.
  const [confirmationDetailsExpanded, setConfirmationDetailsExpanded] =
    useState(false);
  const [approvedChangePaths, setApprovedChangePaths] = useState<Set<string>>(new Set());
  // reset to false on each new confirmation (different id, including
  // returning to a conversation with one pending, see switchSession): a
  // synchronous adjustment during render (the official React "adjust
  // state when a prop changes" pattern), not in an effect -
  // react-hooks/set-state-in-effect forbids that.
  const [lastConfirmationId, setLastConfirmationId] = useState<string | null>(
    null,
  );
  if ((pendingConfirmation?.id ?? null) !== lastConfirmationId) {
    setLastConfirmationId(pendingConfirmation?.id ?? null);
    setConfirmationDetailsExpanded(false);
    setApprovedChangePaths(
      new Set(
        pendingConfirmation?.tool === "edit_file"
          ? parseEditFileEdits(pendingConfirmation.args).map((edit) => edit.path)
          : [],
      ),
    );
  }
  // one AbortController/pending confirmation per conversation (key:
  // sessionId, or "" for a brand-new one, same convention as
  // sendingSessionIds) rather than a single global value: sendMessage()
  // for a conversation no longer displayed must stay cancelable/answerable
  // once we return to it, without being overwritten by another
  // conversation's send meanwhile. Refs, not state: nothing here needs a
  // re-render while its conversation isn't the displayed one - see
  // sendMessage/cancelMessage/respondToConfirmation.
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const pendingConfirmationsRef = useRef<Map<string, PendingConfirmation>>(
    new Map(),
  );
  // SSE-idle timer (see awaitingSseEvent) - only one conversation is
  // displayed at a time, so no per-session Map needed unlike the refs
  // just above.
  const sseIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // IDs of subagents dispatched in the ACTIVE conversation (reset on
  // conversation change) - lets the model auto-resume once one finishes,
  // instead of waiting indefinitely for a new user message.
  const pendingSubagentIdsRef = useRef<Set<string>>(new Set());
  // currently displayed conversation, read by an in-flight sendMessage()
  // (possibly for ANOTHER conversation, started before navigating away)
  // to check on each SSE event whether its own session_id still matches
  // what's displayed - otherwise it keeps running in the background
  // without touching `messages` (see sendMessage). A ref rather than
  // reading `sessionId` directly: an already-running sendMessage's
  // closure captured its own frozen sessionId, this stays current even
  // after navigating away.
  const displayedSessionIdRef = useRef(sessionId);
  useEffect(() => {
    displayedSessionIdRef.current = sessionId;
  });

  function resetForSession(id: string | null) {
    setMessages([]);
    pendingSubagentIdsRef.current.clear();
    setAwaitingSseEvent(false);
    setPendingConfirmation(
      id === null ? null : (pendingConfirmationsRef.current.get(id) ?? null),
    );
  }

  async function sendChatMessage({
    outgoingText,
    attachments,
    editTurnIndex,
    projectId,
    requestModel,
    inFlightModel,
    helpers,
  }: SendChatMessageParams) {
    const isEdit = editTurnIndex !== undefined;
    const { images: sentImages, files: sentFiles } = splitAttachments(attachments);

    const startSessionId = sessionId;
    if (displayedSessionIdRef.current === startSessionId) {
      setMessages((prev) => {
        const base = isEdit ? truncateBeforeTurn(prev, editTurnIndex) : prev;
        return [
          ...base,
          {
            kind: "user",
            text: outgoingText,
            time: Date.now(),
            images: sentImages.length ? sentImages : undefined,
            files: sentFiles.length ? sentFiles : undefined,
          },
        ];
      });
    }

    await runChatConversationStream({
      ...streamOptions(helpers),
      request: {
        session_id: startSessionId,
        message: outgoingText,
        project_id: projectId,
        attachments: attachments.map((attachment) => ({
          name: attachment.name,
          data_url: attachment.dataUrl,
        })),
        edit_turn_index: editTurnIndex ?? null,
        model: requestModel,
      },
      inFlightModel,
      initialSessionId: startSessionId,
    });
  }

  function streamOptions(
    helpers: StreamSendingHelpers,
  ): Omit<ChatConversationStreamOptions, "inFlightModel" | "initialSessionId"> {
    return {
      isDisplayed: (targetSessionId) =>
        displayedSessionIdRef.current === targetSessionId,
      updateMessages: setMessages,
      updateSessions: setSessions,
      setSessionCreated: (id) => {
        onSessionCreated(id);
        displayedSessionIdRef.current = id;
      },
      markSending: helpers.markSending,
      markInFlightModel: helpers.markInFlightModel,
      moveSendingKey: helpers.moveSendingKey,
      setFileRefreshTick,
      addPendingSubagent: (id) => pendingSubagentIdsRef.current.add(id),
      setPendingConfirmation,
      pendingConfirmations: pendingConfirmationsRef.current,
      abortControllers: abortControllersRef.current,
      onStreamEvent: () => {
        if (sseIdleTimerRef.current !== null) clearTimeout(sseIdleTimerRef.current);
        setAwaitingSseEvent(false);
        sseIdleTimerRef.current = setTimeout(() => {
          setAwaitingSseEvent(true);
        }, SSE_IDLE_MS);
      },
      onStreamFinished: () => {
        if (sseIdleTimerRef.current !== null) {
          clearTimeout(sseIdleTimerRef.current);
          sseIdleTimerRef.current = null;
        }
        setAwaitingSseEvent(false);
      },
      refreshSessions: () => {
        void loadSessions();
      },
      notifyCompletion: (text) => {
        notifyIfBackground("Triton a terminé", text);
      },
      onToolCall,
      onTurnLost: (id) => {
        if (displayedSessionIdRef.current === id) reloadHistory?.(id);
      },
    };
  }

  async function attachToTurn(
    targetSessionId: string,
    helpers: StreamSendingHelpers,
    historyRequestedAt?: number,
  ) {
    const turn = await fetchTurn(targetSessionId).catch(() => null);
    if (!turn) return;
    const displayed = displayedSessionIdRef.current === targetSessionId;
    if (!turn.running) {
      if (
        displayed &&
        historyRequestedAt !== undefined &&
        turn.finished_at !== null &&
        turn.finished_at * 1000 > historyRequestedAt
      ) {
        reloadHistory?.(targetSessionId);
      }
      return;
    }
    const previous = abortControllersRef.current.get(targetSessionId);
    if (previous && !displayed) return;
    if (displayed) {
      setMessages((prev) => [
        ...prev,
        { kind: "user", text: turn.user_message, time: turn.started_at * 1000 },
      ]);
    }
    const running = runChatConversationStream({
      ...streamOptions(helpers),
      inFlightModel: null,
      initialSessionId: targetSessionId,
    });
    previous?.abort(HANDOVER);
    await running;
  }

  async function attachRunningTurns(helpers: StreamSendingHelpers) {
    const running = await fetchRunningTurns().catch(() => []);
    await Promise.all(
      running
        .filter((turn) => turn.session_id !== displayedSessionIdRef.current)
        .map((turn) => attachToTurn(turn.session_id, helpers)),
    );
  }

  // memoized (useCallback): referenced by cancelMessage below, itself in
  // the escape-key effect's dependencies.
  const respondToConfirmation = useCallback(
    async (approved: boolean, remember = false) => {
      if (!pendingConfirmation) return;
      const { id, sessionId: confirmationSessionId } = pendingConfirmation;
      setPendingConfirmation(null);
      pendingConfirmationsRef.current.delete(confirmationSessionId);

      await fetch(`${API_BASE}/chat/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: id,
          approved,
          remember,
          approved_paths:
            pendingConfirmation.tool === "edit_file" ? [...approvedChangePaths] : undefined,
        }),
      });
    },
    [approvedChangePaths, pendingConfirmation],
  );

  /** Cancels the current (displayed) conversation: closes the client-side SSE
   * stream, tells the server to stop the agentic loop before its next
   * iteration, and rejects any pending tool confirmation so the server
   * isn't left blocked on it until timeout. Memoized (useCallback) since
   * it's referenced in the escape-key effect's dependencies below. */
  const cancelMessage = useCallback(() => {
    if (!sending) return;
    if (pendingConfirmation) {
      void respondToConfirmation(false);
    }
    if (sessionId) {
      void fetch(`${API_BASE}/chat/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });
    }
    abortControllersRef.current.get(sessionId ?? "")?.abort();
  }, [sending, pendingConfirmation, sessionId, respondToConfirmation]);

  // escape key cancels the in-flight response, only while one is actually
  // in flight (sending); re-attached on every sessionId change so
  // cancelMessage() always targets the right conversation (matters for a
  // brand-new conversation: sessionId goes from null to its real id on the
  // first SSE event, while sending is already true).
  useEffect(() => {
    if (!sending) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") cancelMessage();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [sending, cancelMessage]);

  // cmd/ctrl+enter for "allow once", cmd/ctrl+shift+enter for "always
  // allow" - same shortcuts as Claude Desktop's own permission prompt
  // (escape = deny already comes from the effect above, cancelMessage
  // rejecting any pending confirmation).
  useEffect(() => {
    if (!pendingConfirmation) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
      e.preventDefault();
      void respondToConfirmation(true, e.shiftKey);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [pendingConfirmation, respondToConfirmation]);

  function toggleConfirmationDetails() {
    setConfirmationDetailsExpanded((v) => !v);
  }

  function toggleApprovedChangePath(path: string) {
    setApprovedChangePaths((paths) => {
      const next = new Set(paths);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  // shows an "empty" assistant message with a loader while no text is
  // arriving yet for this turn. Deliberately NOT excluded when the last
  // message is "tool" (unlike an earlier version that hid it as soon as
  // the first tool call happened): a turn with several tool calls in a row
  // has a real gap between one call ending and the next starting (the
  // model "thinks" again), during which no indicator showed at all - see
  // the "Triton Folder" conversation for an example with 20 back-to-back
  // tool calls and no loader between them. The same gap exists when the
  // last message is assistant text followed by a tool call (e.g. "I'll
  // write X." before a write_file that takes several seconds): the text
  // finishes displaying, no more SSE events arrive while the tool runs,
  // but lastMessage stays "assistant" - awaitingSseEvent (the silence
  // timer, see sendMessage's noteSseEvent) covers this case too, without
  // flickering the loader during an active text stream (tokens arrive much
  // faster than SSE_IDLE_MS).
  const lastMessage = messages[messages.length - 1];
  const showTypingPlaceholder =
    sending &&
    !pendingConfirmation &&
    (lastMessage?.kind !== "assistant" || awaitingSseEvent);

  return {
    messages,
    setMessages,
    sending,
    sendingSessionIds,
    setSendingSessionIds,
    inFlightModels,
    setInFlightModels,
    showTypingPlaceholder,
    pendingConfirmation,
    confirmationDetailsExpanded,
    toggleConfirmationDetails,
    approvedChangePaths,
    toggleApprovedChangePath,
    displayedSessionIdRef,
    abortControllersRef,
    pendingSubagentIdsRef,
    resetForSession,
    sendChatMessage,
    attachToTurn,
    attachRunningTurns,
    respondToConfirmation,
    cancelMessage,
  };
}
