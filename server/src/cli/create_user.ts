import { localAdmin } from "../core/auth.ts";
import { withAccounts } from "./account_store.ts";

const [email, name, role = "viewer"] = process.argv.slice(2);
if (!email || !name || !process.env.PA_USER_PASSWORD)
  throw new Error("Usage: PA_USER_PASSWORD=... create_user <email> <name> [viewer|analyst|admin]");
const user = await withAccounts(({ governance }) =>
  governance.users.create(localAdmin, {
    email,
    name,
    role,
    password: process.env.PA_USER_PASSWORD,
    orgScope: role === "admin" ? { kind: "all" } : { kind: "scoped" },
  }),
);
console.log(user.id);
