import { openUrl } from "@tauri-apps/plugin-opener";
import { Text } from "@astryxdesign/core/Text";
import { LinkIcon, MapPinIcon } from "./icons";
import { type RichCardData } from "./richCardData";

export function RichCard({ card }: { card: RichCardData }) {
  return (
    <a
      href={card.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Ouvrir ${card.title} dans le navigateur`}
      onClick={(event) => {
        if ("__TAURI_INTERNALS__" in window) {
          event.preventDefault();
          void openUrl(card.url);
        }
      }}
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3 text-left transition-colors hover:border-line-strong hover:bg-ground"
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-accent-muted text-brand">
        {card.kind === "map" ? (
          <MapPinIcon className="h-[18px] w-[18px]" />
        ) : (
          <LinkIcon className="h-[18px] w-[18px]" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <Text weight="medium" className="block truncate">
          {card.title}
        </Text>
        {card.subtitle && (
          <Text size="2xs" color="secondary" className="mt-0.5 block truncate">
            {card.subtitle}
          </Text>
        )}
        <Text size="2xs" color="secondary" className="mt-0.5 block truncate font-mono">
          {card.url}
        </Text>
      </div>
    </a>
  );
}
