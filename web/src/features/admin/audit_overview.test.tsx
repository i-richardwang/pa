import { expect, test } from "bun:test";
import type { KernelAuditOverview } from "@pa/server/console-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { AuditOverview } from "./AuditOverview";

const counts = { count: 3, errors: 0, avg_duration_ms: 12 };

const overviewOf = (members: number): KernelAuditOverview => ({
  overview: { ...counts, active_users: members },
  by_action: [],
  by_user: Array.from({ length: members }, (_, index) => ({
    ...counts,
    user_id: `u${index}`,
    user_name: `成员${index}`,
    user_email: `u${index}@example.test`,
  })),
  error_groups: [],
  friction: { unknown_references: [], empty_queries: [], zero_hit_searches: [] },
  recent: [],
  recent_total: 0,
  source_titles: {},
});

const membersShown = (html: string): number => new Set(html.match(/成员\d+/g)).size;

test("排行先列前几名并写明总数，只多一名时直接列全", () => {
  const long = renderToStaticMarkup(<AuditOverview data={overviewOf(12)} onOpen={() => {}} />);
  expect(membersShown(long)).toBe(8);
  expect(long).toContain("显示全部 12 项");

  const short = renderToStaticMarkup(<AuditOverview data={overviewOf(9)} onOpen={() => {}} />);
  expect(membersShown(short)).toBe(9);
  expect(short).not.toContain("显示全部");
});
