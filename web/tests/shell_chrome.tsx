import type { ReactElement, ReactNode } from "react";
import { ShellChromeProvider, useTitlebarActions, useTitlebarTitle } from "../src/ui/index";

function Titlebar(): ReactElement {
  return (
    <header>
      {useTitlebarTitle()}
      {useTitlebarActions()}
    </header>
  );
}

/** Shows what a page puts in the title bar, which the console's shell otherwise does. */
export function ShellChrome({ children }: { children: ReactNode }): ReactElement {
  return (
    <ShellChromeProvider>
      <Titlebar />
      {children}
    </ShellChromeProvider>
  );
}
