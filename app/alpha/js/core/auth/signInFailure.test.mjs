import assert from "node:assert/strict";
import test from "node:test";
import { describeSignInFailure, signInFailureText } from "./signInFailure.js";

const answer = (status, body) => ({ status, json: async () => { if (body === undefined) throw new SyntaxError("no json"); return body; } });

test("only a refused email or password is called that", async () => {
  const keyFor = async (status, body) => signInFailureText(await describeSignInFailure(answer(status, body))).key;
  assert.equal(await keyFor(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" }), "account_error_invalid_credentials");
  assert.equal(await keyFor(400, { error: "invalid_grant" }), "account_error_invalid_credentials");
  assert.equal(await keyFor(400, { msg: "Email not confirmed" }), "account_error_email_not_confirmed");
  assert.equal(await keyFor(429, { error_code: "over_request_rate_limit" }), "account_error_rate_limited");
  assert.equal(await keyFor(503), "account_error_service_unavailable");
  assert.equal(await keyFor(403, { code: 403 }), "account_error_generic_retry");
  assert.equal(signInFailureText(new TypeError("Load failed")).key, "account_error_connection_refused");
  assert.equal(signInFailureText(new TypeError("Load failed"), { online: false }).key, "account_error_no_internet");
});

test("the detail is a status and a code, never what the server wrote", async () => {
  const error = await describeSignInFailure(answer(422, { error_code: "captcha_failed", msg: "someone@example.invalid is wrong" }));
  assert.equal(signInFailureText(error).detail, "422 captcha_failed");
  assert.equal((await describeSignInFailure(answer(400, { error: "someone@example.invalid" }))).code, undefined);
});
