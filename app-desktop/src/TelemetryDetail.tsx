import { useEffect, useState, type ReactNode } from "react";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Spinner } from "@astryxdesign/core/Spinner";
import { ChevronRightIcon, XIcon } from "./icons";
import {
  fetchEvent,
  formatBytes,
  formatCost,
  formatPreciseDateTime,
  formatMs,
  formatTokens,
  kindInfo,
  num,
  str,
  elapsedMs,
  eventTitle,
  type TelemetryEvent,
  type TelemetryEventDetail,
} from "./telemetryApi";
import { CodeBlock, FactGrid, KindMark, PanelSection, StatusPill, type Fact } from "./TelemetryParts";

interface TelemetryDetailProps {
  eventId: number;
  now: number;
  onClose: () => void;
  onSelectEvent: (id: number) => void;
  onFilter: (filter: { sessionId?: string; turnId?: string; requestId?: string }) => void;
  onOpenTrace: (sessionId: string) => void;
  onOpenSession: (sessionId: string) => void;
}

function pretty(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function costFact(data: Record<string, unknown>): Fact {
  const real = num(data.provider_cost_usd);
  const estimate = num(data.cost_usd);
  return {
    label: "Coût",
    value: real !== null ? `${formatCost(real)} (facturé)` : estimate !== null ? `${formatCost(estimate)} (estimé)` : null,
  };
}

function kindFacts(event: TelemetryEvent): Fact[] {
  const d = event.data;
  switch (event.kind) {
    case "model_call":
    case "subagent_model_call":
      return [
        { label: "Modèle", value: str(d.model) ?? event.name, mono: true },
        { label: "Fournisseur", value: str(d.provider) },
        { label: "Fin", value: str(d.finish_reason) ?? event.status, mono: true },
        { label: "Raisonnement", value: str(d.reasoning_effort) ? `effort ${String(d.reasoning_effort)}` : null },
        { label: "Itération", value: num(d.iteration) },
        {
          label: "Tokens",
          value:
            num(d.total_tokens) !== null
              ? `${formatTokens(num(d.prompt_tokens))} entrée · ${formatTokens(num(d.completion_tokens))} sortie${num(d.reasoning_tokens) ? ` (dont ${formatTokens(num(d.reasoning_tokens))} de raisonnement)` : ""}`
              : null,
        },
        costFact(d),
        { label: "Contexte", value: num(d.message_count) !== null ? `${String(num(d.message_count))} messages · ${formatTokens(num(d.context_chars))} caractères` : null },
        { label: "Réponse", value: num(d.content_chars) !== null ? `${formatTokens(num(d.content_chars))} caractères${num(d.reasoning_chars) ? ` · ${formatTokens(num(d.reasoning_chars))} de raisonnement` : ""}` : null },
        { label: "Outils demandés", value: Array.isArray(d.tool_names) && d.tool_names.length ? (d.tool_names as string[]).join(", ") : null, mono: true },
        { label: "Tentatives", value: num(d.attempts) && (num(d.attempts) ?? 0) > 1 ? num(d.attempts) : null },
        { label: "Génération", value: str(d.generation_id), mono: true, copy: str(d.generation_id) ?? undefined },
      ];
    case "tool_call":
    case "subagent_tool_call":
      return [
        { label: "Outil", value: event.name, mono: true },
        { label: "Résultat", value: num(d.result_chars) !== null ? `${formatTokens(num(d.result_chars))} caractères` : null },
        { label: "Exécution", value: num(d.duration_seconds) !== null ? formatMs((num(d.duration_seconds) ?? 0) * 1000) : null },
        { label: "Accord", value: str(d.approval) === "approved" ? `accordé après ${formatMs((num(d.approval_wait_seconds) ?? 0) * 1000)}` : str(d.approval) === "denied" ? "refusé" : null },
        { label: "Écriture", value: d.wrote === true ? "oui" : null },
        { label: "Itération", value: num(d.iteration) },
        { label: "Modèle", value: str(d.model), mono: true },
        { label: "Appel", value: str(d.tool_call_id), mono: true, copy: str(d.tool_call_id) ?? undefined },
      ];
    case "http_request":
      return [
        { label: "Méthode", value: str(d.method), mono: true },
        { label: "Chemin", value: str(d.path), mono: true },
        { label: "Route", value: str(d.route), mono: true },
        { label: "Paramètres", value: str(d.query), mono: true },
        { label: "Statut", value: num(d.status_code) },
        { label: "1er octet", value: num(d.ttfb_ms) !== null ? formatMs(num(d.ttfb_ms)) : null },
        { label: "Envoyé", value: num(d.request_bytes) ? formatBytes(num(d.request_bytes) ?? 0) : null },
        { label: "Reçu", value: num(d.response_bytes) !== null ? formatBytes(num(d.response_bytes) ?? 0) : null },
        { label: "Type", value: str(d.content_type), mono: true },
        { label: "Flux SSE", value: d.streaming === true ? "oui" : null },
        { label: "Client", value: str(d.client), mono: true },
        { label: "Navigateur", value: str(d.user_agent) },
      ];
    case "turn":
      return [
        { label: "Modèle", value: Array.isArray(d.models) && d.models.length ? (d.models as string[]).join(", ") : str(d.model), mono: true },
        { label: "Appels modèle", value: num(d.model_calls) },
        { label: "Appels d'outils", value: num(d.tool_calls) !== null ? `${String(num(d.tool_calls))}${num(d.tool_errors) ? ` dont ${String(num(d.tool_errors))} en erreur` : ""}` : null },
        { label: "Tokens", value: num(d.total_tokens) !== null ? `${formatTokens(num(d.prompt_tokens))} entrée · ${formatTokens(num(d.completion_tokens))} sortie${num(d.reasoning_tokens) ? ` (dont ${formatTokens(num(d.reasoning_tokens))} de raisonnement)` : ""}` : null },
        { label: "Coût", value: num(d.cost_usd) !== null ? formatCost(num(d.cost_usd)) : null },
        { label: "Contexte initial", value: num(d.message_count) !== null ? `${String(num(d.message_count))} messages · ${formatTokens(num(d.context_chars))} caractères` : null },
        { label: "Tour n°", value: num(d.turn_index) },
        { label: "Réponse", value: num(d.reply_chars) ? `${formatTokens(num(d.reply_chars))} caractères` : null },
      ];
    case "compression":
      return [
        { label: "Messages", value: `${String(num(d.messages_before))} → ${String(num(d.messages_after))}` },
        { label: "Taille", value: `${formatTokens(num(d.chars_before))} → ${formatTokens(num(d.chars_after))} caractères` },
      ];
    case "log":
      return [
        { label: "Logger", value: str(d.logger), mono: true },
        { label: "Source", value: str(d.file) ? `${String(d.file)}:${String(num(d.line))}` : null, mono: true },
        { label: "Fonction", value: str(d.function), mono: true },
      ];
    case "client_error":
      return [
        { label: "Source", value: event.name },
        { label: "Page", value: str(d.url), mono: true },
      ];
    default:
      return Object.entries(d)
        .filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        .filter(([key]) => !["traceback", "message"].includes(key))
        .slice(0, 16)
        .map(([key, value]) => ({ label: key.replace(/_/g, " "), value: String(value), mono: typeof value !== "string" }));
  }
}

function errorText(event: TelemetryEvent): string | null {
  const d = event.data;
  const parts = [str(d.traceback), str(d.stack), str(d.error_body)].filter((part): part is string => part !== null);
  if (parts.length) return parts.join("\n\n");
  return null;
}

function Collapsible({ title, defaultOpen = false, children }: { title: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-line">
      <button
        type="button"
        onClick={() => {
          setOpen(!open);
        }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium hover:bg-overlay-hover"
      >
        <ChevronRightIcon className={`h-3.5 w-3.5 shrink-0 text-ink-tertiary transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </button>
      {open && <div className="border-t border-line p-2">{children}</div>}
    </div>
  );
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const p = record(part);
        if (!p) return "";
        if (typeof p.text === "string") return p.text;
        return `[${String(p.type)}]`;
      })
      .join("\n");
  }
  if (content === null || content === undefined) return "";
  return pretty(content);
}

function MessagesView({ messages }: { messages: unknown[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {messages.map((raw, index) => {
        const message = record(raw) ?? {};
        const role = typeof message.role === "string" ? message.role : "?";
        const text = messageText(message.content);
        const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
        const summary = text.replace(/\s+/g, " ").slice(0, 110) || (calls.length ? `${String(calls.length)} appel(s) d'outil` : "(vide)");
        const isLast = index === messages.length - 1;
        return (
          <Collapsible
            key={index}
            defaultOpen={isLast}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <span className="w-[62px] shrink-0 rounded bg-raised px-1.5 py-px text-center font-mono text-[11px] text-ink-secondary">{role}</span>
                <span className="truncate font-normal text-ink-secondary">{summary}</span>
                <span className="ml-auto shrink-0 font-mono text-[11px] font-normal text-ink-tertiary">{formatTokens(text.length)}</span>
              </span>
            }
          >
            {text && <CodeBlock text={text} maxHeight={420} />}
            {calls.length > 0 && <div className="mt-2"><CodeBlock text={pretty(calls)} /></div>}
          </Collapsible>
        );
      })}
    </div>
  );
}

