import type { FieldGrantSummary } from "@pa/server/console-protocol";
import { Hint, MetaList } from "#/ui/index";

export function FieldGrants({ grants }: { grants: readonly FieldGrantSummary[] }) {
  if (!grants.length) return <Hint>所选权限包未授予当前数据表的访问权限。</Hint>;
  return (
    <ul className="flex flex-col gap-3">
      {grants.map((grant) => (
        <li key={grant.id} className="space-y-1.5 wrap-anywhere">
          <div className="text-sm font-medium text-primary">{grant.title}</div>
          <MetaList
            items={[
              { label: "仅汇总", value: grant.analysis.join("、") },
              { label: "可看明细", value: grant.records.join("、") },
            ]}
          />
          {!grant.analysis.length && !grant.records.length && <Hint>仅可统计总量</Hint>}
        </li>
      ))}
    </ul>
  );
}
