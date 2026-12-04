import { useMemo, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Spinner } from "@astryxdesign/core/Spinner";
import { ArrowLeftIcon, ChevronRightIcon, DownloadIcon, FolderIcon } from "./icons";
import {
  elapsedMs,
  eventSubtitle,
  formatCost,
  formatMs,
  formatRelative,
  formatTokens,
  formatWhen,
  kindInfo,
  num,
  type SessionActivity,
  type SessionTrace,
  type TelemetryEvent,
} from "./telemetryApi";
import { KindMark, LevelMark, StatusPill } from "./TelemetryParts";

interface SessionListProps {
  sessions: SessionActivity[] | null;
  now: number;
  onOpen: (session: SessionActivity) => void;
}

export function TelemetrySessionList({ sessions, now, onOpen }: SessionListProps) {
  if (sessions === null) return <div className="flex justify-center py-16"><Spinner size="sm" /></div>;
  if (sessions.length === 0) {
    return (
      <div className="py-16">
        <EmptyState title="Aucune conversation tracée" description="Les conversations apparaissent ici dès qu'un message est envoyé." />
      </div>
    );
  }
  return (
    <div className="grid gap-2.5 lg:grid-cols-2 2xl:grid-cols-3">
      {sessions.map((session) => (
        <button
          key={session.session_id}
          type="button"
          onClick={() => { onOpen(session); }}
          className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-line bg-surface px-4 py-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay-hover"
        >
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium">{session.title ?? "Conversation sans titre"}</span>
              <span className="mt-0.5 flex items-center gap-2 text-[12px] text-ink-tertiary">
                {session.project_name && <span className="flex min-w-0 items-center gap-1 truncate"><FolderIcon className="h-3 w-3 shrink-0" />{session.project_name}</span>}
                <span className="shrink-0">{formatRelative(session.last_at, now)}</span>
              </span>
            </span>
            {session.running > 0 && (
              <span className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-brand-muted px-2 text-[11px] font-medium text-brand-text">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />en cours
              </span>
            )}
            {session.errors > 0 && (
              <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-error/12 px-2 text-[11px] font-medium text-error">
                {session.errors} erreur{session.errors > 1 ? "s" : ""}
              </span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-2 text-[12px]">
            {[
              ["Tours", String(session.turns)],
              ["Appels", String(session.model_calls)],
              ["Outils", String(session.tool_calls)],
              ["Coût", formatCost(session.cost_usd)],
            ].map(([label, value]) => (
              <span key={label} className="flex flex-col">
                <span className="text-ink-tertiary">{label}</span>
                <span className="font-mono text-primary">{value}</span>
              </span>
            ))}
          </div>
          {session.models.length > 0 && (
            <span className="truncate font-mono text-[11px] text-ink-tertiary">{session.models.join(" · ")}</span>
          )}
        </button>
      ))}
    </div>
  );
}

interface TurnGroup {
  turn: TelemetryEvent;
  children: TelemetryEvent[];
}

function groupTrace(trace: SessionTrace): { turns: TurnGroup[]; others: TelemetryEvent[] } {
  const turns = new Map<string, TurnGroup>();
  for (const event of trace.events) {
    if (event.kind === "turn" && event.turn_id) turns.set(event.turn_id, { turn: event, children: [] });
  }
  const requestToTurn = new Map<string, string>();
  for (const group of turns.values()) {
    if (group.turn.request_id && group.turn.turn_id) requestToTurn.set(group.turn.request_id, group.turn.turn_id);
  }
  const others: TelemetryEvent[] = [];
  for (const event of trace.events) {
    if (event.kind === "turn") continue;
    const turnId = event.turn_id ?? (event.kind === "http_request" && event.request_id ? requestToTurn.get(event.request_id) : undefined);
    const group = turnId ? turns.get(turnId) : undefined;
    if (group) group.children.push(event);
    else others.push(event);
  }
  return {
    turns: [...turns.values()].sort((a, b) => b.turn.started_at - a.turn.started_at),
    others: others.sort((a, b) => b.started_at - a.started_at),
  };
}

const POINT_KINDS = new Set(["info", "loop_error", "confirmation", "exception", "log", "chat_rejected", "client_error"]);

function endOf(event: TelemetryEvent, now: number): number {
  return event.started_at + elapsedMs(event, now) / 1000;
}

function barColor(event: TelemetryEvent): string {
  if (event.level === "error") return "var(--triton-error)";
  return kindInfo(event.kind).color ?? "var(--triton-ink-tertiary)";
}

function WaterfallRow({ event, start, span, now, selected, onSelect }: { event: TelemetryEvent; start: number; span: number; now: number; selected: boolean; onSelect: () => void }) {
  const left = ((event.started_at - start) / span) * 100;
  const isPoint = POINT_KINDS.has(event.kind);
  const duration = elapsedMs(event, now);
  const width = Math.max(0.4, (duration / 1000 / span) * 100);
  const running = event.ended_at === null;
  const ttft = num(event.data.first_token_seconds);
  const approval = num(event.data.approval_wait_seconds);
  const leadSeconds = event.kind === "model_call" ? ttft : event.kind === "tool_call" ? approval : null;
  const leadPct = leadSeconds && duration > 0 ? Math.min(100, (leadSeconds * 1000 * 100) / duration) : 0;
  const color = barColor(event);
  const subtitle = isPoint ? event.message : eventSubtitle(event);
  const label = isPoint ? kindInfo(event.kind).short : event.kind === "http_request" ? event.name ?? "requête" : event.name ?? kindInfo(event.kind).short;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group grid w-full grid-cols-[minmax(150px,240px)_minmax(0,1fr)_76px] items-center gap-3 rounded-md px-2 py-[5px] text-left ${selected ? "bg-selected" : "hover:bg-overlay-hover"}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <KindMark kind={event.kind} />
        <span className="flex min-w-0 flex-col">
          <span className={`truncate font-mono text-[12px] ${event.level === "error" ? "text-error" : event.level === "warning" ? "text-warn-text" : ""}`}>{label}</span>
          {subtitle && <span className="truncate text-[11px] text-ink-tertiary">{subtitle}</span>}
        </span>
      </span>
      <span className="relative h-5">
        {isPoint ? (
          <span className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center" style={{ left: `${String(Math.min(99.5, Math.max(0.5, left)))}%` }}>
            <span
              className="block h-2.5 w-2.5 rotate-45 rounded-[2px] ring-2 ring-surface"
              style={{ background: event.level === "error" ? "var(--triton-error)" : event.level === "warning" ? "var(--triton-warn-text)" : "var(--triton-ink-tertiary)" }}
            />
          </span>
        ) : (
          <span
            className={`absolute top-1/2 flex h-3 -translate-y-1/2 overflow-hidden rounded-[4px] ${running ? "telemetry-running" : ""} ${event.level === "warning" ? "ring-1 ring-warn-text ring-offset-1 ring-offset-surface" : ""}`}
            style={{ left: `${String(Math.max(0, Math.min(100, left)))}%`, width: `${String(Math.min(100 - Math.max(0, left), width))}%`, minWidth: 3 }}
          >
            {leadPct > 0 && <span className="h-full" style={{ width: `${String(leadPct)}%`, background: color, opacity: 0.35 }} />}
            <span className="h-full flex-1" style={{ background: color }} />
          </span>
        )}
      </span>
      <span className={`text-right font-mono text-[12px] ${running ? "text-brand-text" : "text-ink-secondary"}`}>{isPoint ? formatMs((event.started_at - start) * 1000) : formatMs(duration)}</span>
    </button>
  );
}

function TurnCard({ group, index, now, open, onToggle, selectedId, onSelect }: { group: TurnGroup; index: number; now: number; open: boolean; onToggle: () => void; selectedId: number | null; onSelect: (id: number) => void }) {
  const { turn, children } = group;
  const start = Math.min(turn.started_at, ...children.map((c) => c.started_at));
  const end = Math.max(endOf(turn, now), ...children.map((c) => endOf(c, now)));
  const span = Math.max(0.001, end - start);
  const rows = [...children].sort((a, b) => (a.kind === "http_request" ? -1 : b.kind === "http_request" ? 1 : a.started_at - b.started_at || a.id - b.id));
  const d = turn.data;
  const problems = children.filter((c) => c.level !== "info").length;

  return (
    <div className={`rounded-xl border bg-surface ${turn.level === "error" ? "border-error/40" : turn.ended_at === null ? "border-brand/40" : "border-line"}`}>
      <div className="flex items-center gap-1 pr-2">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-3 text-left hover:bg-overlay-hover">
          <ChevronRightIcon className={`h-3.5 w-3.5 shrink-0 text-ink-tertiary transition-transform ${open ? "rotate-90" : ""}`} />
          <span className="w-[52px] shrink-0 font-mono text-[12px] text-ink-tertiary">tour {index}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-medium">{turn.message ?? "(message vide)"}</span>
            <span className="mt-0.5 block truncate text-[12px] text-ink-tertiary">
              {formatWhen(turn.started_at)} · {num(d.model_calls) ?? children.filter((c) => c.kind === "model_call").length} appel(s) modèle · {num(d.tool_calls) ?? children.filter((c) => c.kind === "tool_call").length} outil(s)
              {num(d.total_tokens) ? ` · ${formatTokens(num(d.total_tokens))} tokens` : ""}
              {num(d.cost_usd) ? ` · ${formatCost(num(d.cost_usd))}` : ""}
              {problems ? ` · ${String(problems)} problème${problems > 1 ? "s" : ""}` : ""}
            </span>
          </span>
          <StatusPill event={turn} />
          <span className={`w-[76px] shrink-0 text-right font-mono text-[13px] font-medium ${turn.ended_at === null ? "text-brand-text" : ""}`}>{formatMs(elapsedMs(turn, now))}</span>
        </button>
        <button
          type="button"
          onClick={() => { onSelect(turn.id); }}
          className={`shrink-0 rounded-md px-2 py-1 text-[12px] font-medium ${selectedId === turn.id ? "bg-selected" : "text-brand-text hover:bg-brand-muted"}`}
        >
          Détail
        </button>
      </div>
      {open && (
        <div className="border-t border-line px-2 pb-2 pt-1.5">
          <div className="grid grid-cols-[minmax(150px,240px)_minmax(0,1fr)_76px] gap-3 px-2 pb-1">
            <span />
            <span className="relative h-4 text-[10px] text-ink-tertiary">
              {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                <span key={f} className="absolute top-0 font-mono" style={{ left: `${String(f * 100)}%`, transform: f === 0 ? "none" : f === 1 ? "translateX(-100%)" : "translateX(-50%)" }}>
                  {f === 0 ? "0" : formatMs(span * f * 1000)}
                </span>
              ))}
            </span>
            <span />
          </div>
          <div className="relative">
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid grid-cols-[minmax(150px,240px)_minmax(0,1fr)_76px] gap-3 px-2">
              <span />
              <span className="relative">
                {[0.25, 0.5, 0.75].map((f) => <span key={f} className="absolute inset-y-0 w-px bg-line" style={{ left: `${String(f * 100)}%` }} />)}
              </span>
            </div>
            {rows.length === 0 && <p className="px-2 py-2 text-[12px] text-ink-tertiary">Aucun appel enregistré pour ce tour.</p>}
            {rows.map((event) => (
              <WaterfallRow key={event.id} event={event} start={start} span={span} now={now} selected={selectedId === event.id} onSelect={() => { onSelect(event.id); }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface TraceProps {
  trace: SessionTrace | null;
  session: SessionActivity | null;
  now: number;
  selectedId: number | null;
  onSelect: (id: number) => void;
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
  onShowEvents: () => void;
}

export function TelemetryTrace({ trace, session, now, selectedId, onSelect, onBack, onOpenSession, onShowEvents }: TraceProps) {
  const grouped = useMemo(() => (trace ? groupTrace(trace) : null), [trace]);
  const [toggled, setToggled] = useState<Map<string, boolean>>(new Map());
  const [showOthers, setShowOthers] = useState(false);
  const others = grouped?.others ?? [];

  const exportTrace = () => {
    if (!trace) return;
    const blob = new Blob([JSON.stringify(trace, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `triton-trace-${trace.session_id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const totals = useMemo(() => {
    if (!trace) return null;
    const modelCalls = trace.events.filter((e) => e.kind === "model_call");
    return {
      turns: trace.events.filter((e) => e.kind === "turn").length,
      modelCalls: modelCalls.length,
      toolCalls: trace.events.filter((e) => e.kind === "tool_call").length,
      problems: trace.events.filter((e) => e.level !== "info").length,
      tokens: modelCalls.reduce((sum, e) => sum + (num(e.data.total_tokens) ?? 0), 0),
      cost: modelCalls.reduce((sum, e) => sum + (num(e.data.provider_cost_usd) ?? num(e.data.cost_usd) ?? 0), 0),
      modelTime: modelCalls.reduce((sum, e) => sum + elapsedMs(e, now), 0),
      toolTime: trace.events.filter((e) => e.kind === "tool_call").reduce((sum, e) => sum + elapsedMs(e, now), 0),
    };
  }, [trace, now]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-ink-secondary hover:bg-overlay-hover hover:text-primary">
          <ArrowLeftIcon className="h-3.5 w-3.5" />Conversations
        </button>
        <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold">{trace?.title ?? session?.title ?? "Conversation"}</h2>
        <Button label="Événements" variant="ghost" size="sm" onClick={onShowEvents} />
        <Button label="Exporter" variant="ghost" size="sm" icon={<DownloadIcon className="h-3.5 w-3.5" />} onClick={exportTrace} isDisabled={!trace} />
        {trace && <Button label="Ouvrir la conversation" variant="secondary" size="sm" onClick={() => { onOpenSession(trace.session_id); }} />}
      </div>

      {totals && (
        <div className="grid grid-cols-3 gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-[12px] md:grid-cols-6">
          {[
            ["Tours", String(totals.turns)],
            ["Appels modèle", `${String(totals.modelCalls)} · ${formatMs(totals.modelTime)}`],
            ["Outils", `${String(totals.toolCalls)} · ${formatMs(totals.toolTime)}`],
            ["Tokens", formatTokens(totals.tokens)],
            ["Coût", formatCost(totals.cost)],
            ["Problèmes", String(totals.problems)],
          ].map(([label, value]) => (
            <span key={label} className="flex flex-col gap-0.5">
              <span className="text-ink-tertiary">{label}</span>
              <span className={`font-mono text-[13px] ${label === "Problèmes" && totals.problems ? "text-warn-text" : "text-primary"}`}>{value}</span>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 px-1 text-[12px] text-ink-secondary">
        {(["model_call", "tool_call", "http_request", "compression"] as const).map((kind) => (
          <span key={kind} className="flex items-center gap-1.5"><KindMark kind={kind} />{kindInfo(kind).short}</span>
        ))}
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rotate-45 rounded-[2px] bg-ink-tertiary" />Message de la boucle</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-[3px] bg-[var(--tele-model)] opacity-35" />Avant le 1er token / attente d'accord</span>
      </div>

      {!grouped && <div className="flex justify-center py-16"><Spinner size="sm" /></div>}
      {grouped?.turns.length === 0 && (
        <EmptyState title="Aucun tour enregistré" description="Les tours apparaissent ici dès qu'un message est envoyé dans cette conversation." />
      )}
      {grouped?.turns.map((group, index) => {
        const key = group.turn.turn_id ?? String(group.turn.id);
        const open = toggled.get(key) ?? (index < 2 || group.turn.level !== "info" || group.turn.ended_at === null);
        return (
          <TurnCard
            key={key}
            group={group}
            index={grouped.turns.length - index}
            now={now}
            open={open}
            onToggle={() => {
              setToggled(new Map(toggled).set(key, !open));
            }}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        );
      })}

      {others.length > 0 && (
        <div className="rounded-xl border border-line bg-surface">
          <button type="button" onClick={() => { setShowOthers(!showOthers); }} className="flex w-full items-center gap-2 px-4 py-3 text-left text-[13px] hover:bg-overlay-hover">
            <ChevronRightIcon className={`h-3.5 w-3.5 text-ink-tertiary transition-transform ${showOthers ? "rotate-90" : ""}`} />
            <span className="font-medium">Autres événements de la conversation</span>
            <span className="text-ink-tertiary">({others.length})</span>
          </button>
          {showOthers && (
            <div className="border-t border-line">
              {others.map((event) => (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => { onSelect(event.id); }}
                  className={`flex w-full items-center gap-3 border-b border-line px-4 py-2 text-left last:border-0 ${selectedId === event.id ? "bg-selected" : "hover:bg-overlay-hover"}`}
                >
                  <LevelMark level={event.level} />
                  <span className="w-[118px] shrink-0 font-mono text-[12px] text-ink-secondary">{formatWhen(event.started_at)}</span>
                  <KindMark kind={event.kind} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{event.name ?? event.message ?? kindInfo(event.kind).label}</span>
                  <StatusPill event={event} />
                  <span className="w-[70px] text-right font-mono text-[12px] text-ink-secondary">{formatMs(event.duration_ms)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
