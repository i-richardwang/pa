import { BookOpenIcon, CompassIcon, LayoutDashboardIcon, SettingsIcon } from "lucide-react";
import type * as React from "react";
import type { NavIconName } from "./navigation.ts";

const NAV_ICONS = {
  studio: CompassIcon,
  boards: LayoutDashboardIcon,
  units: BookOpenIcon,
  admin: SettingsIcon,
} as const satisfies Record<NavIconName, React.ElementType>;

export function NavIcon({ name }: { name: NavIconName }): React.ReactElement {
  const Icon = NAV_ICONS[name];
  return <Icon />;
}
