import {
  type ChatComposerToken,
  type ChatComposerTrigger,
} from "@astryxdesign/core/Chat";
import { Text } from "@astryxdesign/core/Text";
import {
  createStaticSource,
  type SearchableItem,
} from "@astryxdesign/core/Typeahead";

// slash-triggered menu (Notion/Discord style), via ChatComposerInput's
// own trigger mechanism.
const SLASH_COMMANDS: SearchableItem<{ description: string }>[] = [
  {
    id: "multi-agents",
    label: "multi-agents",
    auxiliaryData: {
      description:
        "Répartit la tâche entre plusieurs agents spécialisés (recherche, code, rédaction...)",
    },
  },
  {
    id: "model",
    label: "model",
    auxiliaryData: {
      description: "Change le modèle de cette conversation (ex. /model gpt-5)",
    },
  },
  {
    id: "compare",
    label: "compare",
    auxiliaryData: {
      description: "Compare le même prompt entre plusieurs modèles avant de choisir",
    },
  },
  {
    id: "cost",
    label: "cost",
    auxiliaryData: {
      description:
        "Affiche le coût et les tokens utilisés dans cette conversation",
    },
  },
  {
    id: "undo",
    label: "undo",
    auxiliaryData: {
      description:
        "Restaure le dossier du projet à l'état d'avant cette session (filet de sécurité)",
    },
  },
  {
    id: "remember-session",
    label: "remember session",
    auxiliaryData: {
      description:
        "Note quelque chose pour cette conversation (ou son projet, si elle en a un)",
    },
  },
  {
    id: "remember-global",
    label: "remember global",
    auxiliaryData: {
      description:
        "Note quelque chose dans la mémoire globale, partagée par toutes les conversations",
    },
  },
  {
    id: "compact",
    label: "compact",
    auxiliaryData: {
      description:
        "Résume les échanges les plus anciens dès maintenant, sans attendre que le contexte soit plein",
    },
  },
  {
    id: "yolo",
    label: "yolo",
    auxiliaryData: {
      description:
        "Active/désactive le mode YOLO pour cette conversation : plus de demande d'autorisation avant une action (écriture, commande...)",
    },
  },
];

const slashCommandSource = createStaticSource(SLASH_COMMANDS);

export const composerTriggers: ChatComposerTrigger[] = [
  {
    character: "/",
    searchSource: slashCommandSource,
    menuLabel: "Commandes",
    emptySearchResultsText: "Aucune commande",
    // a token (pill), not plain text, so the command reads visually
    // distinct - `value` is what ends up in the sent message, same as the
    // old plain-text insert, so sendMessage's own prefix parsing is
    // unaffected.
    onSelect: (item): ChatComposerToken => ({
      value: `/${item.label} `,
      label: `/${item.label}`,
      variant: "neutral",
    }),
    renderItem: (item) => {
      const description = (item as SearchableItem<{ description: string }>)
        .auxiliaryData?.description;
      return (
        <div className="flex items-baseline gap-3 px-2 py-1.5">
          <Text size="sm" weight="medium" className="w-36 shrink-0 font-mono">
            /{item.label}
          </Text>
          {description && (
            <Text size="sm" color="secondary" className="min-w-0">
              {description}
            </Text>
          )}
        </div>
      );
    },
  },
];
