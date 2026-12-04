import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Spinner } from "@astryxdesign/core/Spinner";
import { TextInput } from "@astryxdesign/core/TextInput";
import { SearchIcon } from "./icons";
import {
  KIND_FILTERS,
  elapsedMs,
  eventSubtitle,
  eventTitle,
  formatClock,
  formatDay,
  formatMs,
  isToday,
  kindInfo,
  type TelemetryEvent,
} from "./telemetryApi";
import { Chip, KindBadge, LevelMark, StatusPill } from "./TelemetryParts";

export interface EventFilters {
  kindFilter: string;
  q: string;
  sessionId?: string;
  sessionTitle?: string | null;
  turnId?: string;
  requestId?: string;
  range?: { since: number; until: number };
}

interface TelemetryEventsProps {
  filters: EventFilters;
  onFiltersChange: (filters: EventFilters) => void;
  events: TelemetryEvent[];
  loading: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  selectedId: number | null;
  onSelect: (id: number) => void;
  now: number;
}

const LOG_MAX = Math.log10(600_001);

function DurationCell({ event, now }: { event: TelemetryEvent; now: number }) {
  const ms = elapsedMs(event, now);
  const running = event.ended_at === null;
  const instant = event.duration_ms !== null && event.duration_ms === 0 && !running;
  if (instant) return <span className="text-[12px] text-ink-tertiary">-</span>;
  const width = Math.max(3, (Math.log10(ms + 1) / LOG_MAX) * 100);
  const color = kindInfo(event.kind).color ?? "var(--triton-ink-tertiary)";
  return (
    <div className="flex w-full items-center justify-end gap-2">
      <div className="h-1.5 w-[54px] shrink-0 overflow-hidden rounded-full bg-raised">
        <div
          className={`h-full rounded-full ${running ? "telemetry-running" : ""}`}
          style={{ width: `${String(Math.min(100, width))}%`, background: event.level === "error" ? "var(--triton-error)" : color }}
        />
      </div>
      <span className={`w-[64px] shrink-0 text-right font-mono text-[12px] ${running ? "text-brand-text" : "text-ink-secondary"}`}>{formatMs(ms)}</span>
    </div>
  );
}

function dayKey(epoch: number): string {
  return new Date(epoch * 1000).toDateString();
}

export function TelemetryEvents({ filters, onFiltersChange, events, loading, hasMore, onLoadMore, selectedId, onSelect, now }: TelemetryEventsProps) {
  const set = (patch: Partial<EventFilters>) => {
    onFiltersChange({ ...filters, ...patch });
  };
  const dayHeaders = events.map((event, index) => {
    const previous = index > 0 ? events[index - 1] : undefined;
    return !isToday(event.started_at) && (!previous || dayKey(previous.started_at) !== dayKey(event.started_at));
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2.5 border-b border-line px-6 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full max-w-[360px]">
            <TextInput
              value={filters.q}
              onChange={(q) => { set({ q }); }}
              placeholder="Rechercher : outil, route, erreur, id..."
              isLabelHidden
              label="Rechercher dans le journal"
              size="sm"
              startIcon={<SearchIcon className="h-3.5 w-3.5 text-ink-secondary" />}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Type d'événement">
            {KIND_FILTERS.map((filter) => {
              const active = filters.kindFilter === filter.value;
              return (
                <button
                  key={filter.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => { set({ kindFilter: filter.value }); }}
                  className={`h-[28px] rounded-full border px-2.5 text-[12px] transition-colors ${
                    active ? "border-ink bg-ink text-on-accent" : "border-line-strong text-ink-secondary hover:bg-overlay-hover hover:text-primary"
                  }`}
                >
                  {filter.label}
                </button>
              );
            })}
          </div>
        </div>
        {(filters.sessionId ?? filters.turnId ?? filters.requestId ?? filters.range) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {filters.sessionId && (
              <Chip onRemove={() => { set({ sessionId: undefined, sessionTitle: undefined }); }}>
                Conversation : {filters.sessionTitle ?? filters.sessionId}
              </Chip>
            )}
            {filters.turnId && <Chip onRemove={() => { set({ turnId: undefined }); }}>Tour : {filters.turnId.slice(0, 10)}</Chip>}
            {filters.requestId && <Chip onRemove={() => { set({ requestId: undefined }); }}>Requête : {filters.requestId}</Chip>}
            {filters.range && (
              <Chip onRemove={() => { set({ range: undefined }); }}>
                {formatClock(filters.range.since).slice(0, 8)} → {formatClock(filters.range.until).slice(0, 8)}
                {!isToday(filters.range.since) ? ` (${formatDay(filters.range.since)})` : ""}
              </Chip>
            )}
          </div>
        )}
      </div>

      <div className="@container min-h-0 flex-1 overflow-y-auto">
        {events.length === 0 && !loading && (
          <div className="py-16">
            <EmptyState title="Aucun événement" description="Rien ne correspond à ces filtres sur la période choisie." />
          </div>
        )}
        {events.length === 0 && loading && <div className="flex justify-center py-16"><Spinner size="sm" /></div>}
        <div role="list" className="flex flex-col">
          {events.map((event, index) => {
            const showDay = dayHeaders[index];
            const subtitle = eventSubtitle(event);
            const selected = event.id === selectedId;
            return (
              <div key={event.id} role="listitem">
                {showDay && (
                  <div className="sticky top-0 z-[1] border-b border-line bg-ground/95 px-6 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-tertiary backdrop-blur">
                    {formatDay(event.started_at)}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => { onSelect(event.id); }}
                  className={`grid w-full grid-cols-[92px_18px_minmax(0,1fr)_126px] items-center gap-x-3 border-b border-line px-6 py-2 text-left transition-colors @2xl:grid-cols-[92px_18px_96px_minmax(0,1fr)_auto_126px] @5xl:grid-cols-[92px_18px_96px_minmax(0,1fr)_minmax(0,190px)_auto_126px] ${
                    selected ? "bg-selected" : "hover:bg-overlay-hover"
                  } ${event.level === "error" ? "border-l-2 border-l-error pl-[22px]" : ""}`}
                >
                  <span className="font-mono text-[12px] text-ink-secondary">{formatClock(event.started_at)}</span>
                  <LevelMark level={event.level} />
                  <span className="hidden @2xl:block"><KindBadge kind={event.kind} /></span>
                  <span className="flex min-w-0 flex-col">
                    <span className={`truncate text-[13px] ${event.kind === "http_request" || event.kind === "tool_call" || event.kind === "model_call" ? "font-mono text-[12.5px]" : ""}`}>
                      {eventTitle(event)}
                    </span>
                    {subtitle && <span className={`truncate text-[12px] ${event.level === "error" ? "text-error" : event.level === "warning" ? "text-warn-text" : "text-ink-tertiary"}`}>{subtitle}</span>}
                  </span>
                  <span className="hidden min-w-0 truncate text-[12px] text-ink-tertiary @5xl:block" title={event.session_title ?? event.session_id ?? undefined}>
                    {event.session_title ?? (event.session_id ? event.session_id.slice(0, 12) : "")}
                  </span>
                  <span className="hidden justify-end @2xl:flex"><StatusPill event={event} /></span>
                  <DurationCell event={event} now={now} />
                </button>
              </div>
            );
          })}
        </div>
        {hasMore && (
          <div className="flex justify-center py-4">
            <Button label={loading ? "Chargement..." : "Charger plus"} variant="secondary" size="sm" onClick={onLoadMore} isDisabled={loading} />
          </div>
        )}
      </div>
    </div>
  );
}
