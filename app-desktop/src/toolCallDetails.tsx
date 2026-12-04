import { Button } from "@astryxdesign/core/Button";
import { ChatToolCalls } from "@astryxdesign/core/Chat";
import { type ReactNode } from "react";
import {
  editFileTarget,
  parseEditFileEdits,
  stripWebSearchSource,
  toolCallStatus,
  toolDiffStats,
  webSearchSource,
  type ToolCallLike,
  type ToolMsg,
} from "./chatMessages";
import { EditFileDiff, EditFileEdits } from "./EditFileDiff";
import { formatArgs } from "./format";
import { formaToolImageUrl, isFormaShowSceneTool, parseShowSceneResult } from "./formaApi";
import FormaToolImage from "./FormaToolImage";
import { CubeIcon } from "./icons";

export interface ToolResultDetailOptions {
  onOpenFormaScene?: (sceneId: string) => void;
  formaSessionId?: string;
  onPreviewImage?: (src: string) => void;
}

export function toolResultDetail(t: ToolCallLike, options: ToolResultDetailOptions = {}): ReactNode {
  const { onOpenFormaScene, formaSessionId, onPreviewImage } = options;
  const imageUrl = formaSessionId ? formaToolImageUrl(t.tool, t.result, formaSessionId) : null;
  const image = imageUrl ? <FormaToolImage key={imageUrl} src={imageUrl} onPreviewImage={onPreviewImage} /> : null;
  if (onOpenFormaScene && isFormaShowSceneTool(t.tool)) {
    const scene = parseShowSceneResult(t.result);
    if (scene) {
      return (
        <div className="flex flex-col gap-2">
          {image}
          <div>
            <Button
              label="Ouvrir dans la visionneuse 3D"
              icon={<CubeIcon />}
              size="sm"
              variant="secondary"
              onClick={() => {
                onOpenFormaScene(scene.sceneId);
              }}
            />
          </div>
          <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-ground px-2.5 py-2 font-mono text-xs text-ink-secondary">{t.result}</pre>
        </div>
      );
    }
  }
  if (t.tool === "edit_file") {
    const edits = parseEditFileEdits(t.args);
    if (edits.length > 0) return <EditFileEdits edits={edits} />;
  }
  const { content } = t.args;
  if (t.tool === "write_file" && typeof content === "string") {
    // no reliable "before" to show here (unlike the confirmation preview
    // above, which fetches the file's *current* state) - this is history,
    // and fetching "now" would only match the pre-call state if nothing
    // changed since, not guaranteed. The written content is a known fact.
    return <EditFileDiff oldString="" newString={content} />;
  }
  const result =
    t.tool === "web_search" ? stripWebSearchSource(t.result) : t.result;
  const text = (
    <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-ground px-2.5 py-2 font-mono text-xs text-ink-secondary">
      {result}
    </pre>
  );
  if (!image) return text;
  return (
    <div className="flex flex-col gap-2">
      {image}
      {text}
    </div>
  );
}

/** A multi-agent subtask's detail: its description, then its own tool
 * calls (same ChatToolCalls component, nested) live-updated while it
 * runs, then its result once done. */
export function multiAgentSubtaskDetail(t: ToolMsg): ReactNode {
  const calls = t.subtaskToolCalls ?? [];
  return (
    <div className="flex flex-col gap-2">
      {t.subtaskDescription && (
        <p className="text-xs text-ink-secondary">{t.subtaskDescription}</p>
      )}
      {calls.length > 0 && (
        <ChatToolCalls
          defaultIsExpanded
          calls={calls.map((c) => ({
            name: c.tool,
            status: toolCallStatus(c.result),
            node:
              c.tool === "web_search" ? webSearchSource(c.result) : undefined,
            target:
              c.tool === "edit_file"
                ? editFileTarget(c.args)
                : formatArgs(c.args),
            ...toolDiffStats(c),
            resultDetail: toolResultDetail(c),
          }))}
        />
      )}
      {t.result && (
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-ground px-2.5 py-2 font-mono text-xs text-ink-secondary">
          {t.result}
        </pre>
      )}
    </div>
  );
}
