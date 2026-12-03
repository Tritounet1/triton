import type { ReactNode } from "react";
import { ClockIcon, CodeIcon, FlaskIcon, GlobeIcon } from "./icons";

interface Suggestion {
  title: string;
  description: string;
  prompt: string;
  icon: ReactNode;
  tone: string;
}

const PROJECT_SUGGESTIONS: Suggestion[] = [
  {
    title: "Explorer le dépôt",
    description: "Architecture, points d’entrée, dette",
    prompt: "Explore ce projet et résume son architecture, ses points d’entrée et sa dette technique.",
    icon: <CodeIcon className="h-4 w-4" />,
    tone: "bg-raised text-ink",
  },
  {
    title: "Écrire des tests",
    description: "Couvrir les derniers changements",
    prompt: "Ajoute des tests de régression pour les derniers changements de ce projet.",
    icon: <FlaskIcon className="h-4 w-4" />,
    tone: "bg-raised text-ink",
  },
];

const GENERAL_SUGGESTIONS: Suggestion[] = [
  {
    title: "Veille web",
    description: "Recherche et synthèse sourcée",
    prompt: "Fais une veille web sur ",
    icon: <GlobeIcon className="h-4 w-4" />,
    tone: "bg-raised text-ink",
  },
  {
    title: "Planifier une tâche",
    description: "Exécution récurrente + résumé",
    prompt: "Aide-moi à planifier une tâche récurrente qui ",
    icon: <ClockIcon className="h-4 w-4" />,
    tone: "bg-raised text-ink",
  },
];

function greeting(date: Date): string {
  const hour = date.getHours();
  if (hour < 5 || hour >= 18) return "Bonsoir";
  return "Bonjour";
}

interface HomeHeroProps {
  projectName: string | null;
  onPick: (prompt: string) => void;
}

export function HomeHero({ projectName, onPick }: HomeHeroProps) {
  const suggestions = projectName
    ? [...PROJECT_SUGGESTIONS, ...GENERAL_SUGGESTIONS]
    : GENERAL_SUGGESTIONS;

  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-7 px-4 py-10">
      <div className="flex flex-col items-start gap-3">
        {projectName && (
          <span className="inline-flex items-center gap-2 rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-secondary">
            <span className="h-1.5 w-1.5 rounded-full bg-ok" />
            Projet {projectName}
          </span>
        )}
        <h1 className="m-0 text-[28px] leading-[1.15] font-semibold tracking-[-0.02em] text-primary sm:text-[34px]">
          {greeting(new Date())}. On construit quoi ?
        </h1>
      </div>
      <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-2.5">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.title}
            type="button"
            onClick={() => {
              onPick(suggestion.prompt);
            }}
            className="flex min-h-24 flex-col items-start gap-2 rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-ground focus-visible:outline-2 focus-visible:outline-brand"
          >
            <span className={`mb-0.5 flex h-7 w-7 items-center justify-center rounded-lg ${suggestion.tone}`}>
              {suggestion.icon}
            </span>
            <span className="text-sm font-medium text-primary">{suggestion.title}</span>
            <span className="text-xs text-ink-secondary">{suggestion.description}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
