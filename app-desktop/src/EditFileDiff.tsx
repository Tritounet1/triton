import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { useEffect, useState } from "react";
import { API_BASE } from "./api";
import { type EditFileEdit } from "./chatMessages";

/** Before/after for an edit_file call, built from its own
 * old_string/new_string arguments (not the result) - one solid red block
 * then one solid green block, no line-level diff, enough to see what
 * changed at a glance. */
export function EditFileDiff({
  oldString,
  newString,
}: {
  oldString: string;
  newString: string;
}) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-lg border border-line bg-surface py-1.5 font-mono text-xs leading-[1.7]">
      {oldString !== "" &&
        oldString.split("\n").map((line, i) => (
          <div
            key={`old-${i}`}
            className="whitespace-pre bg-error-muted px-3 text-error"
          >
            <span className="select-none opacity-60">- </span>
            {line}
          </div>
        ))}
      {newString !== "" &&
        newString.split("\n").map((line, i) => (
          <div
            key={`new-${i}`}
            className="whitespace-pre bg-success-muted px-3 text-success"
          >
            <span className="select-none opacity-60">+ </span>
            {line}
          </div>
        ))}
    </div>
  );
}

/** Same rendering as EditFileDiff, but for a write_file call: there's no
 * "before" in its arguments (just the new `content`), so this fetches
 * the file's current state via the same endpoint FileViewerPanel.tsx
 * uses - a 404 (new file) just shows the green block alone. */
export function WriteFileDiff({
  projectId,
  path,
  newContent,
}: {
  projectId: string;
  path: string;
  newContent: string;
}) {
  const [oldContent, setOldContent] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  // no synchronous `loaded` reset here (forbidden in an effect, see
  // McpSettings.tsx) - each write_file confirmation is sequential, so
  // this component remounts each time rather than reusing state.
  useEffect(() => {
    fetch(
      `${API_BASE}/projects/${projectId}/file?path=${encodeURIComponent(path)}`,
    )
      .then((r) => (r.ok ? r.text() : null))
      .then((text) => {
        setOldContent(text);
      })
      .catch(() => {
        setOldContent(null);
      })
      .finally(() => {
        setLoaded(true);
      });
  }, [projectId, path]);

  if (!loaded) {
    return (
      <Spinner
        size="sm"
        shade="subtle"
        aria-label="Chargement du contenu actuel"
      />
    );
  }

  return <EditFileDiff oldString={oldContent ?? ""} newString={newContent} />;
}

/** One EditFileDiff per hunk, grouped by file (path header once there's
 * more than one) - the full detail view for an edit_file call, both for
 * the confirmation preview and for history. */
export function EditFileEdits({ edits }: { edits: EditFileEdit[] }) {
  const byPath = new Map<string, EditFileEdit[]>();
  for (const e of edits) {
    const list = byPath.get(e.path) ?? [];
    list.push(e);
    byPath.set(e.path, list);
  }
  return (
    <div className="flex flex-col gap-3">
      {[...byPath.entries()].map(([path, hunks]) => (
        <div key={path} className="flex flex-col gap-1">
          {byPath.size > 1 && (
            <Text size="2xs" color="secondary" className="font-mono">
              {path}
            </Text>
          )}
          {hunks.map((h, i) => (
            <EditFileDiff
              key={i}
              oldString={h.old_string}
              newString={h.new_string}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SelectableEditFileEdits({
  edits,
  selectedPaths,
  onToggle,
}: {
  edits: EditFileEdit[];
  selectedPaths: Set<string>;
  onToggle: (path: string) => void;
}) {
  const byPath = new Map<string, EditFileEdit[]>();
  for (const edit of edits) {
    const list = byPath.get(edit.path) ?? [];
    list.push(edit);
    byPath.set(edit.path, list);
  }
  return (
    <div className="flex flex-col gap-3">
      {[...byPath.entries()].map(([path, hunks]) => (
        <label key={path} className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-line bg-surface p-2">
          <span className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={selectedPaths.has(path)}
              onChange={() => {
                onToggle(path);
              }}
            />
            <span className="font-mono">{path}</span>
          </span>
          {hunks.map((hunk, index) => (
            <EditFileDiff key={index} oldString={hunk.old_string} newString={hunk.new_string} />
          ))}
        </label>
      ))}
    </div>
  );
}
