import { getThemePreference, setThemePreference, type ThemePreference } from "@pa/result-view";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { MenuIconChoices } from "#/ui/primitives/menu";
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
    <MenuIconChoices
      label="外观"
      options={THEME_OPTIONS}
      value={preference}
      onValueChange={(next) => {
        setThemePreference(next);
        setPreference(next);
      }}
    />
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
            <li
              className={cn(
                "flex h-8 items-center justify-between gap-4",
                shortcut.id === "toggle_sidebar" && "max-md:hidden",
              )}
              key={shortcut.id}
            >
              <span className="text-primary">{shortcut.description}</span>
              <div className="flex items-center gap-2">
                {shortcut.id === "toggle_sidebar" && <Magpie.Kbd keys={["mod", "["]} />}
                <Magpie.Kbd
                  keys={
                    shortcut.primaryModifier ? ["mod", shortcut.key.toUpperCase()] : [shortcut.key]
                  }
                />
              </div>
            </li>
          ))}
        </ul>
      </Magpie.DialogBody>
    </Magpie.Dialog>
  );
}
