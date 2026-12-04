import { useState, type ReactNode } from "react";
import { AlertIcon, CheckIcon, CopyIcon } from "./icons";
import { kindInfo, statusLabel, type TelemetryEvent, type TelemetryLevel } from "./telemetryApi";

export function KindMark({ kind, className = "" }: { kind: string; className?: string }) {
  const info = kindInfo(kind);
  if (info.color) {
    return <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 rounded-[3px] ${className}`} style={{ background: info.color }} />;
  }
  return <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 rounded-[3px] border border-line-strong bg-raised ${className}`} />;
}

export function KindBadge({ kind }: { kind: string }) {
  const info = kindInfo(kind);
  return (
    <span className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-md border border-line px-1.5 text-[11px] font-medium text-ink-secondary">
      <KindMark kind={kind} />
      {info.short}
    </span>
  );
}

export function LevelMark({ level }: { level: TelemetryLevel }) {
  if (level === "error") {
    return (
      <span title="Erreur" className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-error/12 text-error">
        <AlertIcon className="h-3 w-3" />
        <span className="sr-only">Erreur</span>
      </span>
    );
  }
  if (level === "warning") {
    return (
      <span title="Avertissement" className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-warn-bg text-warn-text ring-1 ring-warn-border ring-inset">
        <AlertIcon className="h-3 w-3" />
        <span className="sr-only">Avertissement</span>
      </span>
    );
  }
  return (
    <span title="Info" className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
      <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />
      <span className="sr-only">Info</span>
    </span>
  );
}

export function StatusPill({ event }: { event: TelemetryEvent }) {
  const label = statusLabel(event);
  if (!label) return null;
  if (event.ended_at === null) {
    return (
      <span className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-brand-muted px-2 text-[11px] font-medium text-brand-text">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
        {label}
      </span>
    );
  }
  const tone =
    event.level === "error"
      ? "bg-error/12 text-error"
      : event.level === "warning"
        ? "bg-warn-bg text-warn-text ring-1 ring-warn-border ring-inset"
        : "bg-raised text-ink-secondary";
  return <span className={`inline-flex h-[22px] shrink-0 items-center rounded-full px-2 text-[11px] font-medium ${tone}`}>{label}</span>;
}

export function CopyButton({ value, label = "Copier" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => {
            setCopied(false);
          }, 1200);
        });
      }}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-tertiary hover:bg-overlay-hover hover:text-primary focus-visible:outline-2 focus-visible:outline-brand"
    >
      {copied ? <CheckIcon className="h-3.5 w-3.5 text-ok" /> : <CopyIcon className="h-3.5 w-3.5" />}
    </button>
  );
}

export function PanelSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-tertiary">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
  mono?: boolean;
  copy?: string;
}

export function FactGrid({ facts }: { facts: Fact[] }) {
  const visible = facts.filter((fact) => fact.value !== null && fact.value !== undefined && fact.value !== "");
  if (!visible.length) return null;
  return (
    <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1.5 text-[13px]">
      {visible.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-ink-tertiary">{fact.label}</dt>
          <dd className={`flex min-w-0 items-center gap-1 text-primary ${fact.mono ? "font-mono text-[12px]" : ""}`}>
            <span className="min-w-0 break-words">{fact.value}</span>
            {fact.copy && <CopyButton value={fact.copy} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function CodeBlock({ text, tone = "neutral", maxHeight = 320 }: { text: string; tone?: "neutral" | "error"; maxHeight?: number }) {
  return (
    <div className="relative">
      <pre
        className={`overflow-auto whitespace-pre-wrap break-words rounded-lg border px-3 py-2.5 font-mono text-[12px] leading-[1.55] ${
          tone === "error" ? "border-error/30 bg-error/6 text-primary" : "border-line bg-raised/60 text-primary"
        }`}
        style={{ maxHeight }}
      >
        {text}
      </pre>
      <div className="absolute right-1.5 top-1.5">
        <CopyButton value={text} />
      </div>
    </div>
  );
}

export function Chip({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex h-[26px] max-w-[320px] items-center gap-1 rounded-full border border-brand/40 bg-brand-muted pl-2.5 pr-1 text-[12px] text-brand-text">
      <span className="truncate">{children}</span>
      <button
        type="button"
        aria-label="Retirer le filtre"
        onClick={onRemove}
        className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-overlay-hover"
      >
        ×
      </button>
    </span>
  );
}
