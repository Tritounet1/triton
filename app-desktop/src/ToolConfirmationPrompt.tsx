import { Button } from "@astryxdesign/core/Button";
import { type PendingConfirmation } from "./chatConversationStream";
import { editFileTarget, parseEditFileEdits, parseToolDisplay } from "./chatMessages";
import { SelectableEditFileEdits, WriteFileDiff } from "./EditFileDiff";
import { formatArgs } from "./format";
import { ChevronRightIcon, TerminalIcon } from "./icons";

interface ToolConfirmationPromptProps {
  pendingConfirmation: PendingConfirmation;
  projectId: string | null;
  expanded: boolean;
  onToggleExpanded: () => void;
  approvedChangePaths: Set<string>;
  onToggleApprovedPath: (path: string) => void;
  onRespond: (approved: boolean, remember?: boolean) => void;
}

export function ToolConfirmationPrompt({
  pendingConfirmation,
  projectId,
  expanded,
  onToggleExpanded,
  approvedChangePaths,
  onToggleApprovedPath,
  onRespond,
}: ToolConfirmationPromptProps) {
  const { label, server } = parseToolDisplay(
    pendingConfirmation.tool,
  );
  const hasDetails =
    (pendingConfirmation.tool === "edit_file" &&
      parseEditFileEdits(pendingConfirmation.args)
        .length > 0) ||
    (pendingConfirmation.tool === "write_file" &&
      projectId !== null &&
      typeof pendingConfirmation.args.path === "string" &&
      typeof pendingConfirmation.args.content ===
        "string") ||
    Object.keys(pendingConfirmation.args).length > 0;

  return (
    <section
      aria-label="Autorisation requise"
      className="animate-fade-in mx-auto flex w-full max-w-[760px] flex-col gap-3 rounded-xl border border-warn-border bg-warn-bg p-3.5 text-sm"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-warn-icon text-warn-text">
          <TerminalIcon className="h-4 w-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <button
            type="button"
            disabled={!hasDetails}
            className="flex items-center gap-1.5 text-left text-sm font-medium text-warn-text disabled:cursor-default"
            onClick={() => {
              onToggleExpanded();
            }}
          >
            <span>
              Triton souhaite utiliser{" "}
              <span className="font-mono">{label}</span>
              {server && (
                <>
                  {" "}
                  de <strong>{server}</strong>
                </>
              )}
            </span>
            {hasDetails && (
              <ChevronRightIcon
                className={`h-4 w-4 shrink-0 transition-transform ${
                  expanded
                    ? "rotate-90"
                    : ""
                }`}
              />
            )}
          </button>
          <code
            className={`block rounded-lg border border-warn-border bg-surface px-2.5 py-2 font-mono text-xs text-ink-secondary ${
              expanded
                ? "whitespace-pre-wrap break-all"
                : "truncate"
            }`}
          >
            {pendingConfirmation.tool === "edit_file"
              ? editFileTarget(pendingConfirmation.args)
              : formatArgs(pendingConfirmation.args)}
          </code>
          {expanded && (
            <div className="w-full">
              {pendingConfirmation.tool === "edit_file" &&
                parseEditFileEdits(pendingConfirmation.args)
                  .length > 0 && (
                  <SelectableEditFileEdits
                    edits={parseEditFileEdits(pendingConfirmation.args)}
                    selectedPaths={approvedChangePaths}
                    onToggle={onToggleApprovedPath}
                  />
                )}
              {pendingConfirmation.tool === "write_file" &&
                projectId !== null &&
    typeof pendingConfirmation.args.path ===
                  "string" &&
                typeof pendingConfirmation.args.content ===
                  "string" && (
                  <WriteFileDiff
                    projectId={projectId}
                    path={pendingConfirmation.args.path}
                    newContent={
                      pendingConfirmation.args.content
                    }
                  />
                )}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          label="Refuser"
          variant="ghost"
          size="sm"
          endContent={
            <kbd className="triton-kbd">
              Échap
            </kbd>
          }
          onClick={() => {
            onRespond(false);
          }}
        >
          Refuser
        </Button>
        <Button
          label="Toujours autoriser pour cette conversation"
          variant="secondary"
          size="sm"
          isDisabled={
            pendingConfirmation.tool === "edit_file" &&
            approvedChangePaths.size === 0
          }
          endContent={
            <kbd className="triton-kbd">
              ⇧⌘⏎
            </kbd>
          }
          onClick={() => {
            onRespond(true, true);
          }}
        >
          Toujours autoriser
        </Button>
        <Button
          label="Autoriser une fois"
          variant="primary"
          size="sm"
          isDisabled={
            pendingConfirmation.tool === "edit_file" &&
            approvedChangePaths.size === 0
          }
          endContent={
            <kbd className="triton-kbd">
              ⌘⏎
            </kbd>
          }
          onClick={() => {
            onRespond(true);
          }}
        >
          Autoriser une fois
        </Button>
      </div>
    </section>
  );
}
