import assert from "node:assert/strict";
import test from "node:test";
import { scrubEnvironment, validateEnvironmentAllowlist } from "../src/environment.ts";

test("leg environment is allowlisted and always strips kcap", () => {
  const result = scrubEnvironment({
    PATH: "/usr/bin",
    HOME: "/home/test",
    OPENROUTER_API_KEY: "secret",
    KCAP_TOKEN: "must-not-leak",
    UNRELATED: "hidden",
  }, ["OPENROUTER_API_KEY", "KCAP_TOKEN"]);

  assert.equal(result.PATH, "/usr/bin");
  assert.equal(result.OPENROUTER_API_KEY, "secret");
  assert.equal(result.KCAP_TOKEN, undefined);
  assert.equal(result.UNRELATED, undefined);
  assert.throws(() => validateEnvironmentAllowlist(["KCAP_TOKEN"]), /cannot be passed/);
});
