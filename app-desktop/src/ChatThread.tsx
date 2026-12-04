import { Avatar } from "@astryxdesign/core/Avatar";
import { Button } from "@astryxdesign/core/Button";
import {
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatSystemMessage,
  ChatToolCalls,
} from "@astryxdesign/core/Chat";
import { Markdown } from "@astryxdesign/core/Markdown";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { type ReactNode } from "react";
import {
  assistantGroupModel,
  editFileTarget,
  groupMessages,
  toBlocks,
  toolCallStatus,
  toolDiffStats,
  userMessageAtTurn,
  webSearchSource,
  type ChatMsg,
} from "./chatMessages";
import { formatArgs } from "./format";
import { latestFormaScene } from "./formaApi";
import {
  CheckIcon,
  CopyIcon,
  CubeIcon,
  FileIcon,
  PencilIcon,
  RefreshIcon,
} from "./icons";
import { modelAvatar } from "./modelFamilies";
import { RichCard } from "./RichCard";
import { richCardFromToolCall } from "./richCardData";
import { multiAgentSubtaskDetail, toolResultDetail } from "./toolCallDetails";

interface ChatThreadProps {
  messages: ChatMsg[];
  sending: boolean;
  showTypingPlaceholder: boolean;
  inFlightModel: string | null;
  editingTurnIndex: number | null;
  editingText: string;
  onEditingTextChange: (text: string) => void;
  onStartEdit: (turnIndex: number, text: string) => void;
  onCancelEdit: () => void;
  onSubmitEdit: () => void;
  copiedIndex: number | null;
  onCopy: (text: string, index: number) => void;
  onRegenerate: (
    turnIndex: number,
    msg: Extract<ChatMsg, { kind: "user" }>,
  ) => void;
  onPreviewImage: (src: string) => void;
  confirmation: ReactNode;
  onOpenFormaScene?: (sceneId: string) => void;
  formaSessionId?: string;
}

