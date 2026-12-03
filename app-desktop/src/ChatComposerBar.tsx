import { Badge } from "@astryxdesign/core/Badge";
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
} from "@astryxdesign/core/Chat";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { useRef, type CSSProperties } from "react";
import { type PendingAttachment } from "./chatCommands";
import { isPdfDataUrl } from "./chatMessages";
import {
  attachmentAccept,
  attachmentLabel,
  type PendingTextAttachment,
} from "./composerAttachments";
import { composerTriggers } from "./composerTriggers";
import { type ChatModelInfo, type ImageModelInfo } from "./hooks/useModelSettings";
import { FileIcon, ImageIcon, PlusIcon, XIcon } from "./icons";

interface ChatComposerBarProps {
  input: string;
  onInputChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onStop: () => void;
  sending: boolean;
  isDisabled: boolean;
  imageMode: boolean;
  onToggleImageMode: () => void;
  pendingAttachments: PendingAttachment[];
  pendingTextAttachments: PendingTextAttachment[];
  onRemoveAttachment: (index: number) => void;
  onRemoveTextAttachment: (index: number) => void;
  onFilesSelected: (files: FileList | null) => void;
  supportsImages: boolean;
  supportsFiles: boolean;
  effectiveModel: string | null;
  modelsCatalog: ChatModelInfo[];
  oneShotChatModel: string | null;
  onOneShotChatModelChange: (model: string | null) => void;
  imageModel: string | null;
  imageModelsCatalog: ImageModelInfo[];
  oneShotImageModel: string | null;
  onOneShotImageModelChange: (model: string | null) => void;
}

