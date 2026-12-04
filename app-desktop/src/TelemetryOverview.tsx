import { useMemo, useState, type ReactNode } from "react";
import {
  formatBytes,
  formatCost,
  formatDay,
  formatMs,
  formatTokens,
  formatWhen,
  eventTitle,
  type Latency,
  type SeriesBucket,
  type TelemetryStats,
} from "./telemetryApi";
import { KindBadge, LevelMark } from "./TelemetryParts";

interface OverviewProps {
  stats: TelemetryStats;
  onSelectEvent: (id: number) => void;
  onSelectRange: (since: number, until: number) => void;
  onShowProblems: () => void;
}

function Tile({ label, value, detail, tone = "neutral", onClick }: { label: string; value: string; detail?: ReactNode; tone?: "neutral" | "error" | "warning"; onClick?: () => void }) {
  const content = (
    <>
      <span className="text-[12px] font-medium text-ink-secondary">{label}</span>
      <span className={`font-mono text-[24px] font-semibold leading-none tracking-tight ${tone === "error" ? "text-error" : tone === "warning" ? "text-warn-text" : "text-primary"}`}>{value}</span>
      {detail && <span className="text-[12px] leading-snug text-ink-tertiary">{detail}</span>}
    </>
  );
  const className = "flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-3.5 text-left";
  return onClick ? (
    <button type="button" onClick={onClick} className={`${className} hover:border-line-strong hover:bg-overlay-hover`}>{content}</button>
  ) : (
    <div className={className}>{content}</div>
  );
}

function bucketTotal(bucket: SeriesBucket): number {
  return bucket.http + bucket.model + bucket.tool + bucket.turn;
}

