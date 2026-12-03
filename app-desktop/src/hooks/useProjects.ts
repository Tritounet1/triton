import { useCallback, useState } from "react";
import { API_BASE } from "../api";

export interface Project {
  id: string;
  name: string;
  folder_path: string;
}

export function useProjects({ loadSessions }: { loadSessions: () => Promise<unknown> }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editingProjectValue, setEditingProjectValue] = useState("");
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [deletingProject, setDeletingProject] = useState<Project | null>(null);
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<Set<string>>(
    () => new Set(),
  );

  const loadProjects = useCallback(() => {
    fetch(`${API_BASE}/projects`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: Project[]) => {
        setProjects(list);
      })
      .catch(() => {
        // API unreachable: project list stays empty
      });
  }, []);

  async function confirmDeleteProject() {
    if (!deletingProject) return;
    const id = deletingProject.id;
    setDeletingProject(null);

    const res = await fetch(`${API_BASE}/projects/${id}`, { method: "DELETE" });
    if (res.ok) {
      setProjects((await res.json()) as Project[]);
      if (activeProjectId === id) setActiveProjectId(null);
      void loadSessions();
    }
  }

  function startRenameProject(project: Project) {
    setEditingProjectId(project.id);
    setEditingProjectValue(project.name);
  }

  function cancelRenameProject() {
    setEditingProjectId(null);
  }

  async function commitRenameProject(id: string) {
    const name = editingProjectValue.trim();
    setEditingProjectId(null);
    if (!name) return;

    const res = await fetch(`${API_BASE}/projects/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.ok) setProjects((await res.json()) as Project[]);
  }

  function toggleProjectCollapsed(projectId: string) {
    setCollapsedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  }

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  return {
    projects,
    setProjects,
    activeProjectId,
    setActiveProjectId,
    activeProject,
    loadProjects,
    editingProjectId,
    editingProjectValue,
    setEditingProjectValue,
    startRenameProject,
    cancelRenameProject,
    commitRenameProject,
    showProjectForm,
    setShowProjectForm,
    deletingProject,
    setDeletingProject,
    confirmDeleteProject,
    collapsedProjectIds,
    toggleProjectCollapsed,
  };
}
