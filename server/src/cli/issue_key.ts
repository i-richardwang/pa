import { resolvePrincipalFromUser } from "../core/auth.ts";
import { withAccounts } from "./account_store.ts";
const [email, label = "cli"] = process.argv.slice(2);
if (!email) throw new Error("Usage: issue_key <email> [name]");
const key = await withAccounts(async ({ auth, governance, db, catalog }) => {
  const user = await (await auth.$context).internalAdapter.findUserByEmail(
    email.trim().toLowerCase(),
  );
  return governance.keys.create(resolvePrincipalFromUser(db, user?.user, catalog), label);
});
console.log(key.key);
