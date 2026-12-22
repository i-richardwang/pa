import { getThemePreference, setThemePreference, type ThemePreference } from "@pa/result-view";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { CommandKbd } from "#/ui/primitives/command";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "#/ui/primitives/dialog";
import { ToggleGroup, ToggleGroupItem } from "#/ui/primitives/toggle-group";
import { availableShortcuts } from "./navigation.ts";

export function HeaderTextAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size">): React.ReactElement {
  return <Button className={cn("[&_svg]:size-4", className)} variant="tertiary" {...props} />;
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  title: string;
  icon: React.ReactElement;
}> = [
  { value: "system", label: "自动", title: "跟随系统", icon: <MonitorIcon /> },
  { value: "light", label: "浅色", title: "浅色模式", icon: <SunIcon /> },
  { value: "dark", label: "深色", title: "深色模式", icon: <MoonIcon /> },
];

export function ThemeSwitcher(): React.ReactElement {
  const [preference, setPreference] = useState(getThemePreference);
  return (
    <ToggleGroup
      aria-label="主题外观"
      grow
      onValueChange={(picked) => {
        const option = THEME_OPTIONS.find(({ value }) => value === picked);
        if (!option) return;
        setThemePreference(option.value);
        setPreference(option.value);
      }}
      size="small"
      value={preference}
    >
      {THEME_OPTIONS.map((option) => (
        <ToggleGroupItem
          aria-label={option.title}
          className="gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0"
          key={option.value}
          title={option.title}
          value={option.value}
        >
          {option.icon}
          <span>{option.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>快捷键</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ul className="space-y-2.5 text-xs">
            {availableShortcuts(copilot).map((shortcut) => (
              <li className="flex items-center justify-between gap-4" key={shortcut.id}>
                <span className="text-primary">{shortcut.description}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {(shortcut.primaryModifier
                    ? ["⌘/Ctrl", shortcut.key.toUpperCase()]
                    : [shortcut.key]
                  ).map((key) => (
                    <CommandKbd className="px-1.5 font-sans" key={`${shortcut.id}:${key}`}>
                      {key}
                    </CommandKbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
