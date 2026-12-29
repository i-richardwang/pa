import { localAdmin } from "../core/auth.ts";
import { withAccounts } from "./account_store.ts";

const [id, currentEmail, newEmail, extra] = process.argv.slice(2);
if (!id || !currentEmail || !newEmail || extra !== undefined)
  throw new Error("Usage: correct_email <user-id> <current-email> <new-email>");

const member = await withAccounts(({ users }) =>
  users.correctEmail(localAdmin, id, currentEmail, newEmail),
);
console.log(
  `成员 ${member.id} 的邮箱已更正，全部访问凭据已撤销。${member.banned ? "该成员仍处于停用状态。" : ""}`,
);
