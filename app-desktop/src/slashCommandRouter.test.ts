import { describe, expect, it, vi } from "vitest";
import { routeSlashCommand, type SlashCommandHandlers } from "./slashCommandRouter";

function makeHandlers(): SlashCommandHandlers {
  return {
    openComparison: vi.fn(),
    dispatchMultiAgent: vi.fn(() => Promise.resolve()),
    handleCostCommand: vi.fn(() => Promise.resolve()),
    handleModelCommand: vi.fn(() => Promise.resolve()),
    handleUndoCommand: vi.fn(() => Promise.resolve()),
    handleRememberCommand: vi.fn(() => Promise.resolve()),
    handleCompactCommand: vi.fn(() => Promise.resolve()),
    handleYoloCommand: vi.fn(() => Promise.resolve()),
  };
}

describe("routeSlashCommand", () => {
  it("returns null for a plain message", () => {
    const handlers = makeHandlers();
    expect(routeSlashCommand("hello", handlers)).toBeNull();
    expect(handlers.handleCostCommand).not.toHaveBeenCalled();
  });

  it("opens a comparison with the trimmed prompt", async () => {
    const handlers = makeHandlers();
    await expect(routeSlashCommand("/compare   write a poem ", handlers)).resolves.toBeUndefined();
    expect(handlers.openComparison).toHaveBeenCalledWith("write a poem");
  });

  it("consumes an empty /compare without opening a comparison", async () => {
    const handlers = makeHandlers();
    await expect(routeSlashCommand("/COMPARE  ", handlers)).resolves.toBeUndefined();
    expect(handlers.openComparison).not.toHaveBeenCalled();
  });

  it("matches prefixes case-insensitively and passes the raw text", async () => {
    const handlers = makeHandlers();
    await routeSlashCommand("/Multi-Agents build it", handlers);
    await routeSlashCommand("/MODEL gpt-5", handlers);
    await routeSlashCommand("/Remember session hi", handlers);
    expect(handlers.dispatchMultiAgent).toHaveBeenCalledWith("/Multi-Agents build it");
    expect(handlers.handleModelCommand).toHaveBeenCalledWith("/MODEL gpt-5");
    expect(handlers.handleRememberCommand).toHaveBeenCalledWith("/Remember session hi");
  });

  it("requires an exact match for argument-less commands", async () => {
    const handlers = makeHandlers();
    await expect(routeSlashCommand("/cost", handlers)).resolves.toBeUndefined();
    await expect(routeSlashCommand("/undo", handlers)).resolves.toBeUndefined();
    await expect(routeSlashCommand("/compact", handlers)).resolves.toBeUndefined();
    await expect(routeSlashCommand("/yolo", handlers)).resolves.toBeUndefined();
    expect(routeSlashCommand("/COST", handlers)).toBeNull();
    expect(routeSlashCommand("/yolo now", handlers)).toBeNull();
    expect(handlers.handleCostCommand).toHaveBeenCalledTimes(1);
    expect(handlers.handleUndoCommand).toHaveBeenCalledTimes(1);
    expect(handlers.handleCompactCommand).toHaveBeenCalledTimes(1);
    expect(handlers.handleYoloCommand).toHaveBeenCalledTimes(1);
  });
});
