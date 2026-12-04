import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchFormaStatus,
  formaSceneFileUrl,
  formaToolImageUrl,
  isFormaShowSceneTool,
  latestFormaScene,
  parseShowSceneResult,
  shouldShowUpdateBadge,
  versionActions,
  type FormaVersionEntry,
  type FormaVersions,
} from "./formaApi";

const showSceneText = [
  'OK scene scene-003 "Marché de Noël": 418 parts, 310000 triangles, 12.40 MB (5012 ms).',
  "WARN unknown parts ignored: foo",
  JSON.stringify({
    scene_id: "scene-003",
    conversation_id: "2026-12-03_101500",
    title: "Marché de Noël",
    parts: 418,
    triangles: 310000,
    urls: {
      glb: "/conversations/2026-12-03_101500/scenes/scene-003.glb",
      png: "/conversations/2026-12-03_101500/scenes/scene-003.png",
      stl: "/conversations/2026-12-03_101500/scenes/scene-003.stl",
    },
  }),
].join("\n");

function entry(overrides: Partial<FormaVersionEntry>): FormaVersionEntry {
  return {
    version: "0.5.0",
    published_at: "2026-12-03T09:01:00Z",
    notes: "",
    release_url: null,
    prerelease: false,
    on_npm: true,
    installed: false,
    bundled: false,
    active: false,
    installing: false,
    ...overrides,
  };
}

function versions(overrides: Partial<FormaVersions>): FormaVersions {
  return {
    active: "0.4.2",
    bundled: "0.4.2",
    installed: [],
    available: [],
    latest: "0.5.0",
    updateAvailable: true,
    checked_at: "2026-12-03T10:00:00Z",
    errors: [],
    ...overrides,
  };
}

describe("parseShowSceneResult", () => {
  it("reads the trailing JSON line of a show_scene result", () => {
    expect(parseShowSceneResult(showSceneText)).toEqual({
      sceneId: "scene-003",
      conversationId: "2026-12-03_101500",
      title: "Marché de Noël",
      parts: 418,
      triangles: 310000,
    });
  });

  it("tolerates trailing blank lines and an absent image", () => {
    expect(parseShowSceneResult(`${showSceneText}\n\n`)?.sceneId).toBe("scene-003");
  });

  it("returns null for errors and malformed results", () => {
    expect(parseShowSceneResult("ERR: unknown parts: foo")).toBeNull();
    expect(parseShowSceneResult("OK\n{not json}")).toBeNull();
    expect(parseShowSceneResult('OK\n{"scene_id":"../../etc"}')).toBeNull();
    expect(parseShowSceneResult("")).toBeNull();
  });

  it("only matches Forma's scene-saving MCP tools", () => {
    expect(isFormaShowSceneTool("mcp__forma__show_scene")).toBe(true);
    expect(isFormaShowSceneTool("mcp__forma__anim_show")).toBe(true);
    expect(isFormaShowSceneTool("mcp__forma__anim_preview")).toBe(false);
    expect(isFormaShowSceneTool("mcp__other__show_scene")).toBe(false);
    expect(isFormaShowSceneTool("show_scene")).toBe(false);
  });

  it("builds Triton file URLs from the session and scene ids", () => {
    expect(formaSceneFileUrl("2026-12-03_101500", "scene-003", "stl")).toMatch(
      /\/forma\/sessions\/2026-12-03_101500\/scenes\/scene-003\.stl$/,
    );
  });
});

describe("latestFormaScene", () => {
  const tool = (name: string, result: string) => ({ kind: "tool", tool: name, result });

  it("returns the last show_scene result of a conversation", () => {
    const older = showSceneText.split("scene-003").join("scene-001");
    const scene = latestFormaScene([
      { kind: "user" },
      tool("mcp__forma__show_scene", older),
      tool("mcp__forma__forma_eval", "OK"),
      tool("mcp__forma__show_scene", showSceneText),
      tool("mcp__forma__show_scene", "ERR: no visible part to show"),
    ]);
    expect(scene?.sceneId).toBe("scene-003");
    expect(scene?.title).toBe("Marché de Noël");
  });

  it("returns null when no scene was shown", () => {
    expect(latestFormaScene([tool("mcp__forma__forma_eval", "OK"), { kind: "assistant" }])).toBeNull();
  });
});

describe("version helpers", () => {
  it("shows the update badge only when a newer version than the active one exists", () => {
    expect(shouldShowUpdateBadge(versions({}))).toBe(true);
    expect(shouldShowUpdateBadge(versions({ updateAvailable: false }))).toBe(false);
    expect(shouldShowUpdateBadge(versions({ latest: "0.4.2" }))).toBe(false);
    expect(shouldShowUpdateBadge(null)).toBe(false);
  });

  it("offers the actions that fit each version state", () => {
    expect(versionActions(entry({}))).toEqual(["install"]);
    expect(versionActions(entry({ on_npm: false }))).toEqual([]);
    expect(versionActions(entry({ installed: true }))).toEqual(["activate", "delete"]);
    expect(versionActions(entry({ installed: true, active: true }))).toEqual([]);
    expect(versionActions(entry({ bundled: true }))).toEqual(["activate"]);
  });
});

describe("fetchFormaStatus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is enabled only when the server says so", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ enabled: true }) } as Response)),
    );
    await expect(fetchFormaStatus()).resolves.toBe(true);
  });

  it("is disabled when the route is missing or unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) } as Response)),
    );
    await expect(fetchFormaStatus()).resolves.toBe(false);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    await expect(fetchFormaStatus()).resolves.toBe(false);
  });
});

describe("formaToolImageUrl", () => {
  const sid = "2026-12-04_150500-abc";

  it("points an anim_preview result to its kept contact sheet", () => {
    const result = 'OK clip "walk" at t = 0s, 0.5s\n{"preview_id":"preview-0003","conversation_id":"x","clip":"walk"}';
    expect(formaToolImageUrl("mcp__forma__anim_preview", result, sid)).toMatch(
      /\/forma\/sessions\/2026-12-04_150500-abc\/previews\/preview-0003\.png$/,
    );
  });

  it("prefers the contact sheet of anim_show and falls back to the scene render", () => {
    const withSheet = 'OK animated\n{"scene_id":"scene-002","preview_id":"preview-0004"}';
    expect(formaToolImageUrl("mcp__forma__anim_show", withSheet, sid)).toMatch(/previews\/preview-0004\.png$/);
    const older = 'OK animated\n{"scene_id":"scene-002"}';
    expect(formaToolImageUrl("mcp__forma__anim_show", older, sid)).toMatch(/scenes\/scene-002\.png$/);
  });

  it("shows the render of show_scene", () => {
    expect(formaToolImageUrl("mcp__forma__show_scene", 'OK\n{"scene_id":"scene-001"}', sid)).toMatch(
      /scenes\/scene-001\.png$/,
    );
  });

  it("ignores other tools, errors and unsafe ids", () => {
    expect(formaToolImageUrl("mcp__forma__anim_check", '{"preview_id":"preview-0001"}', sid)).toBeNull();
    expect(formaToolImageUrl("mcp__forma__anim_preview", "ERR: no clip", sid)).toBeNull();
    expect(formaToolImageUrl("mcp__forma__anim_preview", '{"preview_id":"../../etc"}', sid)).toBeNull();
  });
});
