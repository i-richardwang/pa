import {
  applyDocumentTheme,
  getThemePreference,
  LoadingMark,
  setThemePreference,
  type ThemePreference,
  useDarkTheme,
} from "@pa/result-view";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useState } from "react";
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
import { SHELL_SHORTCUTS } from "./navigation.ts";

export function HeaderTextAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size">): React.ReactElement {
  return <Button className={cn("[&_svg]:size-4", className)} variant="tertiary" {...props} />;
}

export function ViewPageLoading(): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <LoadingMark />
    </div>
  );
}

const preferenceListeners = new Set<(pref: ThemePreference) => void>();

function notifyPreference(next: ThemePreference): void {
  for (const listener of preferenceListeners) listener(next);
}

function useThemePreference(): {
  preference: ThemePreference;
  setPreference: (next: ThemePreference) => void;
  isDark: boolean;
} {
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const isDark = useDarkTheme();

  useEffect(() => {
    const initial = getThemePreference();
    setPreferenceState(initial);
    applyDocumentTheme(initial);
    const listener = (next: ThemePreference) => setPreferenceState(next);
    preferenceListeners.add(listener);
    return () => {
      preferenceListeners.delete(listener);
    };
  }, []);

  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
    notifyPreference(next);
  }, []);

  return { preference, setPreference, isDark };
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  shortLabel: string;
  icon: React.ReactElement;
}> = [
  { value: "system", label: "跟随系统", shortLabel: "自动", icon: <MonitorIcon /> },
  { value: "light", label: "浅色模式", shortLabel: "浅色", icon: <SunIcon /> },
  { value: "dark", label: "深色模式", shortLabel: "深色", icon: <MoonIcon /> },
];

export type ThemeSwitcherProps = {
  value?: ThemePreference;
  onValueChange?: (theme: ThemePreference) => void;
  compact?: boolean;
  className?: string;
};

export function ThemeSwitcher({
  value,
  onValueChange,
  compact = false,
  className,
}: ThemeSwitcherProps): React.ReactElement {
  const store = useThemePreference();
  const current = value ?? store.preference;

  const handleChange = useCallback(
    (next: ThemePreference) => {
      if (onValueChange) {
        onValueChange(next);
      } else {
        store.setPreference(next);
      }
    },
    [onValueChange, store.setPreference],
  );

  return (
    <ToggleGroup
      aria-label="主题外观"
      className={className}
      grow
      size={compact ? "small" : "default"}
      onValueChange={(picked) => {
        if (picked === "system" || picked === "light" || picked === "dark") {
          handleChange(picked);
        }
      }}
      value={current}
    >
      {THEME_OPTIONS.map((option) => (
        <ToggleGroupItem
          aria-label={option.label}
          className="gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0"
          key={option.value}
          title={option.label}
          value={option.value}
        >
          {option.icon}
          <span>{compact ? option.shortLabel : option.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>快捷键</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ul className="space-y-2.5 text-xs">
            {SHELL_SHORTCUTS.map((shortcut) => (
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
