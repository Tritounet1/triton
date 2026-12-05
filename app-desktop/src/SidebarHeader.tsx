import { Avatar } from "@astryxdesign/core/Avatar";
import { IconButton } from "@astryxdesign/core/IconButton";
import { SideNavHeading } from "@astryxdesign/core/SideNav";
import { ActivityIcon, PlusIcon, SearchIcon, SidebarIcon } from "./icons";

interface SidebarHeaderProps {
  usesMacTitlebarOverlay: boolean;
  sidebarCollapsed: boolean;
  isWebDeployment: boolean;
  onToggleSidebar: () => void;
  onSearch: () => void;
  onOpenJournal: () => void;
  isJournalOpen: boolean;
  onNewConversation: () => void;
  isMobile?: boolean;
}

const SHORTCUT_PREFIX =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl ";

export function SidebarHeader({
  usesMacTitlebarOverlay,
  sidebarCollapsed,
  isWebDeployment,
  onToggleSidebar,
  onSearch,
  onOpenJournal,
  isJournalOpen,
  onNewConversation,
  isMobile = false,
}: SidebarHeaderProps) {
  const rowHeight = isMobile ? "h-11" : "h-[34px]";
  return {
    header: (
      <SideNavHeading
        heading="Triton"
        subheading={isWebDeployment ? "Instance web" : "Application locale"}
        icon={<Avatar src="/default-logo.png" name="Triton" size={32} />}
        headerEndContent={
          !usesMacTitlebarOverlay && !isMobile && (
            <IconButton
              label={sidebarCollapsed ? "Épingler ouverte" : "Fermer la barre latérale"}
              icon={<SidebarIcon />}
              variant="ghost"
              size="sm"
              onClick={onToggleSidebar}
            />
          )
        }
      />
    ),
    topContent: (
      <div className="flex flex-col gap-1 pb-1">
        <button
          type="button"
          onClick={onNewConversation}
          className={`flex ${isMobile ? "h-11" : "h-9"} w-full items-center gap-2 rounded-[9px] bg-ink px-3 text-sm font-medium text-surface transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand`}
        >
          <PlusIcon className="h-4 w-4" />
          <span className="flex-1 text-left">Nouvelle conversation</span>
          {!isMobile && <kbd className="triton-kbd border-none px-0 opacity-70">{SHORTCUT_PREFIX}N</kbd>}
        </button>
        <button
          type="button"
          onClick={onSearch}
          className={`mt-1 flex ${rowHeight} w-full items-center gap-2 rounded-[9px] px-3 text-sm text-ink transition-colors hover:bg-overlay-hover focus-visible:outline-2 focus-visible:outline-brand`}
        >
          <SearchIcon className="h-4 w-4 text-ink-secondary" />
          <span className="flex-1 text-left">Rechercher</span>
          {!isMobile && <kbd className="triton-kbd border-none px-0 text-ink-tertiary opacity-100">{SHORTCUT_PREFIX}K</kbd>}
        </button>
        <button
          type="button"
          onClick={onOpenJournal}
          aria-current={isJournalOpen ? "page" : undefined}
          className={`flex ${rowHeight} w-full items-center gap-2 rounded-[9px] px-3 text-sm text-ink transition-colors hover:bg-overlay-hover focus-visible:outline-2 focus-visible:outline-brand ${
            isJournalOpen ? "bg-selected" : ""
          }`}
        >
          <ActivityIcon className="h-4 w-4 text-ink-secondary" />
          <span className="flex-1 text-left">Journal</span>
        </button>
      </div>
    ),
  };
}