export function ChatComposerBar({
  input,
  onInputChange,
  onSubmit,
  onStop,
  sending,
  isDisabled,
  imageMode,
  onToggleImageMode,
  pendingAttachments,
  pendingTextAttachments,
  onRemoveAttachment,
  onRemoveTextAttachment,
  onFilesSelected,
  supportsImages,
  supportsFiles,
  effectiveModel,
  modelsCatalog,
  oneShotChatModel,
  onOneShotChatModelChange,
  imageModel,
  imageModelsCatalog,
  oneShotImageModel,
  onOneShotImageModelChange,
}: ChatComposerBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachAccept = attachmentAccept(supportsImages, supportsFiles);
  const attachLabel = attachmentLabel(supportsImages, supportsFiles);

  return (
    <ChatComposer
      value={input}
      onChange={onInputChange}
      onSubmit={onSubmit}
      onStop={onStop}
      isStopShown={sending}
      placeholder={imageMode ? "Décrire l’image à générer…" : "Écris à Triton… (/ pour les commandes)"}
      // sending is deliberately NOT here: isDisabled greys the
      // whole composer out (opacity 0.6) and makes its input
      // non-editable (contentEditable=false) - there's no
      // reason typing ahead while a response streams should be
      // blocked. Actually sending a new message meanwhile is
      // still guarded inside sendMessage itself. A
      // confirmation prompt is different: genuinely blocking,
      // has to be resolved first.
      isDisabled={isDisabled}
      elevation="low"
      className="border border-line-strong bg-surface shadow-composer"
      input={<ChatComposerInput triggers={composerTriggers} />}
      style={
        { "--_chat-composer-padding": "16px", "--_chat-composer-radius": "16px" } as CSSProperties
      }
      drawer={
        pendingAttachments.length > 0 ||
        pendingTextAttachments.length > 0 ? (
          <ChatComposerDrawer
            count={
              pendingAttachments.length +
              pendingTextAttachments.length
            }
            label="pièce(s) jointe(s)"
          >
            <div className="flex flex-wrap gap-2.5 pt-1">
              {pendingAttachments.map((a, i) =>
                isPdfDataUrl(a.dataUrl) ? (
                  <div
                    key={`${a.name}-${i}`}
                    className="relative flex h-16 w-32 items-center gap-1.5 rounded-[10px] border border-line bg-surface px-2.5"
                  >
                    <FileIcon className="h-4 w-4 shrink-0 text-ink-secondary" />
                    <Text
                      size="2xs"
                      className="min-w-0 truncate"
                    >
                      {a.name}
                    </Text>
                    <IconButton
                      label="Retirer"
                      icon={<XIcon className="h-3 w-3" />}
                      variant="primary"
                      size="sm"
                      className="absolute -right-1.5 -top-1.5 h-5 w-5 min-w-0 rounded-full p-0"
                      onClick={() => {
                        onRemoveAttachment(i);
                      }}
                    />
                  </div>
                ) : (
                  <div
                    key={`${a.name}-${i}`}
                    className="relative"
                  >
                    <img
                      src={a.dataUrl}
                      alt={a.name}
                      className="h-16 w-16 rounded-[10px] border border-line object-cover"
                    />
                    <IconButton
                      label="Retirer"
                      icon={<XIcon className="h-3 w-3" />}
                      variant="primary"
                      size="sm"
                      className="absolute -right-1.5 -top-1.5 h-5 w-5 min-w-0 rounded-full p-0"
                      onClick={() => {
                        onRemoveAttachment(i);
                      }}
                    />
                  </div>
                ),
              )}
              {pendingTextAttachments.map((a, i) => (
                <div
                  key={`${a.name}-${i}`}
                  className="relative flex h-16 w-32 items-center gap-1.5 rounded-[10px] border border-line bg-surface px-2.5"
                >
                  <FileIcon className="h-4 w-4 shrink-0 text-ink-secondary" />
                  <Text size="2xs" className="min-w-0 truncate">
                    {a.name}
                  </Text>
                  <IconButton
                    label="Retirer"
                    icon={<XIcon className="h-3 w-3" />}
                    variant="primary"
                    size="sm"
                    className="absolute -right-1.5 -top-1.5 h-5 w-5 min-w-0 rounded-full p-0"
                    onClick={() => {
                      onRemoveTextAttachment(i);
                    }}
                  />
                </div>
              ))}
            </div>
          </ChatComposerDrawer>
        ) : undefined
      }
      footerActions={
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept={imageMode ? "image/*" : attachAccept}
            multiple
            className="hidden"
            onChange={(e) => {
              onFilesSelected(e.target.files);
              e.target.value = "";
            }}
          />
          <IconButton
            label={imageMode ? "Ajouter une image de référence" : attachLabel}
            icon={<PlusIcon />}
            variant="ghost"
            size="sm"
            isDisabled={!imageMode && !supportsImages && !supportsFiles}
            onClick={() => {
              fileInputRef.current?.click();
            }}
          />
          <IconButton
            label={imageMode ? "Revenir au chat" : "Générer une image"}
            icon={<ImageIcon />}
            variant={imageMode ? "primary" : "ghost"}
            size="sm"
            isDisabled={
              pendingTextAttachments.length > 0 ||
              pendingAttachments.some((attachment) => isPdfDataUrl(attachment.dataUrl))
            }
            onClick={() => {
              onToggleImageMode();
            }}
          />
        </>
      }
      sendActions={
        <>
          <select
            key={imageMode ? `image-${imageModel}` : `chat-${effectiveModel}`}
            aria-label={imageMode ? "Modèle image pour cette génération" : "Modèle chat pour ce message"}
            value={imageMode ? (oneShotImageModel ?? "") : (oneShotChatModel ?? "")}
            className="h-[30px] max-w-56 rounded-lg border border-transparent bg-transparent px-2 font-mono text-xs text-ink-secondary outline-none hover:bg-raised focus:border-brand"
            onClick={(event) => {
              event.stopPropagation();
            }}
            onChange={(event) => {
              if (imageMode) onOneShotImageModelChange(event.target.value || null);
              else onOneShotChatModelChange(event.target.value || null);
            }}
          >
            {imageMode ? (
              <>
                <option value="">Par défaut : {imageModel ?? "—"}</option>
                {imageModelsCatalog.map((model) => (
                  <option key={model.id} value={model.id}>{model.name}</option>
                ))}
              </>
            ) : (
              <>
                <option value="">Conversation : {effectiveModel ?? "—"}</option>
                {modelsCatalog.map((model) => (
                  <option key={model.id} value={model.id}>{model.name}</option>
                ))}
              </>
            )}
          </select>
          {(imageMode || oneShotChatModel) && (
            <Badge
              variant={imageMode ? "warning" : "neutral"}
              label={
                imageMode
                  ? oneShotImageModel
                    ? "Modèle temporaire"
                    : "Image"
                  : "Modèle temporaire"
              }
            />
          )}
        </>
      }
    />
  );
}
