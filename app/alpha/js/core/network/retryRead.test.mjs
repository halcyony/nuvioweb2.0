import test from "node:test";
import assert from "node:assert/strict";
import { retryRead } from "./retryRead.js";

test("a dropped download is asked for again, but not forever", async () => {
  let calls = 0;
  assert.equal(await retryRead(async () => { if (++calls < 3) throw new Error("dropped"); return "ok"; }, [1, 1]), "ok");
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retryRead(async () => { calls += 1; throw new Error("down"); }, [1, 1]), /down/);
  assert.equal(calls, 3);
});
