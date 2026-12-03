import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormaSettings } from "./FormaSettings";
import { type FormaVersions } from "./formaApi";

function versionsPayload(active: string): FormaVersions {
  return {
    active,
    bundled: "0.4.2",
    installed: ["0.4.2", "0.4.0"],
    latest: "0.5.0",
    updateAvailable: active !== "0.5.0",
    checked_at: "2026-12-03T10:00:00Z",
    errors: [],
    available: [
      {
        version: "0.5.0",
        published_at: "2026-12-03T09:01:00Z",
        notes: "## New\n- faster booleans",
        release_url: "https://github.com/wrong-nebula/forma/releases/tag/v0.5.0",
        prerelease: false,
        on_npm: true,
        installed: active === "0.5.0",
        bundled: false,
        active: active === "0.5.0",
        installing: false,
      },
      {
        version: "0.4.2",
        published_at: "2026-12-03T00:57:41Z",
        notes: "Relicensed",
        release_url: null,
        prerelease: false,
        on_npm: true,
        installed: true,
        bundled: true,
        active: active === "0.4.2",
        installing: false,
      },
      {
        version: "0.4.0",
        published_at: null,
        notes: "",
        release_url: null,
        prerelease: false,
        on_npm: true,
        installed: true,
        bundled: false,
        active: false,
        installing: false,
      },
    ],
  };
}

function json(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

describe("FormaSettings", () => {
  let active = "0.4.2";
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    active = "0.4.2";
    fetchMock = vi.fn((input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (input.endsWith("/forma/versions") && method === "GET") return json(versionsPayload(active));
      if (input.endsWith("/forma/versions/check")) return json(versionsPayload(active));
      if (input.endsWith("/forma/versions/0.5.0/install")) {
        return json({ error: "npm install failed" }, false, 502);
      }
      if (input.endsWith("/activate")) {
        active = "0.4.0";
        return json({ ok: true, previous: "0.4.2", active: "0.4.0", replayed: [], failed: [] });
      }
      return json({}, false, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        onchange: null,
        dispatchEvent: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists versions with the active one, the update badge and per-version actions", async () => {
    render(<FormaSettings />);

    expect(await screen.findByText("Mise à jour disponible : 0.5.0")).toBeInTheDocument();
    expect(screen.getByText("Version active :")).toHaveTextContent("0.4.2");

    const latest = screen.getByTestId("forma-version-0.5.0");
    expect(within(latest).getByRole("button", { name: "Installer" })).toBeInTheDocument();
    expect(within(latest).getByText(/3 décembre 2026/)).toBeInTheDocument();
    expect(within(latest).getByText("Notes de version")).toBeInTheDocument();

    const bundled = screen.getByTestId("forma-version-0.4.2");
    expect(within(bundled).getByText("active")).toBeInTheDocument();
    expect(within(bundled).queryByRole("button", { name: "Activer" })).toBeNull();
    expect(within(bundled).queryByRole("button", { name: "Supprimer" })).toBeNull();

    const older = screen.getByTestId("forma-version-0.4.0");
    expect(within(older).getByRole("button", { name: "Activer" })).toBeInTheDocument();
    expect(within(older).getByRole("button", { name: "Supprimer" })).toBeInTheDocument();
    expect(within(older).getByText(/date inconnue/)).toBeInTheDocument();
  });

  it("renders release notes as markdown when expanded", async () => {
    const user = userEvent.setup();
    render(<FormaSettings />);
    const latest = await screen.findByTestId("forma-version-0.5.0");
    await user.click(within(latest).getByText("Notes de version"));
    expect(await within(latest).findByRole("heading", { name: "New" })).toBeInTheDocument();
    expect(within(latest).getByText("faster booleans")).toBeInTheDocument();
  });

  it("shows the server error when an install fails", async () => {
    const user = userEvent.setup();
    render(<FormaSettings />);
    const latest = await screen.findByTestId("forma-version-0.5.0");
    await user.click(within(latest).getByRole("button", { name: "Installer" }));
    expect(await within(latest).findByText("npm install failed")).toBeInTheDocument();
  });

  it("activates a version and reloads the list", async () => {
    const user = userEvent.setup();
    render(<FormaSettings />);
    const older = await screen.findByTestId("forma-version-0.4.0");
    await user.click(within(older).getByRole("button", { name: "Activer" }));
    await waitFor(() => {
      expect(screen.getByText("Version active :")).toHaveTextContent("0.4.0");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/forma\/versions\/0\.4\.0\/activate$/),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("refreshes the caches from the check button", async () => {
    const user = userEvent.setup();
    render(<FormaSettings />);
    await screen.findByTestId("forma-version-0.5.0");
    await user.click(screen.getByRole("button", { name: "Vérifier les mises à jour" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/forma\/versions\/check$/),
        expect.objectContaining({ method: "POST" }),
      );
    });
  });
});
