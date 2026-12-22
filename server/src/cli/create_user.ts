import { parseArgs } from "node:util";
import { localAdmin } from "../core/auth.ts";
import { withAccounts } from "./account_store.ts";

const repeated = { type: "string", multiple: true } as const;
const {
  positionals: [email, name, role = "viewer"],
  values: { org, dept, sensitivity, drilldown },
} = parseArgs({
  allowPositionals: true,
  options: { org: repeated, dept: repeated, sensitivity: repeated, drilldown: { type: "boolean" } },
});
if (!email || !name || !process.env.PA_USER_PASSWORD)
  throw new Error(
    "Usage: PA_USER_PASSWORD=... create_user <email> <name> [viewer|analyst|admin] [--org name] [--dept id] [--sensitivity id] [--drilldown]",
  );
const user = await withAccounts(({ users }) =>
  users.create(localAdmin, {
    email,
    name,
    role,
    password: process.env.PA_USER_PASSWORD,
    orgScope:
      role === "admin" && !org && !dept
        ? { kind: "all" }
        : { kind: "scoped", organizations: org, department_ids: dept },
    sensitiveScopes: sensitivity,
    allowDrilldown: drilldown,
  }),
);
console.log(user.id);
