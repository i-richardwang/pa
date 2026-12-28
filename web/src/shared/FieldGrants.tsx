import type { FieldGrantSummary } from "@pa/server/console-protocol";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import { Hint, Magpie, MetaList } from "#/ui/index";

function GrantFields({ grant }: { grant: FieldGrantSummary }) {
  return (
    <MetaList
      className="wrap-anywhere"
      items={[
        { label: "仅汇总", value: grant.analysis.join("、") },
        { label: "可看明细", value: grant.records.join("、") },
      ]}
    />
  );
}

function GrantRow({ grant, collapsible }: { grant: FieldGrantSummary; collapsible: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const counts = [
    grant.analysis.length && `仅汇总 ${grant.analysis.length} 项`,
    grant.records.length && `可看明细 ${grant.records.length} 项`,
  ]
    .filter(Boolean)
    .join(" · ");
  const title = <span className="font-medium text-sm wrap-anywhere">{grant.title}</span>;
  if (!counts || !collapsible) {
    return (
      <Magpie.Row>
        {title}
        {counts ? <GrantFields grant={grant} /> : <Hint>仅可统计总量</Hint>}
      </Magpie.Row>
    );
  }
  return (
    <Magpie.Row>
      <div className="flex items-center gap-2">
        <div className="flex flex-1 min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <Magpie.RowButton
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-description={counts}
            onClick={() => setOpen(!open)}
          >
            {title}
          </Magpie.RowButton>
          <span className="text-secondary text-xs tabular-nums">{counts}</span>
        </div>
        <ChevronDownIcon
          aria-hidden
          className={`size-3.5 shrink-0 text-secondary ${open ? "rotate-180" : ""}`}
        />
      </div>
      {open && (
        <div id={id} className="relative pt-2">
          <GrantFields grant={grant} />
        </div>
      )}
    </Magpie.Row>
  );
}

export function FieldGrants({ grants }: { grants: readonly FieldGrantSummary[] }) {
  if (!grants.length) return <Hint>所选权限包未授予当前数据表的访问权限。</Hint>;
  const collapsible = grants.length > 3;
  return (
    <div
      className="rounded-xl"
      data-frame={collapsible ? "rows" : undefined}
      data-expandable-list={collapsible || undefined}
    >
      <Magpie.RowList>
        {grants.map((grant) => (
          <GrantRow key={grant.id} grant={grant} collapsible={collapsible} />
        ))}
      </Magpie.RowList>
    </div>
  );
}
