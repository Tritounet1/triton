import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
} from "@astryxdesign/core/Chat";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { useRef, useState, type CSSProperties } from "react";
import { type PendingAttachment } from "./chatCommands";
import { isPdfDataUrl } from "./chatMessages";
import {
  attachmentAccept,
  attachmentLabel,
  type PendingTextAttachment,
} from "./composerAttachments";
import { composerTriggers } from "./composerTriggers";
import { useIsMobile } from "./hooks/useIsMobile";
import { type ChatModelInfo, type ImageModelInfo } from "./hooks/useModelSettings";
import { ChevronRightIcon, FileIcon, ImageIcon, PinIcon, PlusIcon, XIcon } from "./icons";
import { modelAvatar } from "./modelFamilies";
import { ModelPickerDialog } from "./ModelPickerDialog";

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
  defaultChatModel: string | null;
  modelsCatalog: ChatModelInfo[];
  conversationChatModel: string | null;
  onConversationChatModelChange: (model: string | null) => void;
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
  defaultChatModel,
  modelsCatalog,
  conversationChatModel,
  onConversationChatModelChange,
  imageModel,
  imageModelsCatalog,
  oneShotImageModel,
  onOneShotImageModelChange,
}: ChatComposerBarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const attachAccept = attachmentAccept(supportsImages, supportsFiles);
  const attachLabel = attachmentLabel(supportsImages, supportsFiles);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const pickerValue = imageMode ? oneShotImageModel : conversationChatModel;
  const pickerDefault = imageMode ? imageModel : defaultChatModel;
  const pickerCatalog: { id: string; name: string }[] = imageMode ? imageModelsCatalog : modelsCatalog;
  const pickerCurrent = pickerValue ?? pickerDefault;
  const pickerLabel = pickerCurrent
    ? (pickerCatalog.find((model) => model.id === pickerCurrent)?.name ?? pickerCurrent)
    : "—";
  const pickerAvatar = modelAvatar(pickerCurrent);

  return (
    <ChatComposer
      value={input}
      onChange={onInputChange}
      onSubmit={onSubmit}
      onStop={onStop}
      isStopShown={sending}
      placeholder={imageMode ? "Décrire l’image à générer…" : isMobile ? "Écris à Triton…" : "Écris à Triton… (/ pour les commandes)"}
      // sending is deliberately NOT here: isDisabled greys the
      // whole composer out (opacity 0.6) and makes its input
      // non-editable (contentEditable=false) - there's no
      // reason typing ahead while a response streams should be
      // blocked. Actually sending a new message meanwhile is
      // still guarded inside sendMessage itself. A
      // confirmation prompt is different: genuinely blocking,
      // has to be resolved first.
      isDisabled={isDisabled}
      elevation="none"
      className={isMobile ? "rounded-[20px] shadow-composer" : "rounded-2xl shadow-composer"}
      input={<ChatComposerInput triggers={composerTriggers} />}
      style={
        { "--_chat-composer-padding": isMobile ? "12px" : "16px", "--_chat-composer-radius": isMobile ? "20px" : "16px" } as CSSProperties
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
          <button
            type="button"
            aria-label={imageMode ? "Modèle image pour cette génération" : "Modèle chat pour cette conversation"}
            title={
              !imageMode && conversationChatModel
                ? `${conversationChatModel} · modèle fixé pour cette conversation`
                : (pickerValue ?? pickerDefault ?? undefined)
            }
            className="flex h-[34px] min-w-0 max-w-[9.5rem] items-center sm:h-[30px] sm:max-w-56 gap-1.5 rounded-lg border border-transparent px-2 font-mono text-xs text-ink-secondary outline-none hover:bg-raised focus-visible:border-brand"
            onClick={(event) => {
              event.stopPropagation();
              setIsPickerOpen(true);
            }}
          >
            <Avatar name={pickerAvatar.name} src={pickerAvatar.logo} size={16} tooltip={false} />
            <span className="truncate">{pickerLabel}</span>
            {!imageMode && conversationChatModel && (
              <PinIcon filled className="h-3 w-3 shrink-0 text-brand-text" />
            )}
            <ChevronRightIcon className="h-3 w-3 shrink-0 rotate-90" />
          </button>
          <ModelPickerDialog
            isOpen={isPickerOpen}
            onClose={() => {
              setIsPickerOpen(false);
            }}
            title={imageMode ? "Modèle image" : "Modèle de la conversation"}
            subtitle={
              imageMode
                ? "S’applique à la prochaine génération d’image uniquement."
                : "Reste actif pour toute cette conversation, jusqu’à ce que tu en choisisses un autre."
            }
            defaultLabel={imageMode ? `Par défaut : ${imageModel ?? "—"}` : `Par défaut : ${defaultChatModel ?? "—"}`}
            defaultModel={pickerDefault}
            models={imageMode ? imageModelsCatalog : modelsCatalog}
            selected={pickerValue}
            onSelect={(model) => {
              if (imageMode) onOneShotImageModelChange(model);
              else onConversationChatModelChange(model);
            }}
          />
          {imageMode && (
            <Badge variant="warning" label={oneShotImageModel ? "Modèle temporaire" : "Image"} />
          )}
        </>
      }
    />
  );
}
