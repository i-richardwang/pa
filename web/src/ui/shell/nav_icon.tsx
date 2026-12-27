import {
  BookAIcon,
  BookmarkIcon,
  DatabaseIcon,
  UsersIcon,
  ShieldCheckIcon,
  FileClockIcon,
  BookMarkedIcon,
  DatabaseZapIcon,
  BookOpenIcon,
  CompassIcon,
  LayoutDashboardIcon,
  SettingsIcon,
} from "lucide-react";
import type * as React from "react";
import type { NavIconName } from "./navigation.ts";

const NAV_ICONS = {
  studio: CompassIcon,
  boards: LayoutDashboardIcon,
  units: BookOpenIcon,
  admin: SettingsIcon,
  views: BookmarkIcon,
  terms: BookAIcon,
  sources: DatabaseIcon,
  "admin-users": UsersIcon,
  "admin-packs": ShieldCheckIcon,
  "admin-governance": DatabaseZapIcon,
  "admin-terms": BookMarkedIcon,
  "admin-audit": FileClockIcon,
} as const satisfies Record<NavIconName, React.ElementType>;

export function NavIcon({ name }: { name: NavIconName }): React.ReactElement {
  const Icon = NAV_ICONS[name];
  return <Icon />;
}
