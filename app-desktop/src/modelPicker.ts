import { familyInfo, familyKey, isModelFamilyVisible } from "./modelFamilies";

export interface PickableModel {
  id: string;
  name: string;
}

export interface ModelPickerGroup {
  key: string;
  label: string;
  logo?: string;
  models: PickableModel[];
}

const FAMILY_PRIORITY = ["anthropic", "openai", "google", "qwen"];

export function groupPickableModels(models: PickableModel[], search: string): ModelPickerGroup[] {
  const q = search.trim().toLowerCase();
  const byFamily = new Map<string, PickableModel[]>();
  for (const model of models) {
    if (!isModelFamilyVisible(model.id)) continue;
    if (q && !model.id.toLowerCase().includes(q) && !model.name.toLowerCase().includes(q)) continue;
    const key = familyKey(model.id);
    const list = byFamily.get(key) ?? [];
    list.push(model);
    byFamily.set(key, list);
  }
  return [...byFamily.entries()]
    .sort(([a], [b]) => {
      if (a === "other") return 1;
      if (b === "other") return -1;
      const pa = FAMILY_PRIORITY.indexOf(a);
      const pb = FAMILY_PRIORITY.indexOf(b);
      if (pa !== -1 || pb !== -1) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
      return familyInfo(a).label.localeCompare(familyInfo(b).label);
    })
    .map(([key, list]) => {
      const info = familyInfo(key);
      return {
        key,
        label: info.label,
        logo: info.logo,
        models: [...list].sort((a, b) => a.name.localeCompare(b.name)),
      };
    });
}
