import { type ReactElement, useMemo, useState } from "react";
import { TextTab, TextTabs, TextTabsList, useDetachedTabs, useSetTitlebarTabs } from "#/ui/index";
import type { TabFrame } from "./list_kit";
import { MetricsTab } from "./MetricsTab";
import { PersonalTab } from "./PersonalTab";
import { SavedViewsTab } from "./SavedViewsTab";
import { SourcesTab } from "./SourcesTab";
import { TermsTab } from "./TermsTab";
import { UNITS_TABS, type UnitsNavigation, type UnitsTab } from "./units_model";
import { ViewsTab } from "./ViewsTab";

const METRICS = UNITS_TABS.filter(({ value }) => value === "certified" || value === "personal");
const VIEWS = UNITS_TABS.filter(({ value }) => value === "views" || value === "artifacts");

export function UnitsPage({
  term,
  tab,
  onTabChange,
  navigation,
}: {
  term?: string;
  tab: UnitsTab;
  onTabChange?: (tab: UnitsTab) => void;
  navigation: UnitsNavigation;
}): ReactElement {
  const [keyword, setKeyword] = useState("");
  const [picked, setPicked] = useState<readonly string[]>();
  const { tabProps, panelProps } = useDetachedTabs(tab);

  const metrics = tab === "certified" || tab === "personal";
  const library = tab === "views" || tab === "artifacts";
  const scopes = metrics ? METRICS : library ? VIEWS : null;
  useSetTitlebarTabs(
    useMemo(
      () =>
        scopes && (
          <TextTabs
            onValueChange={(next) => {
              const entry = scopes.find((item) => item.value === next);
              if (entry) onTabChange?.(entry.value);
            }}
            value={tab}
          >
            <TextTabsList aria-label={metrics ? "指标范围" : "视图范围"} placement="titlebar">
              {scopes.map((entry) => (
                <TextTab key={entry.value} value={entry.value} {...tabProps(entry.value)}>
                  {entry.label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
        ),
      [onTabChange, tab, tabProps, scopes, metrics],
    ),
  );

  const frame: TabFrame = { keyword, onKeyword: setKeyword, panelProps: scopes ? panelProps : {} };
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
      return <TermsTab {...shared} linked={term} onCloseLinked={() => onTabChange?.("terms")} />;
    case "sources":
      return <SourcesTab {...shared} />;
  }
}
