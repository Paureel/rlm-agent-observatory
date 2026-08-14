import assert from "node:assert/strict";
import test from "node:test";

import {
  bridgeChildEnvironment,
  bridgeNodeOptions,
  bridgeRestartDelay,
} from "./bridge-supervisor.js";

test("bridge heap options default to 8 GB and replace a smaller inherited limit", () => {
  assert.equal(bridgeNodeOptions("--trace-warnings"), "--trace-warnings --max-old-space-size=8192");
  assert.equal(
    bridgeNodeOptions("--max-old-space-size=4096 --trace-warnings"),
    "--trace-warnings --max-old-space-size=8192",
  );
  assert.equal(bridgeNodeOptions("", "12288"), "--max-old-space-size=12288");
  assert.equal(bridgeNodeOptions("", "invalid"), "--max-old-space-size=8192");
});

test("bridge child environment always applies the configured heap limit", () => {
  const environment = bridgeChildEnvironment({
    NODE_OPTIONS: "--trace-warnings --max-old-space-size=4096",
    RECURSOPUS_BRIDGE_HEAP_MB: "12288",
  });
  assert.equal(
    environment.NODE_OPTIONS,
    "--trace-warnings --max-old-space-size=12288",
  );
});

test("bridge restart backoff is bounded", () => {
  assert.equal(bridgeRestartDelay(1), 500);
  assert.equal(bridgeRestartDelay(2), 1_000);
  assert.equal(bridgeRestartDelay(7), 30_000);
  assert.equal(bridgeRestartDelay(100), 30_000);
});
