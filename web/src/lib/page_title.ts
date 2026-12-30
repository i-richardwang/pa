import { PRODUCT_NAME } from "@pa/kernel/protocol";
import { useEffect } from "react";

export { PRODUCT_NAME };
const SITE = ` · ${PRODUCT_NAME}`;

/** Joins page-level segments with the product name for `<title>` metadata. */
export function pageTitle(...parts: readonly (string | null | undefined)[]): string {
  return [...parts.filter((part): part is string => Boolean(part)), PRODUCT_NAME].join(" · ");
}
let baseTitle: string | undefined;
let fallbackTitle: string | undefined;
const overrides = new Map<symbol, string>();

function syncDocumentTitle(): void {
  if (typeof document === "undefined") return;
  let active: string | undefined;
  for (const title of overrides.values()) active = title;
  if (active) {
    document.title = `${active}${SITE}`;
  } else if (baseTitle) {
    document.title = `${baseTitle}${SITE}`;
  } else if (fallbackTitle !== undefined) {
    document.title = fallbackTitle;
    fallbackTitle = undefined;
  }
}

/** Names the browser tab after the active route when no specific object overrides it. */
export function useRoutePageTitle(title: string | undefined): void {
  useEffect(() => {
    baseTitle = title;
    fallbackTitle = undefined;
    syncDocumentTitle();
    return () => {
      if (baseTitle === title) baseTitle = undefined;
    };
  }, [title]);
}

/** Names the browser tab after what the page shows, over the name of its route, while it shows it. */
export function usePageTitle(title: string | undefined): void {
  useEffect(() => {
    if (!title) return;
    if (baseTitle === undefined && overrides.size === 0 && typeof document !== "undefined") {
      fallbackTitle = document.title;
    }
    const owner = Symbol();
    overrides.set(owner, title);
    syncDocumentTitle();
    return () => {
      overrides.delete(owner);
      syncDocumentTitle();
    };
  }, [title]);
}