function PayloadView({ event }: { event: TelemetryEventDetail }) {
  const payload = event.payload;
  const request = record(payload?.request);
  const response = record(payload?.response);
  const sections: ReactNode[] = [];
  if (event.kind === "model_call") {
    const content = str(response?.content);
    const reasoning = str(response?.reasoning);
    const calls = Array.isArray(response?.tool_calls) ? (response.tool_calls as unknown[]) : [];
    if (content) sections.push(<PanelSection key="content" title="Réponse"><CodeBlock text={content} maxHeight={380} /></PanelSection>);
    if (calls.length) {
      sections.push(
        <PanelSection key="calls" title={`Appels d'outils demandés (${String(calls.length)})`}>
          {calls.map((raw, index) => {
            const call = record(raw) ?? {};
            return (
              <Collapsible key={index} defaultOpen={calls.length === 1} title={<span className="font-mono text-[12px]">{String(call.name)}</span>}>
                <CodeBlock text={pretty(call.arguments)} />
              </Collapsible>
            );
          })}
        </PanelSection>,
      );
    }
    if (reasoning) {
      sections.push(
        <PanelSection key="reasoning" title={`Raisonnement (${formatTokens(reasoning.length)} caractères)`}>
          <Collapsible title="Afficher le raisonnement du modèle"><CodeBlock text={reasoning} maxHeight={520} /></Collapsible>
        </PanelSection>,
      );
    }
    const messages = Array.isArray(request?.messages) ? (request.messages as unknown[]) : null;
    sections.push(
      <PanelSection key="request" title={messages ? `Requête envoyée (${String(messages.length)} messages)` : "Requête envoyée"}>
        {messages ? (
          <MessagesView messages={messages} />
        ) : (
          <p className="rounded-lg border border-dashed border-line-strong px-3 py-2.5 text-[12px] text-ink-secondary">
            Les messages envoyés au modèle ne sont pas enregistrés. Active « Capture complète » dans les réglages du journal pour les garder.
          </p>
        )}
      </PanelSection>,
    );
  } else if (event.kind === "tool_call") {
    if (request) sections.push(<PanelSection key="args" title="Arguments"><CodeBlock text={pretty(request.args ?? request.arguments)} /></PanelSection>);
    const result = str(response?.result);
    if (result !== null) sections.push(<PanelSection key="result" title={`Résultat (${formatTokens(result.length)} caractères)`}><CodeBlock text={result} maxHeight={420} tone={event.status === "error" ? "error" : "neutral"} /></PanelSection>);
  } else if (event.kind === "turn") {
    const user = str(request?.user_message);
    const reply = str(response?.reply);
    if (user) sections.push(<PanelSection key="user" title="Message de l'utilisateur"><CodeBlock text={user} /></PanelSection>);
    if (reply) sections.push(<PanelSection key="reply" title="Réponse finale"><CodeBlock text={reply} maxHeight={380} /></PanelSection>);
  } else if (event.kind === "compression") {
    const summary = str(response?.summary);
    if (summary) sections.push(<PanelSection key="summary" title="Résumé généré"><CodeBlock text={summary} maxHeight={420} /></PanelSection>);
  } else if (payload) {
    sections.push(<PanelSection key="payload" title="Contenu"><CodeBlock text={pretty(payload)} /></PanelSection>);
  }
  return <>{sections}</>;
}

