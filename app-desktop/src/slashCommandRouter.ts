import {
  COMPACT_COMMAND,
  COMPARE_COMMAND,
  COST_COMMAND,
  MODEL_COMMAND_PREFIX,
  MULTI_AGENT_PREFIX,
  REMEMBER_PREFIX,
  UNDO_COMMAND,
  YOLO_COMMAND,
} from "./chatCommands";

export interface SlashCommandHandlers {
  openComparison: (prompt: string) => void;
  dispatchMultiAgent: (text: string) => Promise<void>;
  handleCostCommand: () => Promise<void>;
  handleModelCommand: (text: string) => Promise<void>;
  handleUndoCommand: () => Promise<void>;
  handleRememberCommand: (text: string) => Promise<void>;
  handleCompactCommand: () => Promise<void>;
  handleYoloCommand: () => Promise<void>;
}

export function routeSlashCommand(
  text: string,
  handlers: SlashCommandHandlers,
): Promise<void> | null {
  const lower = text.toLowerCase();
  if (lower.startsWith(COMPARE_COMMAND)) {
    const prompt = text.slice(COMPARE_COMMAND.length).trim();
    if (prompt) handlers.openComparison(prompt);
    return Promise.resolve();
  }
  if (lower.startsWith(MULTI_AGENT_PREFIX)) {
    return handlers.dispatchMultiAgent(text);
  }
  if (text === COST_COMMAND) {
    return handlers.handleCostCommand();
  }
  if (lower.startsWith(MODEL_COMMAND_PREFIX)) {
    return handlers.handleModelCommand(text);
  }
  if (text === UNDO_COMMAND) {
    return handlers.handleUndoCommand();
  }
  if (lower.startsWith(REMEMBER_PREFIX)) {
    return handlers.handleRememberCommand(text);
  }
  if (text === COMPACT_COMMAND) {
    return handlers.handleCompactCommand();
  }
  if (text === YOLO_COMMAND) {
    return handlers.handleYoloCommand();
  }
  return null;
}
