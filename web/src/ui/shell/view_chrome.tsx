import { getThemePreference, setThemePreference, type ThemePreference } from "@pa/result-view";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";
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
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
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
        <Magpie.MenuRadioItem key={option.value} icon={option.icon} value={option.value}>
          {option.label}
        </Magpie.MenuRadioItem>
      ))}
    </Magpie.MenuRadioGroup>
  );
}

function primaryModifierLabel(): string {
  return /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl";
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
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-[360px]" initialFocus={popup} ref={popup}>
        <DialogHeader>
          <DialogTitle>快捷键</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ul className="flex flex-col text-xs">
            {availableShortcuts(copilot).map((shortcut) => (
              <li className="flex h-8 items-center justify-between gap-4" key={shortcut.id}>
                <span className="text-primary">{shortcut.description}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {(shortcut.primaryModifier
                    ? [primaryModifierLabel(), shortcut.key.toUpperCase()]
                    : [shortcut.key]
                  ).map((key) => (
                    <CommandKbd className="inline-flex font-sans" key={`${shortcut.id}:${key}`}>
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
