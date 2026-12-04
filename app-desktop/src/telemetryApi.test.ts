import { describe, expect, it } from "vitest";
import { elapsedMs, eventSubtitle, formatMs, statusLabel, type TelemetryEvent } from "./telemetryApi";

function event(patch: Partial<TelemetryEvent>): TelemetryEvent {
  return {
    id: 1,
    started_at: 100,
    ended_at: 101,
    duration_ms: 1000,
    kind: "model_call",
    level: "info",
    name: "z-ai/glm-5.3-flash",
    status: "stop",
    session_id: "s",
    turn_id: "t",
    request_id: null,
    project_id: null,
    message: null,
    data: {},
    has_payload: false,
    ...patch,
  };
}

describe("formatMs", () => {
  it("keeps the unit attached to the number", () => {
    expect(formatMs(0.4)).toBe("<1 ms");
    expect(formatMs(412)).toBe("412 ms");
    expect(formatMs(2020)).toBe("2.02 s");
    expect(formatMs(95_000)).toBe("1 min 35 s");
    expect(formatMs(null)).toBe("-");
  });
});

describe("running events", () => {
  it("measure their duration up to now and read as in progress", () => {
    const running = event({ ended_at: null, duration_ms: null, status: "streaming" });
    expect(elapsedMs(running, 112.5)).toBe(12_500);
    expect(statusLabel(running)).toBe("en cours");
  });
});

describe("eventSubtitle", () => {
  it("summarises a model call with tokens, reasoning, first token and requested tools", () => {
    const subtitle = eventSubtitle(
      event({
        data: {
          total_tokens: 64_384,
          reasoning_tokens: 8192,
          first_token_seconds: 0.565,
          tool_names: ["show_map"],
          reasoning_effort: "low",
        },
      }),
    );
    expect(subtitle).toBe("64 k tokens · 8.2 k de raisonnement · 1er token 565 ms · → show_map · raisonnement low");
  });

  it("shows the error of a failed tool call", () => {
    expect(eventSubtitle(event({ kind: "tool_call", level: "warning", message: "unknown tool: x" }))).toBe("unknown tool: x");
  });
});