function tickLabel(t: number, span: number): string {
  if (span > 2 * 86400) return formatDay(t);
  return new Date(t * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

function ActivityChart({ stats, onSelectRange }: { stats: TelemetryStats; onSelectRange: (since: number, until: number) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const series = stats.series;
  const width = 960;
  const height = 168;
  const top = 18;
  const bottom = 22;
  const left = 34;
  const plotHeight = height - top - bottom;
  const plotWidth = width - left;
  const maxTotal = Math.max(1, ...series.map(bucketTotal));
  const niceMax = useMemo(() => {
    const magnitude = 10 ** Math.floor(Math.log10(maxTotal));
    return Math.ceil(maxTotal / magnitude) * magnitude;
  }, [maxTotal]);
  const slot = plotWidth / series.length;
  const barWidth = Math.max(2, slot - 2);
  const span = stats.period.until - stats.period.since;
  const hovered = hover !== null ? series[hover] : null;
  const anyErrors = series.some((bucket) => bucket.errors > 0);

  return (
    <div className="relative rounded-xl border border-line bg-surface px-4 pb-3 pt-3.5">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold">Activité</h3>
        <div className="flex items-center gap-4 text-[12px] text-ink-secondary">
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-brand" />Événements</span>
          {anyErrors && <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-error" />Erreurs</span>}
        </div>
      </div>
      <svg viewBox={`0 0 ${String(width)} ${String(height)}`} className="block h-[168px] w-full" role="img" aria-label="Nombre d'événements par intervalle de temps" onMouseLeave={() => { setHover(null); }}>
        {[0, 0.5, 1].map((fraction) => {
          const y = top + plotHeight - fraction * plotHeight;
          return (
            <g key={fraction}>
              <line x1={left} x2={width} y1={y} y2={y} stroke="var(--triton-line)" strokeWidth={1} />
              <text x={left - 6} y={y + 3.5} textAnchor="end" fontSize={10} fill="var(--triton-ink-tertiary)" fontFamily="var(--triton-font-mono)">{Math.round(niceMax * fraction)}</text>
            </g>
          );
        })}
        {series.map((bucket, index) => {
          const total = bucketTotal(bucket);
          const h = total === 0 ? 0 : Math.max(2, (total / niceMax) * plotHeight);
          const x = left + index * slot + (slot - barWidth) / 2;
          const y = top + plotHeight - h;
          return (
            <g key={bucket.t}>
              {h > 0 && (
                <path
                  d={`M${String(x)},${String(top + plotHeight)} V${String(y + Math.min(4, h))} Q${String(x)},${String(y)} ${String(x + Math.min(4, barWidth / 2))},${String(y)} H${String(x + barWidth - Math.min(4, barWidth / 2))} Q${String(x + barWidth)},${String(y)} ${String(x + barWidth)},${String(y + Math.min(4, h))} V${String(top + plotHeight)} Z`}
                  fill="var(--triton-brand)"
                  opacity={hover === null || hover === index ? 0.9 : 0.45}
                />
              )}
              {bucket.errors > 0 && <circle cx={x + barWidth / 2} cy={Math.max(top - 6, y - 7)} r={4} fill="var(--triton-error)" stroke="var(--triton-surface)" strokeWidth={2} />}
              <rect
                x={left + index * slot}
                y={0}
                width={slot}
                height={height - bottom}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => { setHover(index); }}
                onClick={() => { onSelectRange(bucket.t, bucket.t + stats.period.bucket_seconds); }}
              />
            </g>
          );
        })}
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const t = stats.period.since + fraction * span;
          return (
            <text key={fraction} x={left + fraction * plotWidth} y={height - 6} textAnchor={fraction === 0 ? "start" : fraction === 1 ? "end" : "middle"} fontSize={10} fill="var(--triton-ink-tertiary)">
              {fraction === 1 ? "maintenant" : tickLabel(t, span)}
            </text>
          );
        })}
      </svg>
      {hovered && hover !== null && (
        <div
          className="pointer-events-none absolute top-10 z-10 w-[220px] rounded-lg border border-line bg-[var(--color-background-popover)] px-3 py-2 text-[12px] shadow-composer"
          style={{ left: `clamp(8px, calc(${String(((left + (hover + 0.5) * slot) / width) * 100)}% - 110px), calc(100% - 228px))` }}
        >
          <div className="mb-1.5 font-medium">
            {tickLabel(hovered.t, span)} → {tickLabel(hovered.t + stats.period.bucket_seconds, span)}
          </div>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-ink-secondary">
            <dt>Tours</dt><dd className="text-right font-mono text-primary">{hovered.turn}</dd>
            <dt>Appels modèle</dt><dd className="text-right font-mono text-primary">{hovered.model}</dd>
            <dt>Appels d'outils</dt><dd className="text-right font-mono text-primary">{hovered.tool}</dd>
            <dt>Requêtes HTTP</dt><dd className="text-right font-mono text-primary">{hovered.http}</dd>
            <dt>Avertissements</dt><dd className="text-right font-mono text-primary">{hovered.warnings}</dd>
            <dt>Erreurs</dt><dd className={`text-right font-mono ${hovered.errors ? "text-error" : "text-primary"}`}>{hovered.errors}</dd>
          </dl>
          <div className="mt-1.5 text-[11px] text-ink-tertiary">Clique pour voir ces événements</div>
        </div>
      )}
    </div>
  );
}

function LatencyBar({ latency, scale }: { latency: Latency; scale: number }) {
  if (latency.p50 === null || scale <= 0) return <span className="text-ink-tertiary">-</span>;
  const p50 = Math.min(100, (latency.p50 / scale) * 100);
  const p95 = Math.min(100, ((latency.p95 ?? latency.p50) / scale) * 100);
  return (
    <div className="flex items-center gap-2" title={`médiane ${formatMs(latency.p50)} · p95 ${formatMs(latency.p95)} · max ${formatMs(latency.max)}`}>
      <div className="relative h-2 w-[110px] shrink-0 rounded-full bg-raised">
        <div className="absolute inset-y-0 left-0 rounded-full bg-brand/30" style={{ width: `${String(p95)}%` }} />
        <div className="absolute inset-y-0 left-0 rounded-full bg-brand" style={{ width: `${String(p50)}%` }} />
      </div>
    </div>
  );
}

function TableCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface">
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {subtitle && <span className="text-[11px] text-ink-tertiary">{subtitle}</span>}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </div>
  );
}

