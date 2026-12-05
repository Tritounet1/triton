import { type ChatMsg } from "./chatMessages";
import { consumeChatStream } from "./chatStreamController";
import { objectField, optionalStringField, stringField } from "./chatStreamPayloads";
import { interruptedAssistantText, upsertAssistantMessage } from "./chatStreamState";
import { followTurnStream, startChatStream, type ChatRequest } from "./chatTransport";
import type { SSEEvent } from "./sse";

export const HANDOVER = "handover";
const STALE_AFTER_MS = 45_000;
const GIVE_UP_AFTER_MS = 10 * 60_000;
const MAX_RETRY_DELAY_MS = 15_000;

export class ConnectionLostError extends Error {}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

export interface PendingConfirmation {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  sessionId: string;
}

interface ConversationSession {
  id: string;
  title: string | null;
  project_id: string | null;
  pinned: boolean;
}

export interface ChatConversationStreamOptions {
  request?: ChatRequest;
  attachProjectId?: string | null;
  inFlightModel: string | null;
  initialSessionId: string | null;
  isDisplayed: (sessionId: string | null) => boolean;
  updateMessages: (updater: (messages: ChatMsg[]) => ChatMsg[]) => void;
  updateSessions: (updater: (sessions: ConversationSession[]) => ConversationSession[]) => void;
  setSessionCreated: (sessionId: string) => void;
  markSending: (sessionKey: string, isSending: boolean) => void;
  markInFlightModel: (sessionKey: string, model: string | null) => void;
  moveSendingKey: (from: string, to: string) => void;
  setFileRefreshTick: (updater: (tick: number) => number) => void;
  addPendingSubagent: (id: string) => void;
  setPendingConfirmation: (confirmation: PendingConfirmation | null) => void;
  pendingConfirmations: Map<string, PendingConfirmation>;
  abortControllers: Map<string, AbortController>;
  onStreamEvent: () => void;
  onStreamFinished: () => void;
  refreshSessions: () => void;
  notifyCompletion: (text: string) => void;
  onToolCall?: (tool: string, result: string, sessionId: string | null) => void;
  startStream?: (request: ChatRequest, signal: AbortSignal) => Promise<Response>;
  followStream?: (sessionId: string, after: number, signal: AbortSignal) => Promise<Response>;
  onTurnLost?: (sessionId: string) => void;
  retryDelay?: (attempt: number) => number;
}

type ConnectionOutcome = "finished" | "dropped" | "lost";

