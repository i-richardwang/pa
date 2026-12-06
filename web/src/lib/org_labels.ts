import type { CatalogDto, OrgSelection } from "@pa/semantic";

export function orgSelectionLabels(
  selection: OrgSelection | null | undefined,
  directory: CatalogDto["org_directory"] | null | undefined,
  unknownDepartment: (id: string) => string = (id) => id,
): string[] {
  return [
    ...(selection?.organizations ?? []),
    ...(selection?.department_ids ?? []).map(
      (id) =>
        directory?.departments.find((department) => department.department_id === id)
          ?.department_name ?? unknownDepartment(id),
    ),
  ];
}
