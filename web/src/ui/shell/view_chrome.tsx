import { getThemePreference, setThemePreference, type ThemePreference } from "@pa/result-view";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { MenuChoice } from "#/ui/primitives/menu";
import { availableShortcuts } from "./navigation.ts";

/** The pane's primary key, a plain key for editing, or a quiet navigation action. */
export function HeaderTextAction({
  compact = false,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Magpie.Button>, "size"> & {
  compact?: boolean;
}): React.ReactElement {
  return (
    <Magpie.Button
      size="pill"
      className={cn(
        "pointer-coarse:min-h-9",
        compact &&
          "@max-2xl/page:w-8 @max-2xl/page:pointer-coarse:w-9 @max-2xl/page:px-0 @max-2xl/page:[&>.cromma-button-label]:hidden",
        className,
      )}
      {...props}
    />
  );
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  icon: React.ReactElement;
}> = [
  { value: "system", label: "跟随系统", icon: <MonitorIcon /> },
  { value: "light", label: "浅色", icon: <SunIcon /> },
  { value: "dark", label: "深色", icon: <MoonIcon /> },
];

export function ThemeSwitcher(): React.ReactElement {
  const [preference, setPreference] = useState(getThemePreference);
  return (
    <Magpie.MenuRadioGroup
      label="外观"
      aria-label="主题外观"
      onValueChange={(picked) => {
        const option = THEME_OPTIONS.find(({ value }) => value === picked);
        if (!option) return;
        setThemePreference(option.value);
        setPreference(option.value);
      }}
      value={preference}
    >
      {THEME_OPTIONS.map((option) => (
        <MenuChoice key={option.value} icon={option.icon} value={option.value}>
          {option.label}
        </MenuChoice>
      ))}
    </Magpie.MenuRadioGroup>
  );
}

export function ShortcutsDialog({
  open,
  onOpenChange,
  copilot,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  copilot: boolean;
}): React.ReactElement {
  return (
    <Magpie.Dialog title="快捷键" onOpenChange={onOpenChange} open={open}>
      <Magpie.DialogBody>
        <ul className="flex flex-col text-xs">
          {availableShortcuts(copilot).map((shortcut) => (
            <li className="flex h-8 items-center justify-between gap-4" key={shortcut.id}>
              <span className="text-primary">{shortcut.description}</span>
              <Magpie.Kbd
                keys={
                  shortcut.primaryModifier ? ["mod", shortcut.key.toUpperCase()] : [shortcut.key]
                }
              />
            </li>
          ))}
        </ul>
      </Magpie.DialogBody>
    </Magpie.Dialog>
  );
}