export async function runChatConversationStream(options: ChatConversationStreamOptions): Promise<void> {
  const startTime = performance.now();
  let currentSessionId = options.initialSessionId;
  let currentSessionKey = currentSessionId ?? "";
  let assistantText = "";
  let flushScheduled = false;
  const controller = new AbortController();
  const isDisplayed = () => options.isDisplayed(currentSessionId);
  const flush = () => {
    flushScheduled = false;
    if (!isDisplayed()) return;
    const text = assistantText;
    if (!text) return;
    options.updateMessages((messages) => upsertAssistantMessage(messages, text));
  };
  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    requestAnimationFrame(flush);
  };

  const projectId = options.request?.project_id ?? options.attachProjectId ?? null;
  const progress = { lastSeq: 0, resumable: false, ended: false };

  const handleEvent = ({ event, data }: SSEEvent) => {
        if (event === "session") {
          const id = stringField(data, "session_id");
          if (!id) return;
          const wasNew = currentSessionId === null;
          currentSessionId = id;
          if (wasNew) {
            options.moveSendingKey(currentSessionKey, id);
            const currentController = options.abortControllers.get(currentSessionKey);
            options.abortControllers.delete(currentSessionKey);
            currentSessionKey = id;
            if (currentController) options.abortControllers.set(id, currentController);
            if (options.isDisplayed(options.initialSessionId)) options.setSessionCreated(id);
          }
          return;
        }
        if (event === "title") {
          const title = stringField(data, "title");
          if (!currentSessionId) return;
          const id = currentSessionId;
          options.updateSessions((sessions) =>
            sessions.some((session) => session.id === id)
              ? sessions.map((session) => (session.id === id ? { ...session, title } : session))
              : [{ id, title, project_id: projectId, pinned: false }, ...sessions],
          );
          return;
        }
        if (event === "token") {
          assistantText += stringField(data, "text");
          scheduleFlush();
          return;
        }
        if (event === "tool_call" || event === "done" || event === "error") {
      if (options.pendingConfirmations.has(currentSessionKey)) {
        options.pendingConfirmations.delete(currentSessionKey);
        if (isDisplayed()) options.setPendingConfirmation(null);
      }
    }
    if (event === "tool_call") {
          if (isDisplayed()) {
            options.updateMessages((messages) => [
              ...messages,
              {
                kind: "tool",
                tool: stringField(data, "tool"),
                args: objectField(data, "args"),
                result: stringField(data, "result"),
                time: Date.now(),
                model: optionalStringField(data, "model"),
              },
            ]);
            options.setFileRefreshTick((tick) => tick + 1);
            options.onToolCall?.(stringField(data, "tool"), stringField(data, "result"), currentSessionId);
          }
          assistantText = "";
          if (stringField(data, "tool") === "dispatch_subagent") {
            const match = /\(id=([a-f0-9]+)\)/.exec(stringField(data, "result"));
            if (match?.[1]) options.addPendingSubagent(match[1]);
          }
          return;
        }
        if (event === "done") {
          if (!isDisplayed()) return;
          const model = stringField(data, "model");
          const content = stringField(data, "content");
          options.updateMessages((messages) => {
            const last = messages[messages.length - 1];
            return upsertAssistantMessage(
              messages,
              content || (last?.kind === "assistant" ? last.text : ""),
              model,
            );
          });
          return;
        }
        if (event === "confirmation_required") {
          const pending = {
            id: stringField(data, "confirmation_id"),
            tool: stringField(data, "tool"),
            args: objectField(data, "args"),
            sessionId: currentSessionKey,
          };
          options.pendingConfirmations.set(currentSessionKey, pending);
          if (isDisplayed()) options.setPendingConfirmation(pending);
          return;
        }
        if (event === "info" || event === "error") {
          if (!isDisplayed()) return;
          options.updateMessages((messages) => [
            ...messages,
            { kind: event, text: stringField(data, "message"), time: Date.now() },
          ]);
        }
      };

  const connect = async (first: boolean): Promise<ConnectionOutcome> => {
    const connection = new AbortController();
    const forward = () => {
      connection.abort(controller.signal.reason);
    };
    controller.signal.addEventListener("abort", forward);
    let lastEventAt = Date.now();
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      lastEventAt = Date.now();
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        connection.abort("stale");
      }, STALE_AFTER_MS);
    };
    const onOnline = () => {
      if (progress.resumable) connection.abort("stale");
    };
    const onVisible = () => {
      if (progress.resumable && document.visibilityState === "visible" && Date.now() - lastEventAt > 20_000) {
        connection.abort("stale");
      }
    };
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    arm();
    try {
      let response: Response;
      if (first && options.request) {
        response = await (options.startStream ?? startChatStream)(options.request, connection.signal);
      } else {
        if (!currentSessionId) return "lost";
        response = await (options.followStream ?? followTurnStream)(currentSessionId, progress.lastSeq, connection.signal);
        if (response.status === 404) return "lost";
      }
      await consumeChatStream(response, (sseEvent) => {
        arm();
        if (sseEvent.id !== undefined) {
          progress.resumable = true;
          progress.lastSeq = sseEvent.id;
        }
        if (sseEvent.event === "ping") return;
        if (sseEvent.event === "end") {
          progress.ended = true;
          return;
        }
        if (isDisplayed()) options.onStreamEvent();
        handleEvent(sseEvent);
      });
      return progress.ended || !progress.resumable ? "finished" : "dropped";
    } finally {
      clearTimeout(watchdog);
      controller.signal.removeEventListener("abort", forward);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    }
  };

  options.markSending(currentSessionKey, true);
  options.markInFlightModel(currentSessionKey, options.inFlightModel);
  options.abortControllers.set(currentSessionKey, controller);

  try {
    let first = true;
    let attempt = 0;
    let offlineSince: number | null = null;
    for (;;) {
      let outcome: ConnectionOutcome;
      const seqBefore = progress.lastSeq;
      try {
        outcome = await connect(first);
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (!progress.resumable) throw error;
        outcome = "dropped";
      }
      first = false;
      if (outcome === "finished") break;
      if (outcome === "lost") {
        if (currentSessionId) options.onTurnLost?.(currentSessionId);
        break;
      }
      if (progress.lastSeq > seqBefore) {
        attempt = 0;
        offlineSince = null;
      }
      offlineSince ??= Date.now();
      if (Date.now() - offlineSince > GIVE_UP_AFTER_MS) throw new ConnectionLostError();
      await wait(
        options.retryDelay?.(attempt) ?? Math.min(1000 * 2 ** attempt, MAX_RETRY_DELAY_MS),
        controller.signal,
      );
      attempt += 1;
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
    }
  } catch (error) {
    if (controller.signal.aborted) {
      if (controller.signal.reason !== HANDOVER && isDisplayed()) {
        options.updateMessages((messages) =>
          upsertAssistantMessage(messages, interruptedAssistantText(assistantText)),
        );
      }
    } else if (isDisplayed()) {
      const networkFailure = error instanceof TypeError;
      options.updateMessages((messages) => [
        ...messages,
        {
          kind: "error",
          text:
            error instanceof ConnectionLostError
              ? "connexion perdue : la réponse continue sur le serveur. Rouvre la conversation pour la voir."
              : networkFailure
                ? "impossible de contacter l'API Triton (127.0.0.1:8000)."
                : `l'API Triton a répondu avec une erreur : ${error instanceof Error ? error.message : String(error)}`,
          time: Date.now(),
        },
      ]);
    }
  } finally {
    const owner = options.abortControllers.get(currentSessionKey) === controller;
    if (owner) {
      options.abortControllers.delete(currentSessionKey);
      options.pendingConfirmations.delete(currentSessionKey);
      options.markSending(currentSessionKey, false);
      options.markInFlightModel(currentSessionKey, null);
      if (isDisplayed()) options.setPendingConfirmation(null);
      if (isDisplayed()) options.onStreamFinished();
      options.refreshSessions();
      if (performance.now() - startTime > 15000) {
        options.notifyCompletion(
          assistantText ? assistantText.slice(0, 200) : "La réponse est prête.",
        );
      }
    }
  }
}
