const TILE_COLORS = [
  "light-dark(#2b55d9, #8aa8ff)",
  "light-dark(#9a4a12, #f0b27a)",
  "light-dark(#17663a, #7bd3a4)",
  "light-dark(#6d4aff, #b9a6ff)",
  "light-dark(#b42318, #f4a49b)",
  "light-dark(#7a5b00, #e3c46a)",
];

function projectColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TILE_COLORS[hash % TILE_COLORS.length] ?? "light-dark(#2b55d9, #8aa8ff)";
}

interface ProjectTileProps {
  name: string;
  size?: "sm" | "md";
}

export function ProjectTile({ name, size = "sm" }: ProjectTileProps) {
  const dimension = size === "sm" ? "h-[18px] w-[18px] text-[11px] rounded-[5px]" : "h-6 w-6 text-xs rounded-md";
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center font-semibold ${dimension}`}
      style={{
        color: projectColor(name),
        backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)",
      }}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
