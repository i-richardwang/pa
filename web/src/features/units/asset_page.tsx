import { defaultStringifySearch } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";
import { CopyButton, RowMenu, SheetPanel } from "#/ui/index";
import type { AssetPage, UnitsNavigation } from "./units_model";

/** What a page of the details panel is given to work with. */
export type PageProps = {
  inlineTitle?: string;
  id: string;
  /** The version of a metric to show; the current one when absent. */
  version?: string;
  open: (page: AssetPage) => void;
  navigation: UnitsNavigation;
  /** Hands the page to the agent; absent without one. */
  ask?: () => void;
};

/** A page's text over its actions, which stay in reach however long the text is. */
export function PageBody({
  children,
  link,
  menu,
  actions,
}: {
  children: ReactNode;
  link?: string;
  menu?: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <>
      <SheetPanel className="flex min-w-0 flex-col wrap-anywhere">{children}</SheetPanel>
      {link || menu || actions ? (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 px-4 py-4 sm:px-6">
          {link && <CopyButton className="mr-auto" responsiveLabel label="复制链接" value={link} />}
          {menu ? <RowMenu reveal="always">{menu}</RowMenu> : null}
          {actions}
        </footer>
      ) : null}
    </>
  );
}

export function assetLink(
  path: "/units" | "/terms" | "/views" | "/sources",
  search: Record<string, string | undefined>,
): string {
  return `${typeof window === "undefined" ? "" : window.location.origin}${path}${defaultStringifySearch(search)}`;
}

/** A reference inside running text that opens the page of what it names. */
export function InlineLink({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      className="pa-focus cursor-pointer rounded-sm text-left text-interactive-strong underline-offset-4 hover:underline"
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}
