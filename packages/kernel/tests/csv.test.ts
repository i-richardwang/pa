import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeCsv } from "../src/protocol/csv.ts";

test("CSV quotes multiline cells and neutralizes formulas without changing negative numbers", () => {
  assert.equal(
    encodeCsv([
      ['a,"b"\nc', null, true, -2],
      [" =1", "\tX", "＋cmd", "staff@example.test"],
    ]),
    '\uFEFF"a,""b""\nc",,是,-2\r\n\' =1,\'\tX,\'＋cmd,staff@example.test\r\n',
  );
});
