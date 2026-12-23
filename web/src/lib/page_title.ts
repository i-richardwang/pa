import { useEffect } from "react";

const SITE = " · PA 人员分析";

/** Names the browser tab after what the page shows, over the name of its route, while it shows it. */
export function usePageTitle(title: string | undefined): void {
  useEffect(() => {
    if (!title) return;
    const route = document.title;
    document.title = `${title}${SITE}`;
    return () => {
      // Another page may have named the tab already.
      if (document.title === `${title}${SITE}`) document.title = route;
    };
  }, [title]);
}
