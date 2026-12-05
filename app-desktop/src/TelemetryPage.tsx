import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { ArrowLeftIcon, GearIcon, RefreshIcon, XIcon } from "./icons";
import {
  KIND_FILTERS,
  PERIODS,
  clearTelemetry,
  fetchEvents,
  fetchSessions,
  fetchStats,
  fetchTelemetrySettings,
  fetchTrace,
  formatBytes,
  formatDay,
  saveTelemetrySettings,
  type Period,
  type SessionActivity,
  type SessionTrace,
  type TelemetryEvent,
  type TelemetrySettings,
  type TelemetryStats,
} from "./telemetryApi";
import { TelemetryDetail } from "./TelemetryDetail";
import { TelemetryEvents, type EventFilters } from "./TelemetryEvents";
import { TelemetryOverview } from "./TelemetryOverview";
import { TelemetrySessionList, TelemetryTrace } from "./TelemetryConversations";
import { navigate, type JournalTab, type Route } from "./router";

type Tab = JournalTab;
type JournalRoute = Extract<Route, { page: "journal" }>;

const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "Vue d'ensemble" },
  { value: "events", label: "Événements" },
  { value: "conversations", label: "Conversations" },
];

const PAGE_SIZE = 150;

interface TelemetryPageProps {
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
  route: JournalRoute;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    const interval = window.setInterval(() => {
      setNow(Date.now() / 1000);
    }, 1000);
    return () => {
      window.clearInterval(interval);
    };
  }, [active]);
  return now;
}

function usePolling(callback: () => void, delay: number | null) {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  });
  useEffect(() => {
    if (delay === null) return;
    const interval = window.setInterval(() => {
      if (!document.hidden) saved.current();
    }, delay);
    return () => {
      window.clearInterval(interval);
    };
  }, [delay]);
}

