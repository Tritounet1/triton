import { describe, expect, it } from "vitest";
import { groupPickableModels } from "./modelPicker";

const models = [
  { id: "z-ai/glm-5.3-flash", name: "Z.ai: GLM 5.3 Flash" },
  { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5" },
  { id: "openai/gpt-6", name: "OpenAI: GPT-6" },
  { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5" },
  { id: "cohere/command", name: "Cohere: Command" },
];

describe("groupPickableModels", () => {
  it("groups by family with priority families first and hides hidden families", () => {
    const groups = groupPickableModels(models, "");
    expect(groups.map((g) => g.key)).toEqual(["anthropic", "openai", "z-ai"]);
    expect(groups[0]?.models.map((m) => m.id)).toEqual([
      "anthropic/claude-haiku-5.5",
      "anthropic/claude-sonnet-5.5",
    ]);
  });

  it("filters on name or id, case-insensitively", () => {
    expect(groupPickableModels(models, "GLM").flatMap((g) => g.models.map((m) => m.id))).toEqual([
      "z-ai/glm-5.3-flash",
    ]);
    expect(groupPickableModels(models, "openai/").map((g) => g.key)).toEqual(["openai"]);
    expect(groupPickableModels(models, "introuvable")).toEqual([]);
  });
});
