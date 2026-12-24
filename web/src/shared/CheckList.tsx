import {
  type Definition,
  dotted,
  formatExactValue,
  type MeasureDef,
  type OrgScope,
  type ParamDef,
  periodText,
} from "@pa/kernel/protocol";
import { clockSummary } from "@pa/result-view";
import type { CertificationEvidence } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { orgDirectoryQueryOptions, workspaceQueryOptions } from "#/queries";
import { formatParamDefault } from "./catalog";
import { groupText } from "./certify";

type Departments = readonly { department_id: string; department_name: string }[];

/** Every organization and department of a scope by name: evidence never says just how many. */
function scopeText(scope: OrgScope, departments: Departments): string {
  if (scope.kind === "all") return "全部组织";
  const { organizations = [], department_ids = [] } = scope;
  const names = department_ids.map(
    (id) => departments.find((d) => d.department_id === id)?.department_name ?? id,
  );
  return [...organizations, ...names].join("、") || "空范围";
}

/** The last place a figure was given to, in the unit it reads in. */
function precisionText(decimals: number, rate: boolean): string {
  const shown = decimals - (rate ? 2 : 0);
  if (shown > 0) return `精确到 ${shown} 位小数`;
  return rate ? `精确到 ${10 ** -shown}%` : "精确到个位";
}

/**
 * The value on record, in the unit of its column: one from elsewhere as precisely as it was written
 * there and no more, the system's own to its last digit.
 */
function figureText(
  evidence: CertificationEvidence,
  column: Partial<Pick<MeasureDef, "quantity">>,
): { text: string; basis: string } {
  if (evidence.basis === "snapshot")
    return { text: formatExactValue(evidence.value, column), basis: "回归快照" };
  const { expect, decimals } = evidence;
  return {
    text: formatExactValue(expect, column, decimals),
    basis: `外部核对，${precisionText(decimals, column.quantity === "rate")}`,
  };
}

/** The figures a metric is certified on, and whether each came from elsewhere or from itself. */
export function CheckList({
  evidence,
  reading,
  params,
}: {
  evidence: readonly CertificationEvidence[];
  /** Names the columns the figures stand in, and the unit each reads in. */
  reading: Pick<Definition, "measures">;
  params: readonly ParamDef[];
}): ReactElement {
  const sources = useQuery(workspaceQueryOptions).data?.sources ?? [];
  const byDepartment = evidence.some(
    ({ figure: { org_scope } }) => org_scope.kind === "scoped" && org_scope.department_ids?.length,
  );
  const directory = useQuery({ ...orgDirectoryQueryOptions, enabled: byDepartment });
  const departments = directory.data?.departments ?? [];
  /** Where a figure stands: when, in which row, under which parameters and for whom. */
  const placeOf = ({ clock, row_where = {}, params: bound, org_scope }: Figure) =>
    dotted([
      clockSummary(clock, []),
      ...Object.values(row_where).map((value) =>
        typeof value === "string" ? periodText(value) : groupText(value),
      ),
      ...params.flatMap((param) =>
        param.name in bound
          ? [`${param.title} ${formatParamDefault(param, sources, bound[param.name])}`]
          : [],
      ),
      scopeText(org_scope, departments),
    ]);
  return (
    <ul className="flex flex-col gap-2 text-xs leading-5">
      {evidence.map((item) => {
        const { figure, basis } = item;
        const measure = reading.measures.find(({ key }) => key === figure.column);
        const value = figureText(item, measure ?? {});
        return (
          <li data-evidence={basis} key={JSON.stringify([basis, figure])}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words">{measure?.title ?? figure.column}</span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="tabular-nums">{value.text}</span>
                <span className="text-secondary">{value.basis}</span>
              </span>
            </div>
            <p className="break-words text-secondary">{placeOf(figure)}</p>
          </li>
        );
      })}
    </ul>
  );
}

type Figure = CertificationEvidence["figure"];
