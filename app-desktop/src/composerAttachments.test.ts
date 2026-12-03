import { describe, expect, it } from "vitest";
import {
  attachmentAccept,
  attachmentLabel,
  attachmentsFromUserMessage,
  buildOutgoingText,
  classifyAttachmentFile,
  isTextAttachmentFile,
  MAX_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  splitAttachments,
} from "./composerAttachments";

const chatOptions = { imageMode: false, supportsImages: true, supportsFiles: true };

describe("isTextAttachmentFile", () => {
  it("accepts text mime types and known extensions", () => {
    expect(isTextAttachmentFile({ name: "a.bin", type: "text/plain" })).toBe(true);
    expect(isTextAttachmentFile({ name: "NOTES.MD", type: "" })).toBe(true);
    expect(isTextAttachmentFile({ name: "conf.yml", type: "application/octet-stream" })).toBe(true);
    expect(isTextAttachmentFile({ name: "pic.png", type: "image/png" })).toBe(false);
  });
});

describe("classifyAttachmentFile", () => {
  it("rejects text files in image mode", () => {
    expect(
      classifyAttachmentFile({ name: "a.txt", type: "text/plain", size: 1 }, { ...chatOptions, imageMode: true }),
    ).toEqual({
      kind: "error",
      text: "La génération d’images accepte uniquement des images de référence.",
    });
  });

  it("rejects text files over the text limit", () => {
    const decision = classifyAttachmentFile(
      { name: "big.log", type: "", size: MAX_TEXT_ATTACHMENT_BYTES + 1 },
      chatOptions,
    );
    expect(decision).toEqual({
      kind: "error",
      text: "« big.log » dépasse la limite de 200 Ko pour un fichier texte, ignorée.",
    });
  });

  it("accepts small text files", () => {
    expect(classifyAttachmentFile({ name: "a.csv", type: "", size: 10 }, chatOptions)).toEqual({ kind: "text" });
  });

  it("skips unsupported types and capabilities", () => {
    const noSupport = { imageMode: false, supportsImages: false, supportsFiles: false };
    expect(classifyAttachmentFile({ name: "a.png", type: "image/png", size: 1 }, noSupport)).toEqual({ kind: "skip" });
    expect(classifyAttachmentFile({ name: "a.pdf", type: "application/pdf", size: 1 }, noSupport)).toEqual({ kind: "skip" });
    expect(classifyAttachmentFile({ name: "a.zip", type: "application/zip", size: 1 }, chatOptions)).toEqual({ kind: "skip" });
  });

  it("allows images in image mode even without vision support, but never PDFs", () => {
    const imageMode = { imageMode: true, supportsImages: false, supportsFiles: true };
    expect(classifyAttachmentFile({ name: "a.png", type: "image/png", size: 1 }, imageMode)).toEqual({ kind: "binary" });
    expect(classifyAttachmentFile({ name: "a.pdf", type: "application/pdf", size: 1 }, imageMode)).toEqual({ kind: "skip" });
  });

  it("rejects binary files over the attachment limit", () => {
    expect(
      classifyAttachmentFile({ name: "a.pdf", type: "application/pdf", size: MAX_ATTACHMENT_BYTES + 1 }, chatOptions),
    ).toEqual({ kind: "error", text: "« a.pdf » dépasse la limite de 8 Mo, ignorée." });
  });
});

describe("buildOutgoingText", () => {
  it("returns the text alone without text attachments", () => {
    expect(buildOutgoingText("hi", [])).toBe("hi");
  });

  it("appends fenced text attachments and drops empty text", () => {
    expect(buildOutgoingText("", [{ name: "a.txt", content: "x" }])).toBe("--- a.txt ---\n```\nx\n```");
    expect(buildOutgoingText("see", [{ name: "a.txt", content: "x" }])).toBe("see\n\n--- a.txt ---\n```\nx\n```");
  });
});

describe("splitAttachments", () => {
  it("separates images from PDFs", () => {
    const pdf = { name: "doc.pdf", dataUrl: "data:application/pdf;base64,x" };
    const image = { name: "a.png", dataUrl: "data:image/png;base64,y" };
    expect(splitAttachments([image, pdf])).toEqual({ images: [image.dataUrl], files: [pdf] });
  });
});

describe("attachmentsFromUserMessage", () => {
  it("rebuilds attachments from a sent user message", () => {
    expect(
      attachmentsFromUserMessage({
        kind: "user",
        text: "t",
        time: 0,
        images: ["data:image/png;base64,y"],
        files: [{ name: "doc.pdf", dataUrl: "data:application/pdf;base64,x" }],
      }),
    ).toEqual([
      { name: "", dataUrl: "data:image/png;base64,y" },
      { name: "doc.pdf", dataUrl: "data:application/pdf;base64,x" },
    ]);
    expect(attachmentsFromUserMessage({ kind: "user", text: "t", time: 0 })).toEqual([]);
  });
});

describe("attachmentAccept / attachmentLabel", () => {
  it("reflects model capabilities", () => {
    const text = ".txt,.md,.markdown,.csv,.json,.log,.yaml,.yml";
    expect(attachmentAccept(true, true)).toBe(`image/*,application/pdf,${text}`);
    expect(attachmentAccept(false, false)).toBe(text);
    expect(attachmentLabel(true, true)).toBe("Joindre une image, un PDF ou un fichier texte");
    expect(attachmentLabel(true, false)).toBe("Joindre une image ou un fichier texte");
    expect(attachmentLabel(false, true)).toBe("Joindre un PDF ou un fichier texte");
    expect(attachmentLabel(false, false)).toBe("Joindre un fichier texte");
  });
});
