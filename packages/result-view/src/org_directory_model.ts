import type { KernelOrgDepartment, KernelOrgDirectoryView } from "@pa/kernel/protocol";

export type OrgDepartmentChildren = Map<string | null, KernelOrgDepartment[]>;

export const ORG_HISTORY_ATTRIBUTION_NOTE =
  "按各历史时期实际归属生效；下属部门调入前或调出后的历史不包含在上级范围内。";

export interface OrgDirectoryModel {
  byId: Map<string, KernelOrgDepartment>;
  children: OrgDepartmentChildren;
  orgSet: Set<string>;
  representedOrgs: Set<string>;
  standaloneOrgs: string[];
  hasUnifiedOrgNodes: boolean;
}

/** Builds a unified tree index: orgs represented by tree nodes live in the tree; others remain standalone. */
export function buildOrgDirectoryModel(
  directory: KernelOrgDirectoryView | null | undefined,
): OrgDirectoryModel {
  const organizations = directory?.organizations ?? [];
  const departments = directory?.departments ?? [];
  const orgSet = new Set(organizations);
  const byId = new Map(departments.map((dept) => [dept.department_id, dept]));
  const children: OrgDepartmentChildren = new Map();
  const representedOrgs = new Set<string>();

  for (const dept of departments) {
    if (dept.represents_org && orgSet.has(dept.represents_org)) {
      representedOrgs.add(dept.represents_org);
    }
    const parentId = dept.parent_id !== null && byId.has(dept.parent_id) ? dept.parent_id : null;
    const list = children.get(parentId);
    if (list) list.push(dept);
    else children.set(parentId, [dept]);
  }

  const standaloneOrgs = organizations.filter((org) => !representedOrgs.has(org));
  return {
    byId,
    children,
    orgSet,
    representedOrgs,
    standaloneOrgs,
    hasUnifiedOrgNodes: representedOrgs.size > 0,
  };
}

/** The organization this tree node represents, when present in the viewer's organization list. */
export function representedOrgOf(
  dept: KernelOrgDepartment,
  orgSet: ReadonlySet<string>,
): string | undefined {
  return dept.represents_org && orgSet.has(dept.represents_org) ? dept.represents_org : undefined;
}

/** Whether a tree node itself is explicitly selected in `organizations` (if representing an org) or `department_ids`. */
export function isNodeExplicitlySelected(
  dept: KernelOrgDepartment,
  selectedOrgs: ReadonlySet<string>,
  selectedDepts: ReadonlySet<string>,
  orgSet: ReadonlySet<string>,
): boolean {
  const rep = representedOrgOf(dept, orgSet);
  return rep !== undefined ? selectedOrgs.has(rep) : selectedDepts.has(dept.department_id);
}

/** Whether a node representing an org is still held in legacy `department_ids`. */
export function isLegacyRepresentedDeptSelected(
  dept: KernelOrgDepartment,
  selectedDepts: ReadonlySet<string>,
  orgSet: ReadonlySet<string>,
): boolean {
  return representedOrgOf(dept, orgSet) !== undefined && selectedDepts.has(dept.department_id);
}

/** Whether any visible ancestor along `parent_id` is canonically selected. */
export function hasSelectedAncestor(
  dept: KernelOrgDepartment,
  byId: ReadonlyMap<string, KernelOrgDepartment>,
  selectedOrgs: ReadonlySet<string>,
  selectedDepts: ReadonlySet<string>,
  orgSet: ReadonlySet<string>,
): boolean {
  const visited = new Set<string>([dept.department_id]);
  let parentId = dept.parent_id;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const ancestor = byId.get(parentId);
    if (!ancestor) break;
    if (isNodeExplicitlySelected(ancestor, selectedOrgs, selectedDepts, orgSet)) {
      return true;
    }
    parentId = ancestor.parent_id;
  }
  return false;
}

export function matchesOrgNode(dept: KernelOrgDepartment, query: string): boolean {
  return [dept.department_name, dept.department_id, dept.tier_label, dept.represents_org].some(
    (s) => s?.toLowerCase().includes(query),
  );
}

export interface OrgTreeSearchResult {
  children: OrgDepartmentChildren;
  matchedCount: number;
  totalMatches: number;
  truncated: boolean;
}

/** Searches tree nodes by match count (ancestors do not consume match quota) and keeps full ancestor chains unfolded. */
export function searchOrgTree(
  byId: ReadonlyMap<string, KernelOrgDepartment>,
  query: string,
  limit: number,
): OrgTreeSearchResult {
  const maxMatches = Math.max(1, limit);
  const visible = new Map<string, KernelOrgDepartment>();
  let matchedCount = 0;
  let totalMatches = 0;
  for (const dept of byId.values()) {
    if (!matchesOrgNode(dept, query)) continue;
    totalMatches += 1;
    if (matchedCount >= maxMatches) continue;
    matchedCount += 1;
    const branch: KernelOrgDepartment[] = [];
    const seen = new Set<string>();
    for (
      let node: KernelOrgDepartment | undefined = dept;
      node && !visible.has(node.department_id) && !seen.has(node.department_id);
      node = node.parent_id === null ? undefined : byId.get(node.parent_id)
    ) {
      seen.add(node.department_id);
      branch.push(node);
    }
    for (const item of branch.reverse()) {
      visible.set(item.department_id, item);
    }
  }
  const children: OrgDepartmentChildren = new Map();
  for (const dept of visible.values()) {
    const parentId = dept.parent_id !== null && visible.has(dept.parent_id) ? dept.parent_id : null;
    const list = children.get(parentId);
    if (list) list.push(dept);
    else children.set(parentId, [dept]);
  }
  return {
    children,
    matchedCount,
    totalMatches,
    truncated: totalMatches > matchedCount,
  };
}

/** Counts all rows visible under the currently expanded branches. */
export function countVisibleOrgRows(
  children: OrgDepartmentChildren,
  byId: ReadonlyMap<string, KernelOrgDepartment>,
  expanded: ReadonlySet<string>,
): number {
  let count = children.get(null)?.length ?? 0;
  for (const id of expanded) {
    const node = byId.get(id);
    if (!node) continue;
    const visited = new Set<string>([id]);
    let parent = node.parent_id;
    while (parent !== null && !visited.has(parent) && byId.has(parent) && expanded.has(parent)) {
      visited.add(parent);
      parent = byId.get(parent)!.parent_id;
    }
    if (parent === null || !byId.has(parent)) {
      count += children.get(id)?.length ?? 0;
    }
  }
  return count;
}

export function* visibleOrgRows(
  children: OrgDepartmentChildren,
  expanded?: ReadonlySet<string>,
  parent: string | null = null,
  depth = 0,
): Generator<{ dept: KernelOrgDepartment; depth: number }> {
  for (const dept of children.get(parent) ?? []) {
    yield { dept, depth };
    if (!expanded || expanded.has(dept.department_id)) {
      yield* visibleOrgRows(children, expanded, dept.department_id, depth + 1);
    }
  }
}
