import { isPdfDataUrl, type ChatMsg } from "./chatMessages";
import { type PendingAttachment } from "./chatCommands";

// must match MAX_ATTACHMENT_BYTES on the server (server.py).
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
// text files are inlined into the message text (not sent as a binary
// attachment, see PendingTextAttachment below), so a much lower limit
// than images/PDFs applies.
export const MAX_TEXT_ATTACHMENT_BYTES = 200 * 1024;
export const TEXT_ATTACHMENT_EXTENSIONS = [
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".log",
  ".yaml",
  ".yml",
];

/** Text file pending send - unlike PendingAttachment (image/PDF), never
 * sent as a binary attachment: its content is inlined into the message
 * text at send time (see sendMessage), so any model can read it without
 * needing vision/file support. */
export interface PendingTextAttachment {
  name: string;
  content: string;
}

export type AttachmentFileDecision =
  | { kind: "text" }
  | { kind: "binary" }
  | { kind: "skip" }
  | { kind: "error"; text: string };

interface AttachmentFileInfo {
  name: string;
  type: string;
  size: number;
}

export function isTextAttachmentFile(file: Pick<AttachmentFileInfo, "name" | "type">): boolean {
  if (file.type.startsWith("text/")) return true;
  const lower = file.name.toLowerCase();
  return TEXT_ATTACHMENT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function classifyAttachmentFile(
  file: AttachmentFileInfo,
  options: { imageMode: boolean; supportsImages: boolean; supportsFiles: boolean },
): AttachmentFileDecision {
  const { imageMode, supportsImages, supportsFiles } = options;
  if (isTextAttachmentFile(file)) {
    if (imageMode) {
      return {
        kind: "error",
        text: "La génération d’images accepte uniquement des images de référence.",
      };
    }
    if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
      return {
        kind: "error",
        text: `« ${file.name} » dépasse la limite de ${MAX_TEXT_ATTACHMENT_BYTES / 1024} Ko pour un fichier texte, ignorée.`,
      };
    }
    return { kind: "text" };
  }

  const isImage = file.type.startsWith("image/");
  const isPdf = file.type === "application/pdf";
  if (
    (isImage && !imageMode && !supportsImages) ||
    (isPdf && (imageMode || !supportsFiles)) ||
    (!isImage && !isPdf)
  ) {
    return { kind: "skip" };
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      kind: "error",
      text: `« ${file.name} » dépasse la limite de 8 Mo, ignorée.`,
    };
  }
  return { kind: "binary" };
}

export function buildOutgoingText(
  text: string,
  textAttachments: PendingTextAttachment[],
): string {
  return [
    text,
    ...textAttachments.map(
      (a) => `--- ${a.name} ---\n\`\`\`\n${a.content}\n\`\`\``,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function splitAttachments(attachments: PendingAttachment[]): {
  images: string[];
  files: PendingAttachment[];
} {
  return {
    images: attachments
      .filter((a) => !isPdfDataUrl(a.dataUrl))
      .map((a) => a.dataUrl),
    files: attachments.filter((a) => isPdfDataUrl(a.dataUrl)),
  };
}

export function attachmentsFromUserMessage(
  msg: Extract<ChatMsg, { kind: "user" }>,
): PendingAttachment[] {
  return [
    ...(msg.images ?? []).map((dataUrl) => ({ name: "", dataUrl })),
    ...(msg.files ?? []).map((f) => ({ name: f.name, dataUrl: f.dataUrl })),
  ];
}

export function attachmentAccept(supportsImages: boolean, supportsFiles: boolean): string {
  return [
    supportsImages ? "image/*" : null,
    supportsFiles ? "application/pdf" : null,
    TEXT_ATTACHMENT_EXTENSIONS.join(","),
  ]
    .filter((x): x is string => x !== null)
    .join(",");
}

export function attachmentLabel(supportsImages: boolean, supportsFiles: boolean): string {
  return supportsImages && supportsFiles
    ? "Joindre une image, un PDF ou un fichier texte"
    : supportsImages
      ? "Joindre une image ou un fichier texte"
      : supportsFiles
        ? "Joindre un PDF ou un fichier texte"
        : "Joindre un fichier texte";
}
