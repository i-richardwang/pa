import { ResultControls } from "@pa/result-view/controls";
import type { ReactNode } from "react";
import { QueryToolbar, QueryToolbarButton } from "./kit/query_toolbar";
import { TooltipProvider } from "./primitives/tooltip";
import { SearchInput } from "./kit/search_input";
import { CHINESE } from "./primitives/magpie/components/ui/contract/labels-zh";
import { UiScope } from "./primitives/magpie/components/ui/contract/provider";
import { Spinner } from "./primitives/magpie/components/ui/cromma/spinner";

const controls = { SearchInput, Spinner, Toolbar: QueryToolbar, ToolbarButton: QueryToolbarButton };

/** Keep this entry point small: the standalone card includes every dependency in its HTML. */
export function ResultSurface({ children }: { children: ReactNode }) {
  return (
    <UiScope labels={CHINESE}>
      <TooltipProvider timeout={300}>
        <ResultControls value={controls}>{children}</ResultControls>
      </TooltipProvider>
    </UiScope>
  );
}
