import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFormaStatus } from "./useFormaStatus";

function stubStatus(enabled: boolean) {
  const fetchMock = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ enabled }) } as Response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("useFormaStatus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns on when /forma/status says enabled", async () => {
    const fetchMock = stubStatus(true);
    const { result } = renderHook(() => useFormaStatus(true));
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/forma\/status$/), undefined);
  });

  it("stays off when /forma/status says disabled", async () => {
    const fetchMock = stubStatus(false);
    const { result } = renderHook(() => useFormaStatus(true));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(result.current).toBe(false);
  });

  it("never calls the server outside the web profile", () => {
    const fetchMock = stubStatus(true);
    const { result } = renderHook(() => useFormaStatus(false));
    expect(result.current).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