function SettingsDialog({ isOpen, onClose: close, onCleared }: { isOpen: boolean; onClose: () => void; onCleared: () => void }) {
  const [settings, setSettings] = useState<TelemetrySettings | null>(null);
  const [retention, setRetention] = useState<number | null>(30);
  const [capture, setCapture] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    fetchTelemetrySettings()
      .then((data) => {
        setSettings(data);
        setRetention(data.retention_days);
        setCapture(data.capture_payloads);
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
  }, [isOpen]);

  const onClose = () => {
    setConfirmClear(false);
    setError(null);
    close();
  };

  const save = () => {
    setSaving(true);
    setError(null);
    saveTelemetrySettings({ capture_payloads: capture, retention_days: Math.min(365, Math.max(1, Math.round(retention ?? 30))) })
      .then((data) => {
        setSettings(data);
        onClose();
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const clear = () => {
    clearTelemetry()
      .then(() => {
        onCleared();
        onClose();
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} purpose="info" width={500} aria-label="Réglages du journal">
      <div className="flex flex-col gap-5 p-6">
        <div className="flex items-start justify-between gap-3">
          <Text size="lg" weight="semibold" className="text-lg tracking-tight">Réglages du journal</Text>
          <IconButton label="Fermer" icon={<XIcon />} variant="ghost" size="sm" onClick={onClose} />
        </div>
        <div className="flex flex-col gap-2">
          <Switch label="Capture complète des échanges avec le modèle" value={capture} onChange={setCapture} size="sm" />
          <Text size="sm" color="secondary">
            Enregistre l'intégralité des messages envoyés au modèle à chaque appel, pour rejouer exactement ce qu'il a reçu. Très utile pour déboguer, mais
            prend beaucoup de place sur les longues conversations. Les réponses, le raisonnement, les arguments et résultats d'outils sont toujours gardés.
          </Text>
        </div>
        <NumberInput label="Conservation (jours)" value={retention} onChange={setRetention} min={1} max={365} size="sm" className="max-w-48" />
        {settings && (
          <Text size="sm" color="secondary">
            {settings.storage.events.toLocaleString("fr-FR")} événements · {formatBytes(settings.storage.bytes)}
            {settings.storage.oldest ? ` · le plus ancien du ${formatDay(settings.storage.oldest)}` : ""}
          </Text>
        )}
        {error && <Text size="sm" className="text-error">{error}</Text>}
        <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
          {confirmClear ? (
            <div className="flex items-center gap-2">
              <Button label="Confirmer la suppression" variant="destructive" size="sm" onClick={clear} />
              <Button label="Annuler" variant="ghost" size="sm" onClick={() => { setConfirmClear(false); }} />
            </div>
          ) : (
            <Button label="Vider le journal" variant="ghost" size="sm" onClick={() => { setConfirmClear(true); }} />
          )}
          <Button label={saving ? "Enregistrement..." : "Enregistrer"} variant="primary" size="sm" onClick={save} isDisabled={saving || !settings} />
        </div>
      </div>
    </Dialog>
  );
}

export function TelemetryPage({ onBack, onOpenSession, route }: TelemetryPageProps) {
  const { tab, sessionId: traceSessionId, eventId: selectedEventId } = route;
  const go = (patch: Partial<Omit<JournalRoute, "page">>, replace = false) => {
    navigate({ ...route, ...patch }, { replace });
  };
  const setSelectedEventId = (eventId: number | null) => {
    go({ eventId }, true);
  };
  const [period, setPeriod] = useState<Period>("24h");
  const [live, setLive] = useState(true);
  const now = useNow(true);
  const [stats, setStats] = useState<TelemetryStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [filters, setFilters] = useState<EventFilters>({ kindFilter: "all", q: "" });
  const [query, setQuery] = useState("");
  const [events, setEvents] = useState<TelemetryEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [loadedQuery, setLoadedQuery] = useState<unknown>(null);
  const [hasMore, setHasMore] = useState(false);
  const [sessions, setSessions] = useState<SessionActivity[] | null>(null);
  const [traceSession, setTraceSession] = useState<SessionActivity | null>(null);
  const [trace, setTrace] = useState<SessionTrace | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const periodSeconds = PERIODS.find((p) => p.value === period)?.seconds ?? 86400;

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setQuery(filters.q.trim());
    }, 250);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [filters.q]);

  const loadStats = useCallback(() => {
    fetchStats(period)
      .then((data) => {
        setStats(data);
        setStatsError(null);
      })
      .catch((reason: unknown) => {
        setStatsError(reason instanceof Error ? reason.message : String(reason));
      });
  }, [period]);

  const eventQuery = useCallback(
    (beforeId?: number, limit = PAGE_SIZE) => {
      const kindFilter = KIND_FILTERS.find((f) => f.value === filters.kindFilter) ?? { kinds: [], levels: undefined };
      return fetchEvents({
        since: filters.range?.since ?? (filters.sessionId || filters.turnId || filters.requestId ? undefined : Date.now() / 1000 - periodSeconds),
        until: filters.range?.until,
        kinds: kindFilter.kinds,
        levels: kindFilter.levels,
        sessionId: filters.sessionId,
        turnId: filters.turnId,
        requestId: filters.requestId,
        q: query || undefined,
        beforeId,
        limit,
      });
    },
    [filters.kindFilter, filters.range, filters.sessionId, filters.turnId, filters.requestId, periodSeconds, query],
  );

  const loadedCount = useRef(0);
  useEffect(() => {
    loadedCount.current = events.length;
  }, [events.length]);

  const loadEvents = useCallback(
    (refresh = false) => {
      const limit = refresh ? Math.min(1000, Math.max(PAGE_SIZE, loadedCount.current)) : PAGE_SIZE;
      eventQuery(undefined, limit)
        .then((page) => {
          setEvents(page.events);
          setHasMore(page.next_before_id !== null);
        })
        .catch(() => undefined)
        .finally(() => {
          setLoadedQuery(() => eventQuery);
        });
    },
    [eventQuery],
  );

  const loadMore = () => {
    const last = events.length ? events[events.length - 1] : undefined;
    if (!last) return;
    setEventsLoading(true);
    eventQuery(last.id)
      .then((page) => {
        setEvents((current) => [...current, ...page.events]);
        setHasMore(page.next_before_id !== null);
      })
      .catch(() => undefined)
      .finally(() => {
        setEventsLoading(false);
      });
  };

  const loadSessions = useCallback(() => {
    fetchSessions(period === "1h" || period === "6h" ? "24h" : period)
      .then(setSessions)
      .catch(() => {
        setSessions([]);
      });
  }, [period]);

  const loadTrace = useCallback(() => {
    if (!traceSessionId) return;
    fetchTrace(traceSessionId)
      .then(setTrace)
      .catch(() => undefined);
  }, [traceSessionId]);

  useEffect(() => {
    if (tab === "overview") loadStats();
  }, [tab, loadStats]);

  useEffect(() => {
    if (tab === "events") loadEvents();
  }, [tab, loadEvents]);

  useEffect(() => {
    if (tab === "conversations" && !traceSessionId) loadSessions();
  }, [tab, traceSessionId, loadSessions]);

  useEffect(() => {
    loadTrace();
  }, [loadTrace]);

  const traceRunning = trace?.events.some((e) => e.ended_at === null) ?? false;
  usePolling(loadStats, live && tab === "overview" ? 5000 : null);
  usePolling(() => { loadEvents(true); }, live && tab === "events" && !eventsLoading ? 3000 : null);
  const firstPageLoading = loadedQuery !== eventQuery;
  usePolling(loadSessions, live && tab === "conversations" && !traceSessionId ? 5000 : null);
  usePolling(loadTrace, live && tab === "conversations" && traceSessionId ? (traceRunning ? 1500 : 4000) : null);

  const refresh = () => {
    if (tab === "overview") loadStats();
    else if (tab === "events") loadEvents(true);
    else if (traceSessionId) loadTrace();
    else loadSessions();
  };

  const openTrace = (sessionId: string, session: SessionActivity | null = null) => {
    setTraceSession(session);
    go({ tab: "conversations", sessionId });
  };

  const applyFilter = (patch: Partial<EventFilters>) => {
    setFilters({ kindFilter: "all", q: "", ...patch });
    go({ tab: "events", sessionId: null });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-ground">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-3 pt-2 sm:px-6 sm:pt-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <IconButton label="Retour" icon={<ArrowLeftIcon />} variant="ghost" size="sm" onClick={onBack} />
          <div className="min-w-0 flex-1">
            <h1 className="text-[16px] font-semibold tracking-tight">Journal</h1>
            <p className="hidden truncate text-[12px] text-ink-tertiary sm:block">Requêtes, tours, appels modèle et outils, erreurs : tout ce que fait Triton, minuté.</p>
          </div>
          <div className="order-last flex w-full items-center gap-2 sm:order-none sm:w-auto sm:gap-3">
          <button
            type="button"
            aria-pressed={live}
            onClick={() => { setLive(!live); }}
            className={`inline-flex h-[30px] items-center gap-2 rounded-full border px-3 text-[12px] font-medium transition-colors ${
              live ? "border-brand/40 bg-brand-muted text-brand-text" : "border-line-strong text-ink-secondary hover:bg-overlay-hover"
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${live ? "animate-pulse bg-brand" : "bg-line-strong"}`} />
            {live ? "En direct" : "En pause"}
          </button>
          <label className="sr-only" htmlFor="telemetry-period">Période</label>
          <select
            id="telemetry-period"
            value={period}
            onChange={(event) => { setPeriod(event.target.value as Period); }}
            className="h-[30px] rounded-lg border border-line-strong bg-surface px-2 text-[13px] text-ink-secondary"
          >
            {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          </div>
          <IconButton label="Actualiser" icon={<RefreshIcon />} variant="ghost" size="sm" onClick={refresh} />
          <IconButton label="Réglages du journal" icon={<GearIcon />} variant="ghost" size="sm" onClick={() => { setSettingsOpen(true); }} />
        </div>
        <nav className="-mb-px flex gap-5 overflow-x-auto" aria-label="Sections du journal">
          {TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-current={tab === item.value ? "page" : undefined}
              onClick={() => {
                go({ tab: item.value, sessionId: null });
              }}
              className={`shrink-0 border-b-2 pb-2.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
                tab === item.value ? "border-ink text-primary" : "border-transparent text-ink-secondary hover:text-primary"
              }`}
            >
              {item.label}
              {item.value === "overview" && stats?.totals.errors ? (
                <span className="ml-1.5 rounded-full bg-error/12 px-1.5 py-px font-mono text-[11px] text-error">{stats.totals.errors}</span>
              ) : null}
            </button>
          ))}
        </nav>
      </header>

      <div className="flex min-h-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === "overview" && (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {statsError && <p className="mb-3 text-[13px] text-error">Impossible de charger les statistiques : {statsError}</p>}
              {stats ? (
                <TelemetryOverview
                  stats={stats}
                  onSelectEvent={setSelectedEventId}
                  onSelectRange={(since, until) => { applyFilter({ range: { since, until } }); }}
                  onShowProblems={() => { applyFilter({ kindFilter: "problems" }); }}
                />
              ) : (
                !statsError && <div className="flex justify-center py-16"><Spinner size="sm" /></div>
              )}
            </div>
          )}
          {tab === "events" && (
            <TelemetryEvents
              filters={filters}
              onFiltersChange={setFilters}
              events={events}
              loading={eventsLoading || firstPageLoading}
              hasMore={hasMore}
              onLoadMore={loadMore}
              selectedId={selectedEventId}
              onSelect={setSelectedEventId}
              now={now}
            />
          )}
          {tab === "conversations" && (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {traceSessionId ? (
                <TelemetryTrace
                  trace={trace?.session_id === traceSessionId ? trace : null}
                  session={traceSession}
                  now={now}
                  selectedId={selectedEventId}
                  onSelect={setSelectedEventId}
                  onBack={() => { go({ sessionId: null }); }}
                  onOpenSession={onOpenSession}
                  onShowEvents={() => { applyFilter({ sessionId: traceSessionId, sessionTitle: trace?.title ?? traceSession?.title }); }}
                />
              ) : (
                <TelemetrySessionList sessions={sessions} now={now} onOpen={(session) => { openTrace(session.session_id, session); }} />
              )}
            </div>
          )}
        </main>
        {selectedEventId !== null && (
          <TelemetryDetail
            eventId={selectedEventId}
            now={now}
            onClose={() => { setSelectedEventId(null); }}
            onSelectEvent={setSelectedEventId}
            onFilter={(patch) => { applyFilter(patch); }}
            onOpenTrace={(sessionId) => { openTrace(sessionId); }}
            onOpenSession={onOpenSession}
          />
        )}
      </div>

      <SettingsDialog
        isOpen={settingsOpen}
        onClose={() => { setSettingsOpen(false); }}
        onCleared={() => {
          setEvents([]);
          setStats(null);
          setSessions(null);
          setTrace(null);
          setSelectedEventId(null);
          refresh();
        }}
      />
    </div>
  );
}
