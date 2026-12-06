import type { OrgSelection } from "@pa/semantic";

export type BoardOrgOverride =
  | { kind: "inherit" }
  | { kind: "clear" }
  | { kind: "apply"; org: OrgSelection };
