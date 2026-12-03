import { Avatar } from "@astryxdesign/core/Avatar";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon, SearchIcon, XIcon } from "./icons";
import { familyInfo, familyKey } from "./modelFamilies";
import { groupPickableModels, type PickableModel } from "./modelPicker";

interface ModelPickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  defaultLabel: string;
  defaultModel: string | null;
  models: PickableModel[];
  selected: string | null;
  onSelect: (model: string | null) => void;
}

interface PickerRow {
  id: string | null;
  name: string;
}

export function ModelPickerDialog({
  isOpen,
  onClose,
  title,
  subtitle,
  defaultLabel,
  defaultModel,
  models,
  selected,
  onSelect,
}: ModelPickerDialogProps) {
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => groupPickableModels(models, search), [models, search]);
  const showDefault = search.trim().length === 0;
  const groupOffsets = useMemo(() => {
    const offsets: number[] = [];
    let next = showDefault ? 1 : 0;
    for (const group of groups) {
      offsets.push(next);
      next += group.models.length;
    }
    return offsets;
  }, [groups, showDefault]);
  const rows = useMemo<PickerRow[]>(() => {
    const flat: PickerRow[] = showDefault ? [{ id: null, name: defaultLabel }] : [];
    for (const group of groups) for (const model of group.models) flat.push(model);
    return flat;
  }, [groups, showDefault, defaultLabel]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function close() {
    setSearch("");
    setActiveIndex(0);
    onClose();
  }

  function choose(id: string | null) {
    onSelect(id);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (rows.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, rows.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[Math.min(activeIndex, rows.length - 1)];
      if (row) choose(row.id);
    }
  }

  function renderRow(row: PickerRow, index: number, logo: string | undefined, familyLabel: string) {
    const isSelected = row.id === selected;
    const isActive = index === activeIndex;
    return (
      <button
        key={row.id ?? "__default"}
        type="button"
        data-row-index={index}
        onClick={() => {
          choose(row.id);
        }}
        onMouseMove={() => {
          if (!isActive) setActiveIndex(index);
        }}
        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${isActive ? "bg-overlay-hover" : ""}`}
      >
        <Avatar name={familyLabel} src={logo} size="sm" tooltip={false} />
        <div className="min-w-0 flex-1">
          <Text size="sm" weight="medium" className={`block truncate ${isSelected ? "text-accent" : ""}`}>
            {row.name}
          </Text>
          {row.id && (
            <Text size="2xs" color="secondary" className="block truncate font-mono">
              {row.id}
            </Text>
          )}
        </div>
        {isSelected && <CheckIcon className="h-4 w-4 shrink-0 text-accent" />}
      </button>
    );
  }

  const defaultFamily = defaultModel ? familyInfo(familyKey(defaultModel)) : familyInfo("other");

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      purpose="info"
      width={560}
      aria-label={title}
    >
      <div className="flex max-h-[min(640px,80vh)] flex-col" onKeyDown={handleKeyDown}>
        <div className="flex items-start justify-between gap-3 px-5 pt-5">
          <div className="min-w-0">
            <Text size="lg" weight="semibold" className="block text-lg tracking-tight">
              {title}
            </Text>
            <Text size="sm" color="secondary" className="block">
              {subtitle}
            </Text>
          </div>
          <IconButton label="Fermer" icon={<XIcon />} variant="ghost" size="sm" onClick={close} />
        </div>
        <div className="px-5 pb-3 pt-4">
          <TextInput
            value={search}
            onChange={(value) => {
              setSearch(value);
              setActiveIndex(0);
            }}
            placeholder="Rechercher un modèle (nom ou id)..."
            isLabelHidden
            label="Rechercher un modèle"
            size="sm"
            hasAutoFocus
            startIcon={<SearchIcon className="h-4 w-4 text-secondary" />}
          />
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto border-t border-line px-3 py-2">
          {showDefault && (
            <div className="mb-1">
              {renderRow({ id: null, name: defaultLabel }, 0, defaultFamily.logo, defaultFamily.label)}
            </div>
          )}
          {groups.map((group, groupIndex) => (
            <section key={group.key} className="mt-2">
              <Text size="2xs" weight="medium" color="secondary" className="block px-3 pb-1 pt-2 uppercase tracking-wide">
                {group.label}
              </Text>
              {group.models.map((model, modelIndex) =>
                renderRow(model, (groupOffsets[groupIndex] ?? 0) + modelIndex, group.logo, group.label),
              )}
            </section>
          ))}
          {rows.length === 0 && (
            <Text size="sm" color="secondary" className="block px-3 py-6 text-center">
              Aucun modèle ne correspond à « {search.trim()} ».
            </Text>
          )}
        </div>
      </div>
    </Dialog>
  );
}
