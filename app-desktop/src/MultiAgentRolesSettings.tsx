import { useEffect, useState } from "react";
import { Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { TextInput } from "@astryxdesign/core/TextInput";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Switch } from "@astryxdesign/core/Switch";
import { Badge } from "@astryxdesign/core/Badge";
import {
  ChevronRightIcon,
  NetworkIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from "./icons";

import { API_BASE } from "./api";

interface RoleConfig {
  id: string;
  label: string;
  description: string;
  can_write: boolean;
  system_prompt: string;
}

const EMPTY_DRAFT: RoleConfig = {
  id: "",
  label: "",
  description: "",
  can_write: false,
  system_prompt: "",
};

/** Le jeu de roles du mode multi-agent (/multi-agents) et le nombre max
 * de sous-taches par run - avant cette page, les deux etaient codes en
 * dur dans orchestrator.py (le jeu fixe code/research/vision/
 * conversational, et MAX_SUBTASKS=6). Remplace la liste entiere a chaque
 * sauvegarde (PUT /settings/multi_agent_roles) plutot que d'editer un
 * role a la fois cote serveur - plus simple, et la liste reste courte. */
export function MultiAgentRolesSettings() {
  const [roles, setRoles] = useState<RoleConfig[]>([]);
  const [maxSubtasks, setMaxSubtasksValue] = useState<number | null>(null);
  const [defaultMaxSubtasks, setDefaultMaxSubtasks] = useState(6);
  const [maxMaxSubtasks, setMaxMaxSubtasks] = useState(20);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RoleConfig>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch(`${API_BASE}/settings/multi_agent_roles`).then((r) =>
        r.ok ? (r.json() as Promise<RoleConfig[]>) : [],
      ),
      fetch(`${API_BASE}/settings/max_subtasks`).then((r) =>
        r.ok
          ? (r.json() as Promise<{ value: number; default: number; max: number }>)
          : { value: 6, default: 6, max: 20 },
      ),
    ])
      .then(([rolesData, maxData]) => {
        setRoles(rolesData);
        setMaxSubtasksValue(maxData.value);
        setDefaultMaxSubtasks(maxData.default);
        setMaxMaxSubtasks(maxData.max);
      })
      .catch(() => {
        // offline: lists stay empty
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  async function persistRoles(next: RoleConfig[]) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/settings/multi_agent_roles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roles: next }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string } | null;
        setError(body?.detail ?? "impossible d'enregistrer ces rôles.");
        return;
      }
      setRoles((await res.json()) as RoleConfig[]);
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  }

  async function resetRoles() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/settings/multi_agent_roles/reset`, { method: "POST" });
      if (res.ok) setRoles((await res.json()) as RoleConfig[]);
    } finally {
      setSaving(false);
    }
  }

  async function updateMaxSubtasks(value: number | null) {
    setMaxSubtasksValue(value);
    await fetch(`${API_BASE}/settings/max_subtasks`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value }),
    });
  }

  function startEdit(role: RoleConfig) {
    setDraft(role);
    setEditingId(role.id);
    setError(null);
  }

  function startAdd() {
    setDraft(EMPTY_DRAFT);
    setEditingId("__new__");
    setError(null);
  }

  function saveDraft() {
    const id = draft.id.trim();
    if (!id || !draft.label.trim()) {
      setError("id et label sont obligatoires.");
      return;
    }
    const isNew = editingId === "__new__";
    const others = roles.filter((r) => r.id !== editingId);
    if (others.some((r) => r.id === id)) {
      setError("cet id est déjà utilisé par un autre rôle.");
      return;
    }
    const next = isNew
      ? [...roles, { ...draft, id }]
      : roles.map((r) => (r.id === editingId ? { ...draft, id } : r));
    void persistRoles(next);
  }

  function deleteRole(id: string) {
    void persistRoles(roles.filter((r) => r.id !== id));
  }

  return (
    <div>
      <div className="mb-4 flex items-start justify-between gap-4 pr-8">
        <div>
          <Text size="lg" weight="semibold" className="text-[20px] tracking-[-0.01em] mb-1 block">
            Rôles multi-agent
          </Text>
          <Text size="sm" color="secondary" className="block max-w-[560px]">
            Définis les spécialités disponibles pour le planificateur et le nombre maximum de
            sous-tâches qu'un run peut lancer.
          </Text>
        </div>
        {!loading && roles.length > 0 && (
          <Badge
            variant="neutral"
            label={`${roles.length} rôle${roles.length > 1 ? "s" : ""}`}
            className="shrink-0"
          />
        )}
      </div>

      <div className="mb-4 flex flex-col gap-3 rounded-xl bg-raised px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 shrink-0 text-ink-secondary">
            <NetworkIcon className="h-4 w-4" />
          </div>
          <Text size="2xs" color="secondary">
            Les rôles sont attribués avec <code>/multi-agents</code>. Leur modèle se règle dans
            « Modèles des rôles » ; ici, tu définis leur mission et leurs droits.
          </Text>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            label="Ajouter un rôle"
            variant="primary"
            size="sm"
            icon={<PlusIcon className="h-4 w-4" />}
            isDisabled={editingId !== null}
            onClick={startAdd}
          />
          <IconButton
            label="Réinitialiser aux rôles par défaut"
            icon={<RefreshIcon className="h-4 w-4" />}
            variant="ghost"
            size="sm"
            isDisabled={saving}
            onClick={() => { void resetRoles(); }}
          />
        </div>
      </div>

      {loading && (
        <div className="flex flex-col gap-3" role="status" aria-label="Chargement des rôles">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-24 animate-pulse rounded-xl border border-line bg-muted" />
          ))}
        </div>
      )}

      {!loading && (
        <>
          <section className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3.5 transition-colors hover:border-line-strong">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-raised text-ink-secondary">
                <NetworkIcon className="h-5 w-5" />
              </div>
              <div>
                <Text weight="semibold" className="block">
                Sous-tâches maximum par run
                </Text>
                <Text size="2xs" color="secondary" className="block">
                  Valeur par défaut : {defaultMaxSubtasks} · maximum : {maxMaxSubtasks}
                </Text>
              </div>
            </div>
            <TextInput
              value={String(maxSubtasks ?? defaultMaxSubtasks)}
              onChange={(v) => {
                const n = Number.parseInt(v, 10);
                const clamped =
                  Number.isFinite(n) && n > 0 ? Math.min(n, maxMaxSubtasks) : null;
                void updateMaxSubtasks(clamped);
              }}
              isLabelHidden
              label="Sous-tâches maximum par run"
              size="sm"
              className="w-20"
            />
          </section>

          {error && (
            <Text size="sm" className="mb-3 block text-error">
              {error}
            </Text>
          )}

          <div className="mb-3 flex flex-col gap-3">
            {roles.map((role) => (
              <section key={role.id} className="overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-line-strong">
                <div className="flex items-center gap-3 px-4 py-3.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-raised text-ink-secondary">
                    <NetworkIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text weight="semibold">{role.label}</Text>
                      <Badge variant="neutral" label={role.id} />
                      {role.can_write && <Badge variant="blue" label="écriture" />}
                    </div>
                    <Text size="2xs" color="secondary" className="mt-1 block truncate">
                      {role.description || "Aucune description fournie."}
                    </Text>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <IconButton
                      label="Modifier"
                      icon={<PencilIcon />}
                      variant="ghost"
                      size="sm"
                      isDisabled={saving}
                      onClick={() => { startEdit(role); }}
                    />
                    <IconButton
                      label="Supprimer"
                      icon={<TrashIcon />}
                      variant="ghost"
                      size="sm"
                      isDisabled={saving || roles.length <= 1}
                      onClick={() => { deleteRole(role.id); }}
                    />
                    <ChevronRightIcon
                      className={`h-4 w-4 shrink-0 text-secondary transition-transform ${editingId === role.id ? "rotate-90" : ""}`}
                    />
                  </div>
                </div>
                {editingId === role.id && (
                  <div className="flex flex-col gap-3 border-t border-line bg-muted px-4 py-4">
                    <RoleEditForm draft={draft} setDraft={setDraft} />
                    <div className="flex justify-end gap-2">
                      <Button label="Annuler" variant="ghost" size="sm" onClick={() => { setEditingId(null); }} />
                      <Button label="Enregistrer" variant="primary" size="sm" isLoading={saving} onClick={saveDraft} />
                    </div>
                  </div>
                )}
              </section>
            ))}

            {editingId === "__new__" && (
              <section className="overflow-hidden rounded-xl border border-ink bg-surface">
                <div className="flex items-center gap-3 border-b border-line bg-ground px-4 py-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-ink-secondary">
                    <PlusIcon className="h-5 w-5" />
                  </div>
                  <div>
                    <Text weight="semibold" className="block">Nouveau rôle</Text>
                    <Text size="2xs" color="secondary" className="block">Décris précisément la spécialité à déléguer.</Text>
                  </div>
                </div>
                <div className="flex flex-col gap-3 px-4 py-4">
                  <RoleEditForm draft={draft} setDraft={setDraft} />
                  <div className="flex justify-end gap-2">
                    <Button label="Annuler" variant="ghost" size="sm" onClick={() => { setEditingId(null); }} />
                    <Button label="Ajouter le rôle" variant="primary" size="sm" isLoading={saving} onClick={saveDraft} />
                  </div>
                </div>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function RoleEditForm({
  draft,
  setDraft,
}: {
  draft: RoleConfig;
  setDraft: (d: RoleConfig) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextInput
          value={draft.id}
          onChange={(v) => {
            setDraft({ ...draft, id: v });
          }}
          label="Identifiant (ex. code, research...)"
          size="sm"
        />
        <TextInput
          value={draft.label}
          onChange={(v) => {
            setDraft({ ...draft, label: v });
          }}
          label="Nom affiché"
          size="sm"
        />
      </div>
      <TextInput
        value={draft.description}
        onChange={(v) => {
          setDraft({ ...draft, description: v });
        }}
        label="Description (utilisée par le planificateur)"
        size="sm"
      />
      <TextArea
        value={draft.system_prompt}
        onChange={(v) => {
          setDraft({ ...draft, system_prompt: v });
        }}
        label="Instructions système additionnelles (optionnel)"
        placeholder="Ex. Réponds toujours en français."
        rows={3}
      />
      <Switch
        label="Peut écrire des fichiers (si un projet est sélectionné)"
        value={draft.can_write}
        onChange={(v) => {
          setDraft({ ...draft, can_write: v });
        }}
        size="sm"
      />
    </>
  );
}
