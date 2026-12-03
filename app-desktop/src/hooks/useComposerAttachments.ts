import { useState, type Dispatch, type SetStateAction } from "react";
import { type PendingAttachment } from "../chatCommands";
import { type ChatMsg } from "../chatMessages";
import {
  classifyAttachmentFile,
  type PendingTextAttachment,
} from "../composerAttachments";

interface UseComposerAttachmentsOptions {
  imageMode: boolean;
  supportsImages: boolean;
  supportsFiles: boolean;
  setMessages: Dispatch<SetStateAction<ChatMsg[]>>;
}

export function useComposerAttachments({
  imageMode,
  supportsImages,
  supportsFiles,
  setMessages,
}: UseComposerAttachmentsOptions) {
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachment[]
  >([]);
  const [pendingTextAttachments, setPendingTextAttachments] = useState<
    PendingTextAttachment[]
  >([]);
  // counter rather than a plain boolean: dragenter/dragleave also fire when
  // hovering children (the message list, the composer...), so a plain
  // "enter = true / leave = false" flickers every time a child boundary is
  // crossed within the drop zone itself. The counter only drops back to 0
  // (hides the overlay) once truly out of all nested children.
  const [dragDepth, setDragDepth] = useState(0);

  function handleFilesSelected(fileList: FileList | null) {
    if (!fileList) return;
    for (const file of Array.from(fileList)) {
      const decision = classifyAttachmentFile(file, {
        imageMode,
        supportsImages,
        supportsFiles,
      });
      if (decision.kind === "skip") continue;
      if (decision.kind === "error") {
        setMessages((prev) => [
          ...prev,
          { kind: "error", text: decision.text, time: Date.now() },
        ]);
        continue;
      }
      if (decision.kind === "text") {
        void file.text().then((content) => {
          setPendingTextAttachments((prev) => [
            ...prev,
            { name: file.name, content },
          ]);
        });
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result;
        if (typeof dataUrl !== "string") return;
        setPendingAttachments((prev) => [
          ...prev,
          { name: file.name, dataUrl },
        ]);
      };
      reader.readAsDataURL(file);
    }
  }

  /** Paste an image (e.g. a screenshot) from the clipboard: e.clipboardData.files
   * is already a native FileList, exactly what handleFilesSelected expects
   * (same path as the file picker and drag-and-drop) - just pass it through.
   * Leaves default behavior alone when nothing pasted is a file (pasting
   * plain text into the composer must stay intact). */
  function handlePaste(e: React.ClipboardEvent) {
    if (e.clipboardData.files.length === 0) return;
    e.preventDefault();
    handleFilesSelected(e.clipboardData.files);
  }

  function removeAttachment(index: number) {
    setPendingAttachments((prev) => prev.filter((_, i) => i !== index));
  }

  function removeTextAttachment(index: number) {
    setPendingTextAttachments((prev) => prev.filter((_, i) => i !== index));
  }

  function clearAttachments() {
    setPendingAttachments([]);
    setPendingTextAttachments([]);
  }

  const dropZoneHandlers = {
    onPaste: handlePaste,
    onDragEnter: (e: React.DragEvent) => {
      e.preventDefault();
      setDragDepth((d) => d + 1);
    },
    onDragLeave: (e: React.DragEvent) => {
      e.preventDefault();
      setDragDepth((d) => Math.max(0, d - 1));
    },
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragDepth(0);
      handleFilesSelected(e.dataTransfer.files);
    },
  };

  return {
    pendingAttachments,
    setPendingAttachments,
    pendingTextAttachments,
    isDragging: dragDepth > 0,
    dropZoneHandlers,
    handleFilesSelected,
    removeAttachment,
    removeTextAttachment,
    clearAttachments,
  };
}