function IdRow({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className="w-[86px] shrink-0 text-ink-tertiary">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-ink-secondary" title={value}>{value}</span>
      {children}
    </div>
  );
}

function LinkButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="shrink-0 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-brand-text hover:bg-brand-muted">
      {label}
    </button>
  );
}

export function TelemetryDetail({ eventId, now, onClose, onSelectEvent, onFilter, onOpenTrace, onOpenSession }: TelemetryDetailProps) {
  const [event, setEvent] = useState<TelemetryEventDetail | null>(null);
  const [failure, setFailure] = useState<{ id: number; message: string } | null>(null);
  const error = failure?.id === eventId ? failure.message : null;
  const running = event?.id === eventId && event.ended_at === null;

  useEffect(() => {
    let cancelled = false;
    fetchEvent(eventId)
      .then((data) => {
        if (!cancelled) setEvent(data);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setFailure({ id: eventId, message: reason instanceof Error ? reason.message : String(reason) });
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => {
      void fetchEvent(eventId).then(setEvent).catch(() => undefined);
    }, 2000);
    return () => {
      window.clearInterval(interval);
    };
  }, [eventId, running]);

  const current = event?.id === eventId ? event : null;
  const info = current ? kindInfo(current.kind) : null;
  const errorDetails = current ? errorText(current) : null;
  const timing: Fact[] = current
    ? [
        { label: "Début", value: formatPreciseDateTime(current.started_at) },
        { label: "Fin", value: current.ended_at ? formatPreciseDateTime(current.ended_at) : "en cours" },
        { label: "Durée", value: <span className="font-semibold">{formatMs(elapsedMs(current, now))}{current.ended_at === null ? " (en cours)" : ""}</span> },
        { label: "1er token", value: num(current.data.first_token_seconds) !== null ? formatMs((num(current.data.first_token_seconds) ?? 0) * 1000) : null },
        { label: "Attente d'accord", value: num(current.data.approval_wait_seconds) ? formatMs((num(current.data.approval_wait_seconds) ?? 0) * 1000) : null },
      ]
    : [];

  return (
    <aside aria-label="Détail de l'événement" className="flex h-full w-[min(500px,44vw)] shrink-0 flex-col border-l border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        {current && <KindMark kind={current.kind} />}
        <span className="flex-1 truncate text-[13px] font-medium text-ink-secondary">{info?.label ?? "Événement"}</span>
        <span className="font-mono text-[11px] text-ink-tertiary">#{eventId}</span>
        <IconButton label="Fermer le détail" icon={<XIcon />} variant="ghost" size="sm" onClick={onClose} />
      </div>
      {!current && !error && <div className="flex flex-1 items-center justify-center"><Spinner size="sm" /></div>}
      {error && <p className="p-4 text-[13px] text-error">Impossible de charger l'événement : {error}</p>}
      {current && (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-8 pt-4">
          <div className="flex flex-col gap-2">
            <h2 className="break-words text-[15px] font-semibold leading-snug">{eventTitle(current)}</h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusPill event={current} />
              {current.session_title && (
                <span className="truncate text-[12px] text-ink-tertiary">dans « {current.session_title} »</span>
              )}
            </div>
            {current.message && current.kind !== "turn" && current.level !== "info" && (
              <p className={`rounded-lg px-3 py-2 text-[13px] ${current.level === "error" ? "bg-error/8 text-error" : "bg-warn-bg text-warn-text"}`}>{current.message}</p>
            )}
            {current.message && current.level === "info" && !["turn", "http_request"].includes(current.kind) && (
              <p className="text-[13px] text-ink-secondary">{current.message}</p>
            )}
          </div>

          <PanelSection title="Temps">
            <FactGrid facts={timing} />
          </PanelSection>

          {kindFacts(current).some((fact) => fact.value !== null && fact.value !== undefined && fact.value !== "") && (
            <PanelSection title="Détails">
              <FactGrid facts={kindFacts(current)} />
            </PanelSection>
          )}

          {errorDetails && (
            <PanelSection title={str(current.data.traceback) ? "Trace de l'erreur" : str(current.data.stack) ? "Pile d'appels" : "Corps de la réponse"}>
              <CodeBlock text={errorDetails} tone="error" maxHeight={360} />
            </PanelSection>
          )}

          <PayloadView event={current} />

          {(current.session_id ?? current.turn_id ?? current.request_id) && (
            <PanelSection title="Identifiants">
              <div className="flex flex-col gap-1">
                {current.session_id && (
                  <IdRow label="Conversation" value={current.session_id}>
                    <LinkButton label="Trace" onClick={() => { onOpenTrace(current.session_id ?? ""); }} />
                    <LinkButton label="Filtrer" onClick={() => { onFilter({ sessionId: current.session_id ?? undefined }); }} />
                    <LinkButton label="Ouvrir" onClick={() => { onOpenSession(current.session_id ?? ""); }} />
                  </IdRow>
                )}
                {current.turn_id && (
                  <IdRow label="Tour" value={current.turn_id}>
                    <LinkButton label="Filtrer" onClick={() => { onFilter({ turnId: current.turn_id ?? undefined }); }} />
                  </IdRow>
                )}
                {current.request_id && (
                  <IdRow label="Requête" value={current.request_id}>
                    <LinkButton label="Filtrer" onClick={() => { onFilter({ requestId: current.request_id ?? undefined }); }} />
                  </IdRow>
                )}
              </div>
            </PanelSection>
          )}

          {current.related.length > 0 && (
            <PanelSection title={`Même ${current.turn_id ? "tour" : "requête"} (${String(current.related.length)})`}>
              <div className="flex flex-col">
                {[...current.related].reverse().map((related) => (
                  <button
                    key={related.id}
                    type="button"
                    onClick={() => {
                      onSelectEvent(related.id);
                    }}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] hover:bg-overlay-hover"
                  >
                    <KindMark kind={related.kind} />
                    <span className={`min-w-0 flex-1 truncate ${related.level === "error" ? "text-error" : related.level === "warning" ? "text-warn-text" : ""}`}>
                      {related.name ?? kindInfo(related.kind).label}
                    </span>
                    <span className="shrink-0 text-ink-tertiary">{related.status}</span>
                    <span className="w-[68px] shrink-0 text-right font-mono text-ink-secondary">{formatMs(related.duration_ms)}</span>
                  </button>
                ))}
              </div>
            </PanelSection>
          )}

          <PanelSection title="Données brutes">
            <Collapsible title="JSON de l'événement">
              <CodeBlock text={pretty({ ...current, related: undefined })} maxHeight={480} />
            </Collapsible>
          </PanelSection>
        </div>
      )}
    </aside>
  );
}
