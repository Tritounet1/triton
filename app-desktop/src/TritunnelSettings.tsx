import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useState } from "react";
import { DownloadIcon, GlobeIcon, RefreshIcon } from "./icons";
import {
  checkTritunnelUpdate,
  fetchTritunnelStatus,
  formatTritunnelDate,
  installTritunnelUpdate,
  resetTritunnel,
  shortRevision,
  TritunnelApiError,
  type TritunnelRelease,
  type TritunnelStatus,
} from "./tritunnelApi";

type Action = "check" | "update" | "reset";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof TritunnelApiError ? error.message : fallback;
}

function Revision({ release }: { release: { revision: string | null; source?: string | null } }) {
  const short = shortRevision(release.revision);
  if (!short || !release.revision) return null;
  const href = `${release.source ?? "https://github.com/Tritounet1/tritunnel"}/commit/${release.revision}`;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-mono underline">
      {short}
    </a>
  );
}

export function TritunnelSettings() {
  const [status, setStatus] = useState<TritunnelStatus | null>(null);
  const [latest, setLatest] = useState<TritunnelRelease | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"update" | "reset" | null>(null);

  const reload = useCallback(
    () =>
      fetchTritunnelStatus()
        .then((next) => {
          setStatus(next);
          if (next.supervisor?.latest) setLatest(next.supervisor.latest);
          setError(next.error ?? null);
        })
        .catch((e: unknown) => {
          setError(errorMessage(e, "Impossible de charger l’état de Tritunnel."));
        }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    fetchTritunnelStatus()
      .then((next) => {
        if (cancelled) return;
        setStatus(next);
        if (next.supervisor?.latest) setLatest(next.supervisor.latest);
        setError(next.error ?? null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e, "Impossible de charger l’état de Tritunnel."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function run(next: Action) {
    setAction(next);
    setError(null);
    setNotice(null);
    try {
      if (next === "check") {
        const release = await checkTritunnelUpdate();
        setLatest(release);
        setNotice(release.update_available ? null : "Tritunnel est déjà à jour.");
      } else if (next === "update") {
        const result = await installTritunnelUpdate();
        setLatest(result.latest);
        setNotice(
          result.source === "installed"
            ? `Tritunnel ${result.version ?? ""} est installé et a redémarré.`
            : "Tritunnel est déjà à jour : rien n’a été redémarré.",
        );
      } else {
        await resetTritunnel();
        setLatest(null);
        setNotice("Tritunnel est revenu à la version intégrée à l’image.");
      }
      await reload();
    } catch (e) {
      const fallback =
        next === "check"
          ? "La vérification des mises à jour a échoué."
          : next === "update"
            ? "La mise à jour a échoué."
            : "Le retour à la version intégrée a échoué.";
      setError(errorMessage(e, fallback));
    } finally {
      setAction(null);
    }
  }

  const supervisor = status?.supervisor ?? null;
  const busy = action !== null || supervisor?.updating === true;
  const canUpdate = status?.updatable === true && supervisor !== null;

  return (
    <div>
      <div className="mb-4 flex items-start justify-between gap-4 pr-8">
        <div>
          <Text size="lg" weight="semibold" className="mb-1 block text-[20px] tracking-[-0.01em]">
            Tritunnel
          </Text>
          <Text size="sm" color="secondary" className="block max-w-[560px]">
            Publie les sites lancés dans un projet à l’adresse https://&lt;nom&gt;.tunnel.tritounet.fr.
            Les mises à jour s’installent à chaud, sans redémarrer Triton. Les tunnels ouverts sont
            fermés pendant le redémarrage du service.
          </Text>
        </div>
        {canUpdate && (
          <Button
            label="Vérifier les mises à jour"
            icon={<RefreshIcon />}
            size="sm"
            variant="secondary"
            isLoading={action === "check"}
            isDisabled={busy}
            className="shrink-0"
            onClick={() => {
              void run("check");
            }}
          />
        )}
      </div>

      {loading && (
        <div className="h-20 animate-pulse rounded-xl border border-line bg-muted" role="status" aria-label="Chargement de Tritunnel" />
      )}

      {!loading && status && (
        <div className="mb-4 flex flex-col gap-2 rounded-xl bg-raised px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="shrink-0 text-accent">
              <GlobeIcon className="h-4 w-4" />
            </div>
            <Text size="sm">
              Version : <span className="font-mono font-semibold">{supervisor?.version ?? "inconnue"}</span>
            </Text>
            {supervisor && (
              <Badge
                variant={supervisor.source === "installed" ? "blue" : "neutral"}
                label={supervisor.source === "installed" ? "mise à jour installée" : "intégrée à l’image"}
              />
            )}
            <Badge
              variant={status.connected ? "success" : "warning"}
              label={status.connected ? "connecté à Triton" : "déconnecté"}
            />
            {supervisor?.updating && <Badge variant="info" label="mise à jour en cours" />}
          </div>
          {supervisor?.installed && supervisor.source === "installed" && (
            <Text size="2xs" color="secondary">
              Installée le {formatTritunnelDate(supervisor.installed.installed_at)} · commit{" "}
              <Revision release={supervisor.installed} /> · version intégrée à l’image :{" "}
              <span className="font-mono">{supervisor.bundled_version ?? "inconnue"}</span>
            </Text>
          )}
          {supervisor && supervisor.restarts > 0 && (
            <Text size="2xs" color="secondary">
              Le service a été relancé {supervisor.restarts} fois après un arrêt inattendu.
            </Text>
          )}
        </div>
      )}

      {!loading && status && !status.updatable && (
        <Text size="sm" color="secondary" className="mb-3 block">
          Les mises à jour à chaud ne sont pas configurées : renseigne TRITUNNEL_CONTROL_URL pour Triton.
        </Text>
      )}

      {error && (
        <Text size="sm" className="mb-3 block rounded-lg bg-error-muted px-3 py-2 text-error">
          {error}
        </Text>
      )}

      {notice && (
        <Text size="sm" color="secondary" className="mb-3 block">
          {notice}
        </Text>
      )}

      {latest?.update_available && canUpdate && (
        <section className="mb-3 rounded-xl border border-ink bg-surface px-4 py-3.5" data-testid="tritunnel-update">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Text weight="semibold" className="font-mono">
                  {latest.version}
                </Text>
                <Badge variant="warning" label="mise à jour disponible" />
              </div>
              <Text size="2xs" color="secondary" className="mt-1 block">
                Publiée le {formatTritunnelDate(latest.created)} · commit <Revision release={latest} />
              </Text>
            </div>
            <Button
              label={action === "update" ? "Mise à jour…" : "Mettre à jour"}
              icon={<DownloadIcon />}
              size="sm"
              variant="primary"
              isLoading={action === "update"}
              isDisabled={busy}
              onClick={() => {
                setConfirming("update");
              }}
            />
          </div>
        </section>
      )}

      {latest && !latest.update_available && (
        <Text size="2xs" color="secondary" className="mb-3 block">
          Dernière image publiée : version <span className="font-mono">{latest.version}</span>, commit{" "}
          <Revision release={latest} />, le {formatTritunnelDate(latest.created)}. Vérifié le{" "}
          {formatTritunnelDate(latest.checked_at)}.
        </Text>
      )}

      {canUpdate && supervisor.source === "installed" && (
        <Button
          label="Revenir à la version intégrée"
          size="sm"
          variant="ghost"
          isLoading={action === "reset"}
          isDisabled={busy}
          onClick={() => {
            setConfirming("reset");
          }}
        />
      )}

      <AlertDialog
        isOpen={confirming !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setConfirming(null);
        }}
        title={confirming === "reset" ? "Revenir à la version intégrée ?" : "Mettre à jour Tritunnel ?"}
        description={
          confirming === "reset"
            ? "Le service redémarre avec la version embarquée dans l’image. Les tunnels ouverts seront fermés."
            : "Le service redémarre avec la nouvelle version. Les tunnels ouverts seront fermés ; Triton, lui, continue de tourner."
        }
        actionLabel={confirming === "reset" ? "Revenir" : "Mettre à jour"}
        onAction={() => {
          const next = confirming;
          setConfirming(null);
          if (next) void run(next);
        }}
      />
    </div>
  );
}
