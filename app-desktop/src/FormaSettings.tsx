import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Markdown } from "@astryxdesign/core/Markdown";
import { Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useState } from "react";
import {
  activateFormaVersion,
  checkFormaVersions,
  deleteFormaVersion,
  fetchFormaVersions,
  FormaApiError,
  formatReleaseDate,
  installFormaVersion,
  shouldShowUpdateBadge,
  versionActions,
  type FormaVersionAction,
  type FormaVersions,
} from "./formaApi";
import { CubeIcon, DownloadIcon, RefreshIcon, TrashIcon } from "./icons";

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof FormaApiError ? error.message : fallback;
}

export function FormaSettings() {
  const [versions, setVersions] = useState<FormaVersions | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, FormaVersionAction>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [deletingVersion, setDeletingVersion] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setVersions(await fetchFormaVersions());
      setError(null);
    } catch (e) {
      setError(errorMessage(e, "Impossible de charger les versions de Forma."));
    }
  }, []);

  useEffect(() => {
    void reload().finally(() => {
      setLoading(false);
    });
  }, [reload]);

  async function checkUpdates() {
    setChecking(true);
    try {
      setVersions(await checkFormaVersions());
      setError(null);
    } catch (e) {
      setError(errorMessage(e, "La vérification des mises à jour a échoué."));
    } finally {
      setChecking(false);
    }
  }

  async function runAction(version: string, action: FormaVersionAction) {
    setPending((current) => ({ ...current, [version]: action }));
    setRowErrors((current) => omitKey(current, version));
    try {
      if (action === "install") await installFormaVersion(version);
      else if (action === "activate") {
        const result = await activateFormaVersion(version);
        if (result.failed.length > 0) {
          setRowErrors((current) => ({
            ...current,
            [version]: `Activée, mais ${result.failed.length} conversation(s) n’ont pas pu être rejouées.`,
          }));
        }
      } else await deleteFormaVersion(version);
      await reload();
    } catch (e) {
      const fallback =
        action === "install"
          ? "L’installation a échoué."
          : action === "activate"
            ? "L’activation a échoué."
            : "La suppression a échoué.";
      setRowErrors((current) => ({ ...current, [version]: errorMessage(e, fallback) }));
    } finally {
      setPending((current) => omitKey(current, version));
    }
  }

  const showBadge = shouldShowUpdateBadge(versions);

  return (
    <div>
      <div className="mb-4 flex items-start justify-between gap-4 pr-8">
        <div>
          <Text size="lg" weight="semibold" className="text-[20px] tracking-[-0.01em] mb-1 block">
            Forma
          </Text>
          <Text size="sm" color="secondary" className="block max-w-[560px]">
            Moteur 3D utilisé par l’agent pour modéliser des scènes. Installe une nouvelle version
            puis active-la : les sessions en cours sont rejouées sans redémarrage.
          </Text>
        </div>
        <Button
          label="Vérifier les mises à jour"
          icon={<RefreshIcon />}
          size="sm"
          variant="secondary"
          isLoading={checking}
          isDisabled={loading}
          className="shrink-0"
          onClick={() => {
            void checkUpdates();
          }}
        />
      </div>

      {versions && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-raised px-4 py-3">
          <div className="shrink-0 text-accent">
            <CubeIcon className="h-4 w-4" />
          </div>
          <Text size="sm">
            Version active : <span className="font-mono font-semibold">{versions.active ?? "aucune"}</span>
          </Text>
          {showBadge && versions.latest && (
            <Badge variant="warning" label={`Mise à jour disponible : ${versions.latest}`} />
          )}
          <Text size="2xs" color="secondary" className="ml-auto">
            Vérifié le {formatReleaseDate(versions.checked_at)}
          </Text>
        </div>
      )}

      {error && (
        <Text size="sm" className="mb-3 block text-error">
          {error}
        </Text>
      )}

      {(versions?.errors.length ?? 0) > 0 && (
        <Text size="2xs" className="mb-3 block rounded-lg border border-warn-border bg-warn-bg px-3 py-2 text-warn-text">
          {versions?.errors.join(" · ")}
        </Text>
      )}

      {loading && (
        <div className="flex flex-col gap-3" role="status" aria-label="Chargement des versions de Forma">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-20 animate-pulse rounded-xl border border-line bg-muted" />
          ))}
        </div>
      )}

      {!loading && versions?.available.length === 0 && (
        <EmptyState title="Aucune version trouvée" description="Le registre npm n’a renvoyé aucune version." />
      )}

      {!loading && versions && versions.available.length > 0 && (
        <div className="flex flex-col gap-3">
          {versions.available.map((entry) => {
            const action = pending[entry.version];
            const busy = action !== undefined || entry.installing;
            const actions = versionActions(entry);
            return (
              <section
                key={entry.version}
                data-testid={`forma-version-${entry.version}`}
                className={`rounded-xl border bg-surface px-4 py-3.5 ${
                  entry.active ? "border-ink" : "border-line"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text weight="semibold" className="font-mono">
                        {entry.version}
                      </Text>
                      {entry.active && <Badge variant="success" label="active" />}
                      {entry.version === versions.latest && !entry.active && (
                        <Badge variant="blue" label="dernière" />
                      )}
                      {entry.installed && !entry.active && <Badge variant="neutral" label="installée" />}
                      {entry.bundled && <Badge variant="neutral" label="intégrée" />}
                      {entry.prerelease && <Badge variant="orange" label="préversion" />}
                      {entry.installing && action !== "install" && (
                        <Badge variant="info" label="installation en cours" />
                      )}
                    </div>
                    <Text size="2xs" color="secondary" className="mt-1 block">
                      Publiée le {formatReleaseDate(entry.published_at)}
                      {entry.release_url && (
                        <>
                          {" · "}
                          <a href={entry.release_url} target="_blank" rel="noreferrer" className="underline">
                            release GitHub
                          </a>
                        </>
                      )}
                    </Text>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {actions.includes("install") && (
                      <Button
                        label={action === "install" ? "Installation…" : "Installer"}
                        icon={<DownloadIcon />}
                        size="sm"
                        variant="secondary"
                        isLoading={action === "install"}
                        isDisabled={busy}
                        onClick={() => {
                          void runAction(entry.version, "install");
                        }}
                      />
                    )}
                    {actions.includes("activate") && (
                      <Button
                        label="Activer"
                        size="sm"
                        variant="primary"
                        isLoading={action === "activate"}
                        isDisabled={busy}
                        onClick={() => {
                          void runAction(entry.version, "activate");
                        }}
                      />
                    )}
                    {actions.includes("delete") && (
                      <Button
                        label="Supprimer"
                        icon={<TrashIcon />}
                        size="sm"
                        variant="ghost"
                        isLoading={action === "delete"}
                        isDisabled={busy}
                        onClick={() => {
                          setDeletingVersion(entry.version);
                        }}
                      />
                    )}
                  </div>
                </div>

                {action === "install" && (
                  <Text size="2xs" color="secondary" className="mt-2 block">
                    L’installation peut prendre plusieurs minutes.
                  </Text>
                )}
                {rowErrors[entry.version] && (
                  <Text size="2xs" className="mt-2 block rounded-lg bg-error-muted px-3 py-2 text-error">
                    {rowErrors[entry.version]}
                  </Text>
                )}
                {entry.notes.trim() && (
                  <Collapsible
                    defaultIsOpen={false}
                    className="mt-2"
                    trigger={
                      <Text size="2xs" color="secondary">
                        Notes de version
                      </Text>
                    }
                  >
                    <div className="mt-1 max-h-72 overflow-y-auto rounded-xl bg-muted px-3 py-2 text-sm">
                      <Markdown>{entry.notes}</Markdown>
                    </div>
                  </Collapsible>
                )}
              </section>
            );
          })}
        </div>
      )}

      <AlertDialog
        isOpen={deletingVersion !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDeletingVersion(null);
        }}
        title="Supprimer cette version de Forma ?"
        description={`La version ${deletingVersion ?? ""} sera désinstallée. Elle pourra être réinstallée plus tard.`}
        actionLabel="Supprimer"
        onAction={() => {
          const version = deletingVersion;
          setDeletingVersion(null);
          if (version) void runAction(version, "delete");
        }}
      />
    </div>
  );
}
