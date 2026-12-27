import { CopyIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { copyText } from "#/lib/clipboard";
import { MenuItem, RowMenu, SheetPanel, toastManager } from "#/ui/index";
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
  /** Keep the graph open while following references. */
  graph?: { expanded: boolean; toggle: () => void };
};

/** A page's text over its actions, which stay in reach however long the text is. */
export function PageBody({
  children,
  menu,
  actions,
}: {
  children: ReactNode;
  menu?: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <>
      <SheetPanel className="flex min-w-0 flex-col wrap-anywhere">{children}</SheetPanel>
      {menu || actions ? (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 px-4 py-4 sm:px-6">
          {menu ? (
            <RowMenu className="mr-auto" reveal="always">
              {menu}
            </RowMenu>
          ) : null}
          {actions}
        </footer>
      ) : null}
    </>
  );
}

export function CopyIdItem({ id }: { id: string }): ReactElement {
  return (
    <MenuItem
      onClick={() =>
        void copyText(id).then((copied) =>
          toastManager.add(
            copied
              ? { type: "success", title: "已复制标识", description: id }
              : { type: "error", title: "复制失败", description: id },
          ),
        )
      }
      icon={<CopyIcon />}
    >
      复制标识
    </MenuItem>
  );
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