const th = "px-3 py-2 text-left text-[11px] font-medium uppercase tracking-[0.05em] text-ink-tertiary whitespace-nowrap";
const td = "px-3 py-2 whitespace-nowrap";

export function TelemetryOverview({ stats, onSelectEvent, onSelectRange, onShowProblems }: OverviewProps) {
  const t = stats.totals;
  const lat = stats.latency;
  const value = (key: string) => t[key] ?? 0;
  const modelScale = Math.max(0, ...stats.models.map((m) => m.latency.p95 ?? 0));
  const toolScale = Math.max(0, ...stats.tools.map((tool) => tool.latency.p95 ?? 0));
  const routeScale = Math.max(0, ...stats.routes.map((route) => route.latency.p95 ?? 0));
  const errors = value("errors");
  const warnings = value("warnings");

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Tile
          label="Tours"
          value={String(value("turns"))}
          detail={<>médiane {formatMs(lat.turn?.p50)} · p95 {formatMs(lat.turn?.p95)}{value("turns_failed") ? <> · <span className="text-warn-text">{value("turns_failed")} sans réponse</span></> : null}</>}
        />
        <Tile
          label="Appels modèle"
          value={String(value("model_calls"))}
          detail={<>médiane {formatMs(lat.model?.p50)} · p95 {formatMs(lat.model?.p95)}</>}
        />
        <Tile
          label="1er token"
          value={formatMs(lat.first_token?.p50)}
          detail={<>médiane · p95 {formatMs(lat.first_token?.p95)}</>}
        />
        <Tile
          label="Appels d'outils"
          value={String(value("tool_calls"))}
          detail={<>p95 {formatMs(lat.tool?.p95)}{value("tool_errors") ? <> · <span className="text-warn-text">{value("tool_errors")} en erreur</span></> : null}</>}
        />
        <Tile
          label="Problèmes"
          value={String(errors)}
          tone={errors ? "error" : warnings ? "warning" : "neutral"}
          detail={<>erreurs · {warnings} avertissement{warnings > 1 ? "s" : ""}{value("in_progress") ? ` · ${String(value("in_progress"))} en cours` : ""}</>}
          onClick={onShowProblems}
        />
        <Tile
          label="Consommation"
          value={formatCost(value("cost_usd"))}
          detail={<>{formatTokens(value("prompt_tokens") + value("completion_tokens"))} tokens{value("reasoning_tokens") ? ` · ${formatTokens(value("reasoning_tokens"))} de raisonnement` : ""}</>}
        />
      </div>

      <ActivityChart stats={stats} onSelectRange={onSelectRange} />

      <TableCard title="Modèles" subtitle="barre : médiane, zone claire : p95">
        {stats.models.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-tertiary">Aucun appel modèle sur la période.</p>
        ) : (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Modèle</th>
                <th className={`${th} text-right`}>Appels</th>
                <th className={th}>Durée</th>
                <th className={`${th} text-right`}>Médiane</th>
                <th className={`${th} text-right`}>p95</th>
                <th className={`${th} text-right`}>1er token</th>
                <th className={`${th} text-right`}>Coupés</th>
                <th className={`${th} text-right`}>Erreurs</th>
                <th className={`${th} text-right`}>Tokens</th>
                <th className={`${th} text-right`}>Coût</th>
              </tr>
            </thead>
            <tbody>
              {stats.models.map((model) => (
                <tr key={model.model} className="border-b border-line last:border-0">
                  <td className={`${td} max-w-[260px] truncate font-mono text-[12px]`} title={model.model}>{model.model}</td>
                  <td className={`${td} text-right font-mono`}>{model.calls}</td>
                  <td className={td}><LatencyBar latency={model.latency} scale={modelScale} /></td>
                  <td className={`${td} text-right font-mono`}>{formatMs(model.latency.p50)}</td>
                  <td className={`${td} text-right font-mono`}>{formatMs(model.latency.p95)}</td>
                  <td className={`${td} text-right font-mono`}>{formatMs(model.first_token.p50)}</td>
                  <td className={`${td} text-right font-mono ${model.length_cuts ? "text-warn-text" : "text-ink-tertiary"}`}>{model.length_cuts}</td>
                  <td className={`${td} text-right font-mono ${model.errors ? "text-error" : "text-ink-tertiary"}`}>{model.errors}</td>
                  <td className={`${td} text-right font-mono`}>{formatTokens(model.tokens)}</td>
                  <td className={`${td} text-right font-mono`}>{formatCost(model.cost_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </TableCard>

      <div className="grid gap-4 2xl:grid-cols-2">
        <TableCard title="Outils" subtitle="les plus utilisés">
          {stats.tools.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-ink-tertiary">Aucun appel d'outil sur la période.</p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Outil</th>
                  <th className={`${th} text-right`}>Appels</th>
                  <th className={`${th} text-right`}>Erreurs</th>
                  <th className={th}>Durée</th>
                  <th className={`${th} text-right`}>p95</th>
                  <th className={`${th} text-right`}>Max</th>
                </tr>
              </thead>
              <tbody>
                {stats.tools.map((tool) => (
                  <tr key={tool.tool} className="border-b border-line last:border-0">
                    <td className={`${td} max-w-[200px] truncate font-mono text-[12px]`} title={tool.tool}>{tool.tool}</td>
                    <td className={`${td} text-right font-mono`}>{tool.calls}</td>
                    <td className={`${td} text-right font-mono ${tool.errors ? "text-warn-text" : "text-ink-tertiary"}`}>{tool.errors}</td>
                    <td className={td}><LatencyBar latency={tool.latency} scale={toolScale} /></td>
                    <td className={`${td} text-right font-mono`}>{formatMs(tool.latency.p95)}</td>
                    <td className={`${td} text-right font-mono`}>{formatMs(tool.latency.max)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </TableCard>

        <TableCard title="Routes HTTP" subtitle="hors flux SSE pour les durées">
          {stats.routes.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-ink-tertiary">Aucune requête sur la période.</p>
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Route</th>
                  <th className={`${th} text-right`}>Requêtes</th>
                  <th className={`${th} text-right`}>Erreurs</th>
                  <th className={th}>Durée</th>
                  <th className={`${th} text-right`}>p95</th>
                </tr>
              </thead>
              <tbody>
                {stats.routes.map((route) => (
                  <tr key={route.route} className="border-b border-line last:border-0">
                    <td className={`${td} max-w-[260px] truncate font-mono text-[12px]`} title={route.route}>{route.route}</td>
                    <td className={`${td} text-right font-mono`}>{route.count}</td>
                    <td className={`${td} text-right font-mono ${route.errors ? "text-warn-text" : "text-ink-tertiary"}`}>{route.errors}</td>
                    <td className={td}><LatencyBar latency={route.latency} scale={routeScale} /></td>
                    <td className={`${td} text-right font-mono`}>{formatMs(route.latency.p95)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </TableCard>
      </div>

      <TableCard title="Dernières erreurs">
        {stats.recent_errors.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-tertiary">Aucune erreur sur la période.</p>
        ) : (
          <div className="flex flex-col">
            {stats.recent_errors.map((event) => (
              <button
                key={event.id}
                type="button"
                onClick={() => { onSelectEvent(event.id); }}
                className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-left last:border-0 hover:bg-overlay-hover"
              >
                <LevelMark level={event.level} />
                <span className="w-[118px] shrink-0 font-mono text-[12px] text-ink-secondary">{formatWhen(event.started_at)}</span>
                <KindBadge kind={event.kind} />
                <span className="min-w-0 flex-1 truncate text-[13px]">{event.message ?? eventTitle(event)}</span>
                {event.session_title && <span className="hidden max-w-[220px] truncate text-[12px] text-ink-tertiary md:inline">{event.session_title}</span>}
              </button>
            ))}
          </div>
        )}
      </TableCard>

      <p className="text-center text-[12px] text-ink-tertiary">
        {stats.storage.events.toLocaleString("fr-FR")} événements enregistrés · {formatBytes(stats.storage.bytes)}
        {stats.storage.oldest ? ` · depuis le ${formatDay(stats.storage.oldest)}` : ""}
      </p>
    </div>
  );
}
