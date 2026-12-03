import { useEffect, useState } from "react";
import { API_BASE } from "../api";
import { type BackgroundTask } from "../BackgroundTasksSection";

export function useBackgroundTasks(enabled: boolean, sessionId: string | null) {
  const [backgroundTasks, setBackgroundTasks] = useState<BackgroundTask[]>([]);

  // background tasks (start_background_task) for the active conversation:
  // shown in the right-side panel (BackgroundTasksPanel / ProjectFilePanel)
  // regardless of the current view, to stay reachable while the model works.
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let cancelled = false;
    function load() {
      fetch(`${API_BASE}/background_tasks?session_id=${sessionId}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((data: BackgroundTask[]) => {
          if (!cancelled) setBackgroundTasks(data);
        })
        .catch(() => {
          // offline: retried on the next interval
        });
    }
    load();
    const interval = setInterval(load, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, sessionId]);

  function stopTask(id: string) {
    fetch(`${API_BASE}/background_tasks/${id}/stop`, { method: "POST" }).catch(
      () => {
        // offline: the next poll reflects real state anyway
      },
    );
  }

  function deleteTask(id: string) {
    setBackgroundTasks((prev) => prev.filter((t) => t.id !== id));
    fetch(`${API_BASE}/background_tasks/${id}`, { method: "DELETE" }).catch(
      () => {
        // offline: the next poll brings it back if the delete didn't
        // actually happen server-side
      },
    );
  }

  return { backgroundTasks, setBackgroundTasks, stopTask, deleteTask };
}
