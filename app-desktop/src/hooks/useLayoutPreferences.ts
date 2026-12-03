import { useState } from "react";

export function useLayoutPreferences() {
  // Claude-desktop-style collapsible sidebar: collapsed, it disappears
  // entirely (not just an icon rail) - hovering the left edge shows it
  // temporarily (sidebarPeeking), the button pins it open for good.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("triton_sidebar_collapsed") === "1",
  );
  const [sidebarPeeking, setSidebarPeeking] = useState(false);
  const [isSidePanelOpen, setIsSidePanelOpen] = useState(
    () => localStorage.getItem("triton_side_panel_open") !== "0",
  );
  const [themeMode, setThemeMode] = useState<"light" | "dark">(() =>
    localStorage.getItem("triton_theme") === "light" ? "light" : "dark",
  );

  const toggleSidePanel = () => {
    const next = !isSidePanelOpen;
    setIsSidePanelOpen(next);
    localStorage.setItem("triton_side_panel_open", next ? "1" : "0");
  };
  const openSidePanel = () => {
    setIsSidePanelOpen(true);
    localStorage.setItem("triton_side_panel_open", "1");
  };
  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    setSidebarPeeking(false);
    localStorage.setItem("triton_sidebar_collapsed", next ? "1" : "0");
  };

  function toggleTheme() {
    setThemeMode((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      localStorage.setItem("triton_theme", next);
      return next;
    });
  }

  return {
    sidebarCollapsed,
    sidebarPeeking,
    setSidebarPeeking,
    toggleSidebar,
    isSidePanelOpen,
    toggleSidePanel,
    openSidePanel,
    themeMode,
    toggleTheme,
  };
}
