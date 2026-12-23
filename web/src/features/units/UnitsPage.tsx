import { type ReactElement, useCallback, useMemo, useState } from "react";
import { TextTab, TextTabs, TextTabsList, useDetachedTabs, useSetTitlebarTabs } from "#/ui/index";
import type { TabFrame } from "./list_kit";
import { MetricsTab } from "./MetricsTab";
import { PersonalTab } from "./PersonalTab";
import { SavedViewsTab } from "./SavedViewsTab";
import { SourcesTab } from "./SourcesTab";
import { TermsTab } from "./TermsTab";
import { UNITS_TABS, type UnitsNavigation, type UnitsTab } from "./units_model";
import { ViewsTab } from "./ViewsTab";

export function UnitsPage({
  term,
  tab,
  onTabChange,
  navigation,
}: {
  term?: string;
  tab: UnitsTab;
  onTabChange: (tab: UnitsTab) => void;
  navigation: UnitsNavigation;
}): ReactElement {
  const [keyword, setKeyword] = useState("");
  const [picked, setPicked] = useState<readonly string[]>();
  const { tabProps, panelProps } = useDetachedTabs(tab);
  const revealTab = useCallback((node: HTMLButtonElement | null) => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  useSetTitlebarTabs(
    useMemo(
      () => (
        <TextTabs
          onValueChange={(next) => {
            const entry = UNITS_TABS.find((item) => item.value === next);
            if (entry) onTabChange(entry.value);
          }}
          value={tab}
        >
          <TextTabsList aria-label="指标字典" placement="titlebar">
            {UNITS_TABS.map((entry) => (
              <TextTab
                // Brought into view clear of the fade at the edge of the narrow title bar.
                className="scroll-mx-8"
                key={entry.value}
                ref={entry.value === tab ? revealTab : undefined}
                value={entry.value}
                {...tabProps(entry.value)}
              >
                {entry.label}
              </TextTab>
            ))}
          </TextTabsList>
        </TextTabs>
      ),
      [onTabChange, revealTab, tab, tabProps],
    ),
  );

  const frame: TabFrame = { keyword, onKeyword: setKeyword, panelProps };
  const shared = { frame, navigation };
  switch (tab) {
    case "views":
      return <ViewsTab {...shared} />;
    case "certified":
      return <MetricsTab {...shared} onPick={setPicked} picked={picked} />;
    case "personal":
      return <PersonalTab {...shared} />;
    case "artifacts":
      return <SavedViewsTab {...shared} />;
    case "terms":
      return <TermsTab {...shared} linked={term} onCloseLinked={() => onTabChange("terms")} />;
    case "sources":
      return <SourcesTab {...shared} />;
  }
}
