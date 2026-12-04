import type { ReactNode } from "react";
import type { RouteKey } from "../router";

export type NavEntry = { key: RouteKey; label: string; icon?: ReactNode };