export function ChatThread({
  messages,
  sending,
  showTypingPlaceholder,
  inFlightModel,
  editingTurnIndex,
  editingText,
  onEditingTextChange,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  copiedIndex,
  onCopy,
  onRegenerate,
  onPreviewImage,
  confirmation,
  onOpenFormaScene,
  formaSessionId,
}: ChatThreadProps) {
  return (
    <ChatMessageList isStreaming={sending}>
      {(() => {
        const groups = groupMessages(messages);
        return groups.map((group, gi) => {
          if (group.type === "user") {
            const isEditingThis =
              editingTurnIndex === group.turnIndex;
            return (
              <ChatMessage
                key={gi}
                sender="user"
                className="animate-fade-in"
              >
                <ChatMessageBubble
                  className="rounded-[14px] bg-raised text-primary"
                  metadata={
                    <ChatMessageMetadata
                      timestamp={
                        <Timestamp
                          value={group.msg.time / 1000}
                          format="time"
                        />
                      }
                      status="sent"
                      footer={
                        !isEditingThis && !sending ? (
                          <button
                            onClick={() => {
                              onStartEdit(
                                group.turnIndex,
                                group.msg.text,
                              );
                            }}
                            className="inline-flex items-center gap-1 text-ink-tertiary hover:text-primary"
                            title="Modifier"
                            aria-label="Modifier"
                          >
                            <PencilIcon className="h-3.5 w-3.5" />
                          </button>
                        ) : undefined
                      }
                    />
                  }
                >
                  {group.msg.images &&
                    group.msg.images.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {group.msg.images.map((src, i) => (
                          <img
                            key={i}
                            src={src}
                            alt=""
                            className="max-h-48 rounded-lg border border-line object-cover"
                          />
                        ))}
                      </div>
                    )}
                  {group.msg.files &&
                    group.msg.files.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {group.msg.files.map((f, i) => (
                          <div
                            key={i}
                            className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1"
                          >
                            <FileIcon className="h-4 w-4 shrink-0 text-secondary" />
                            <Text size="2xs">{f.name}</Text>
                          </div>
                        ))}
                      </div>
                    )}
                  {isEditingThis ? (
                    <div className="flex flex-col gap-2">
                      <textarea
                        value={editingText}
                        onChange={(e) => {
                          onEditingTextChange(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            onSubmitEdit();
                          } else if (e.key === "Escape") {
                            onCancelEdit();
                          }
                        }}
                        // opened by an explicit user click (not on page load)
                        autoFocus
                        rows={Math.min(
                          8,
                          editingText.split("\n").length + 1,
                        )}
                        className="w-full resize-none rounded-[9px] border border-line-strong bg-surface px-2.5 py-2 text-sm outline-none focus:border-brand"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          label="Annuler"
                          variant="ghost"
                          size="sm"
                          onClick={onCancelEdit}
                        />
                        <Button
                          label="Renvoyer"
                          variant="primary"
                          size="sm"
                          isDisabled={!editingText.trim()}
                          onClick={() => {
                            onSubmitEdit();
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap break-words">{group.msg.text}</div>
                  )}
                </ChatMessageBubble>
              </ChatMessage>
            );
          }

          if (group.type === "system") {
            return (
              <ChatSystemMessage
                key={gi}
                className="animate-fade-in"
              >
                {group.msg.kind === "error" ? (
                  <span className="text-error">
                    {group.msg.text}
                  </span>
                ) : (
                  group.msg.text
                )}
              </ChatSystemMessage>
            );
          }

          const blocks = toBlocks(group.items);
          const generatedImages = group.items.flatMap((item) =>
            item.kind === "assistant" ? item.images ?? [] : [],
          );
          const lastItem = group.items[group.items.length - 1];
          // groupMessages() never creates an "assistant" group with an
          // empty items array (always at least one initial push) - this
          // is just a TypeScript guard (noUncheckedIndexedAccess).
          if (!lastItem)
            throw new Error("groupe assistant sans element");
          const lastIsText = lastItem.kind === "assistant";
          // the model that actually answered in this group (not
          // necessarily the one currently selected in settings, which
          // may have changed since) - undefined for history saved before
          // this field was added, the avatar then falls back
          // to initials.
          // A response may contain several assistant fragments
          // around tool calls. Older saved conversations did
          // not record `model` on those intermediate fragments,
          // while the final fragment does have it. Pick any
          // known model in the group (from the end, which is
          // normally the final answer) instead of letting one
          // missing value turn the avatar back into Triton.
          const groupModel = assistantGroupModel(group.items);
          const messageAvatar = modelAvatar(groupModel ?? null);

          return (
            <ChatMessage
              key={gi}
              sender="assistant"
              className="animate-fade-in"
              avatar={
                <Avatar
                  name={messageAvatar.name}
                  src={messageAvatar.logo}
                  size={32}
                  // belt-and-suspenders on top of `size`: last time,
                  // the image (1024x1024 at the source) ended up
                  // rendering at its native size instead of being
                  // constrained to the requested one, overflowing the
                  // whole thread horizontally (no way to scroll it
                  // back). Fixed w-/h- + overflow-hidden on this same
                  // element force a hard cap regardless of the
                  // Avatar component's internal sizing.
                  className="h-7 w-7 shrink-0 overflow-hidden rounded-lg"
                />
              }
              name="Triton"
            >
              {generatedImages.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-3">
                  {generatedImages.map((src, imageIndex) => (
                    <button
                      type="button"
                      key={`${src.slice(0, 48)}-${imageIndex}`}
                      className="block overflow-hidden rounded-xl border border-line bg-surface"
                      title="Agrandir l’image"
                      onClick={() => {
                        onPreviewImage(src);
                      }}
                    >
                      <img
                        src={src}
                        alt="Image générée"
                        className="max-h-[32rem] max-w-full object-contain"
                      />
                    </button>
                  ))}
                </div>
              )}
              {blocks.map((block, bi) => {
                // a standalone show_map/show_link_preview (not
                // grouped with other tool calls, see toBlocks)
                // renders as a card rather than a collapsible
                // tool-call line - everything else (including
                // these two tools when grouped with others)
                // keeps the generic rendering below.
                const soleToolCall =
                  block.kind === "tools" &&
                  block.items.length === 1
                    ? block.items[0]
                    : undefined;
                const richCard = soleToolCall
                  ? richCardFromToolCall(
                      soleToolCall.tool,
                      soleToolCall.args,
                    )
                  : null;
                if (richCard) {
                  return <RichCard key={bi} card={richCard} />;
                }
                const blockScene =
                  block.kind === "tools" && onOpenFormaScene
                    ? latestFormaScene(block.items)
                    : null;
                return block.kind === "tools" ? (
                  <div key={bi} className="flex flex-col gap-2">
                    <ChatToolCalls
                      className="animate-fade-in rounded-xl border border-line bg-surface px-3 py-1"
                      defaultIsExpanded
                      calls={block.items.map((t) => {
                        const isSubtask =
                          t.subtaskToolCalls !== undefined;
                        const status =
                          t.status ?? toolCallStatus(t.result);
                        const callCount =
                          t.subtaskToolCalls?.length ?? 0;
                        return {
                          name: t.tool,
                          status,
                          node:
                            isSubtask &&
                            typeof t.args.model === "string"
                              ? t.args.model
                              : t.tool === "web_search"
                                ? webSearchSource(t.result)
                                : undefined,
                          target: isSubtask
                            ? t.subtaskDescription
                            : t.tool === "edit_file"
                              ? editFileTarget(t.args)
                              : formatArgs(t.args),
                          stats:
                            isSubtask &&
                            status === "running" &&
                            callCount > 0
                              ? `${callCount} outil${callCount > 1 ? "s" : ""}`
                              : undefined,
                          ...(isSubtask ? {} : toolDiffStats(t)),
                          resultDetail: isSubtask
                            ? multiAgentSubtaskDetail(t)
                            : toolResultDetail(t, { onOpenFormaScene, formaSessionId, onPreviewImage }),
                        };
                      })}
                    />
                    {blockScene && onOpenFormaScene && (
                      <div>
                        <Button
                          label={`Voir la scène 3D · ${blockScene.title}`}
                          icon={<CubeIcon />}
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            onOpenFormaScene(blockScene.sceneId);
                          }}
                        />
                      </div>
                    )}
                  </div>
                ) : block.msg.text ? (
                  <ChatMessageBubble
                    key={bi}
                    variant="ghost"
                    width="100%"
                    className="animate-fade-in"
                  >
                    <Markdown>{block.msg.text}</Markdown>
                  </ChatMessageBubble>
                ) : null;
              })}
              <ChatMessageMetadata
                timestamp={
                  <Timestamp
                    value={lastItem.time / 1000}
                    format="time"
                  />
                }
                footer={
                  lastIsText && lastItem.text ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => {
                          onCopy(lastItem.text, gi);
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-ink-tertiary hover:bg-raised hover:text-primary"
                        title="Copier"
                        aria-label="Copier"
                      >
                        {copiedIndex === gi ? (
                          <CheckIcon className="h-3.5 w-3.5" />
                        ) : (
                          <CopyIcon className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {/* regenerating only makes sense on the very
                    last response - regenerating an older one
                    would overwrite everything after it, not
                    just that response */}
                      {gi === groups.length - 1 && !sending && (
                        <button
                          onClick={() => {
                            const userMsg = userMessageAtTurn(
                              messages,
                              group.precedingTurnIndex,
                            );
                            if (userMsg) {
                              onRegenerate(
                                group.precedingTurnIndex,
                                userMsg,
                              );
                            }
                          }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-ink-tertiary hover:bg-raised hover:text-primary"
                          title="Regenerer"
                          aria-label="Regenerer"
                        >
                          <RefreshIcon className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ) : undefined
                }
              />
            </ChatMessage>
          );
        });
      })()}

      {showTypingPlaceholder && (
        <ChatMessage
          sender="assistant"
          className="animate-fade-in"
          avatar={
            <Avatar
              name={modelAvatar(inFlightModel).name}
              src={modelAvatar(inFlightModel).logo}
              size={32}
              className="h-7 w-7 shrink-0 overflow-hidden rounded-lg"
            />
          }
          name="Triton"
        >
          <ChatMessageBubble variant="ghost" width="100%">
            <Spinner
              size="sm"
              shade="subtle"
              aria-label="Triton réfléchit"
            />
          </ChatMessageBubble>
        </ChatMessage>
      )}

      {confirmation}
    </ChatMessageList>
  );
}
