import { IconButton } from "@astryxdesign/core/IconButton";
import { useEffect, type ReactNode } from "react";
import { XIcon } from "./icons";

interface MobileSheetProps {
  isMobile: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

export function MobileSheet({ isMobile, onClose, title = "Panneau", children }: MobileSheetProps) {
  useEffect(() => {
    if (!isMobile) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isMobile, onClose]);

  if (!isMobile) return <>{children}</>;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="triton-mobile-sheet fixed inset-0 z-[70] flex flex-col bg-ground pt-[env(safe-area-inset-top,0px)]"
    >
      <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-surface pr-1.5 pl-4">
        <span className="flex-1 text-[15px] font-semibold text-primary">{title}</span>
        <IconButton label="Fermer le panneau" icon={<XIcon className="h-5 w-5" />} variant="ghost" size="lg" onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col [&>*]:w-full! [&>*]:max-w-none! [&>*]:min-h-0 [&>*]:flex-1 [&>*]:border-l-0!">
        {children}
      </div>
    </div>
  );
}
