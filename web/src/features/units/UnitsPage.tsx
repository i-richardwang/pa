import { useVisitState, useVisitBookmark } from "#/shared/visit_history";
import { type ReactElement, useMemo } from "react";
import { TextTab, TextTabs, TextTabsList, useDetachedTabs, useSetTitlebarTabs } from "#/ui/index";
import type { TabFrame } from "#/shared/assets/list_kit";
import { MetricsTab } from "./MetricsTab";
import { PersonalTab } from "./PersonalTab";
import { SourcesTab } from "./SourcesTab";
import { TermsTab } from "./TermsTab";
import { UNITS_TABS, type UnitsNavigation, type UnitsTab } from "#/shared/assets/units_model";

const METRICS = UNITS_TABS.filter(({ value }) => value === "certified" || value === "personal");
export function UnitsPage({
  term,
  linked,
  tab,
  onTabChange,
  navigation,
}: {
  term?: string;
  linked?: TabFrame["linked"];
  tab: UnitsTab;
  onTabChange?: (tab: UnitsTab) => void;
  navigation: UnitsNavigation;
}): ReactElement {
  const [keyword, setKeyword] = useVisitState("catalog.search", "");

  const { tabProps, panelProps } = useDetachedTabs(tab);

  const metrics = tab === "certified" || tab === "personal";
  const scopes = metrics ? METRICS : null;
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
            <TextTabsList aria-label="指标范围" placement="titlebar">
              {scopes.map((entry) => (
                <TextTab key={entry.value} value={entry.value} {...tabProps(entry.value)}>
                  {entry.label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
        ),
      [onTabChange, tab, tabProps, scopes],
    ),
  );

  const frame: TabFrame = {
    linked,
    bookmark: useVisitBookmark(tab),
    keyword,
    onKeyword: setKeyword,
    panelProps: scopes ? panelProps : {},
  };
  const shared = { frame, navigation };
  switch (tab) {
    case "certified":
      return <MetricsTab {...shared} />;
    case "personal":
      return <PersonalTab {...shared} />;
    case "terms":
      return <TermsTab {...shared} linked={term} onCloseLinked={() => onTabChange?.("terms")} />;
    case "sources":
      return <SourcesTab {...shared} />;
  }
}
