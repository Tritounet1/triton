import { useEffect, useState } from "react";
import { API_BASE, isTauri, isWebDeployment } from "./api";

export interface TritunnelRelease {
  digest: string;
  revision: string | null;
  created: string | null;
  source: string | null;
  version: string;
  sha256: string;
  checked_at: number;
  update_available: boolean;
}

export interface TritunnelInstalled {
  version: string;
  digest: string;
  revision: string | null;
  created: string | null;
  installed_at: number;
}

export interface TritunnelSupervisor {
  version: string | null;
  source: "bundled" | "installed";
  installed: TritunnelInstalled | null;
  bundled_version: string | null;
  image: string;
  running: boolean;
  started_at: number | null;
  restarts: number;
  updating: boolean;
  latest: TritunnelRelease | null;
  last_error: string | null;
}

export interface TritunnelStatus {
  enabled: boolean;
  connected: boolean;
  updatable: boolean;
  supervisor: TritunnelSupervisor | null;
  error?: string | null;
}

export class TritunnelApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new TritunnelApiError("Impossible de contacter l’API Triton.", 0);
  }
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const message =
      typeof record.error === "string"
        ? record.error
        : typeof record.detail === "string"
          ? record.detail
          : `Erreur ${response.status}`;
    throw new TritunnelApiError(message, response.status);
  }
  return body as T;
}

export function fetchTritunnelStatus(): Promise<TritunnelStatus> {
  return request<TritunnelStatus>("/tritunnel/status");
}

export function checkTritunnelUpdate(): Promise<TritunnelRelease> {
  return request<TritunnelRelease>("/tritunnel/check", { method: "POST" });
}

export function installTritunnelUpdate(): Promise<TritunnelSupervisor> {
  return request<TritunnelSupervisor>("/tritunnel/update", { method: "POST" });
}

export function resetTritunnel(): Promise<TritunnelSupervisor> {
  return request<TritunnelSupervisor>("/tritunnel/reset", { method: "POST" });
}

export function shortRevision(revision: string | null | undefined): string | null {
  return revision ? revision.slice(0, 7) : null;
}

export function formatTritunnelDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "date inconnue";
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return "date inconnue";
  return date.toLocaleString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function useTritunnelEnabled(supported: boolean = isWebDeployment && !isTauri): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    fetchTritunnelStatus()
      .then((status) => {
        if (!cancelled) setEnabled(status.enabled);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [supported]);

  return supported && enabled;
}
