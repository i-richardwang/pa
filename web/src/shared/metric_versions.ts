import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { certifiedUnitsQueryOptions, personalMetricsQueryOptions } from "#/queries";

/** Compare exact references against the viewer's current catalog, never against a version number convention. */
export function useMetricVersions(ids: readonly string[]) {
  const official = useQuery({ ...certifiedUnitsQueryOptions, enabled: ids.length > 0 });
  const certified = useMemo(
    () => new Map(official.data?.map(({ id, version }) => [id, version])),
    [official.data],
  );
  const needsPersonal = ids.some((id) => !certified.has(id));
  const personal = useQuery({
    ...personalMetricsQueryOptions,
    enabled: needsPersonal && !official.isPending,
  });
  return useMemo(() => {
    if (!needsPersonal) return certified;
    if (personal.isPending) return undefined;
    const versions = new Map(certified);
    for (const { id, version } of personal.data ?? []) versions.set(id, version);
    return versions;
  }, [certified, needsPersonal, personal.data, personal.isPending]);
}
