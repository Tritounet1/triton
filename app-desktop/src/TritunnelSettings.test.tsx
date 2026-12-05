import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TritunnelSettings } from "./TritunnelSettings";
import type { TritunnelRelease, TritunnelSupervisor } from "./tritunnelApi";

const release: TritunnelRelease = {
  digest: "sha256:new",
  revision: "30f97a5dcccec9243e30327d833441f60ed88c19",
  created: "2026-12-05T10:16:11Z",
  source: "https://github.com/Tritounet1/tritunnel",
  version: "0.5.0",
  sha256: "sha256:bin",
  checked_at: 1796466351,
  update_available: true,
};

function supervisorPayload(source: "bundled" | "installed"): TritunnelSupervisor {
  return {
    version: source === "installed" ? "0.5.0" : "0.4.0",
    source,
    installed:
      source === "installed"
        ? { version: "0.5.0", digest: "sha256:new", revision: release.revision, created: release.created, installed_at: 1796466400 }
        : null,
    bundled_version: "0.4.0",
    image: "ghcr.io/tritounet1/tritunnel:latest",
    running: true,
    started_at: 1796466300,
    restarts: 0,
    updating: false,
    latest: null,
    last_error: null,
  };
}

function json(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

describe("TritunnelSettings", () => {
  let source: "bundled" | "installed";
  let fetchMock: ReturnType<typeof vi.fn<(input: string) => Promise<Response>>>;

  beforeEach(() => {
    source = "bundled";
    fetchMock = vi.fn<(input: string) => Promise<Response>>((input: string) => {
      if (input.endsWith("/tritunnel/status")) {
        return json({ enabled: true, connected: true, updatable: true, supervisor: supervisorPayload(source), error: null });
      }
      if (input.endsWith("/tritunnel/check")) return json(release);
      if (input.endsWith("/tritunnel/update")) {
        source = "installed";
        return json({ ...supervisorPayload("installed"), latest: { ...release, update_available: false } });
      }
      return json({}, false, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the running version, then checks and installs an update after confirmation", async () => {
    const user = userEvent.setup();
    render(<TritunnelSettings />);

    expect(await screen.findByText("intégrée à l’image")).toBeInTheDocument();
    expect(screen.getByText("Version :")).toHaveTextContent("0.4.0");
    expect(screen.getByText("connecté à Triton")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Vérifier les mises à jour" }));
    const card = await screen.findByTestId("tritunnel-update");
    expect(within(card).getByText("0.5.0")).toBeInTheDocument();
    expect(within(card).getByText("30f97a5")).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Mettre à jour" }));
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/tritunnel/update"), expect.anything());
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Mettre à jour" }));

    expect(await screen.findByText("Tritunnel 0.5.0 est installé et a redémarré.")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("mise à jour installée")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("tritunnel-update")).toBeNull();
    expect(screen.getByRole("button", { name: "Revenir à la version intégrée" })).toBeInTheDocument();
  });

  it("explains how to enable updates when the supervisor is not configured", async () => {
    fetchMock.mockImplementation(() => json({ enabled: true, connected: false, updatable: false, supervisor: null }));
    render(<TritunnelSettings />);

    expect(await screen.findByText(/TRITUNNEL_CONTROL_URL/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Vérifier les mises à jour" })).toBeNull();
    expect(screen.getByText("déconnecté")).toBeInTheDocument();
  });

  it("shows the supervisor error when an update fails", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((input: string) => {
      if (input.endsWith("/tritunnel/check")) return json({ error: "registry answered 503" }, false, 502);
      return json({ enabled: true, connected: true, updatable: true, supervisor: supervisorPayload("bundled") });
    });
    render(<TritunnelSettings />);

    await user.click(await screen.findByRole("button", { name: "Vérifier les mises à jour" }));
    expect(await screen.findByText("registry answered 503")).toBeInTheDocument();
  });
});
