import test from "node:test";
import assert from "node:assert/strict";
import { buildChainScriptArgs, validateChainInput } from "../src/runner/chain.js";

test("buildChainScriptArgs generates valid mode-B arguments", () => {
  const args = buildChainScriptArgs({
    action: "create",
    name: "hk-to-us",
    relayAlias: "hk-relay",
    landingAlias: "us-node-01",
    protocol: "vless",
    relayPort: 10443,
  });
  assert.deepEqual(args, [
    "create",
    "--name",
    "hk-to-us",
    "--relay",
    "hk-relay",
    "--landing",
    "us-node-01",
    "--protocol",
    "vless",
    "--relay-port",
    "10443",
  ]);
});

test("validateChainInput rejects same server or invalid ports", () => {
  assert.throws(
    () =>
      validateChainInput({
        action: "create",
        name: "bad",
        relayAlias: "us1",
        landingAlias: "us1",
      }),
    /不能是同一台/
  );
  assert.throws(
    () =>
      validateChainInput({
        action: "create",
        name: "bad",
        relayAlias: "sg1",
        landingAlias: "us1",
        relayPort: 80,
      }),
    /1024-65535/
  );
});
