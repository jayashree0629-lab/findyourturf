import test from "node:test";
import assert from "node:assert/strict";
import { describeBackend } from "../src/components/admin/backendTarget.js";

test("a local address is described as the local computer", () => {
  for (const url of ["http://127.0.0.1:5015", "http://localhost:5000", "http://[::1]:5000"]) {
    const t = describeBackend(url);
    assert.equal(t.local, true, url);
    assert.match(t.label, /^Local computer/);
  }
  assert.equal(describeBackend("http://127.0.0.1:5015").host, "127.0.0.1:5015");
});

test("any other address is described as a remote server, never as local", () => {
  const t = describeBackend("https://example-api.onrender.com");
  assert.equal(t.local, false);
  assert.equal(t.label, "Remote server");
  assert.equal(t.host, "example-api.onrender.com");
  // a look-alike must not be treated as local
  assert.equal(describeBackend("https://localhost.evil.example").local, false);
});

test("a broken address is reported as unknown instead of throwing", () => {
  assert.equal(describeBackend("not a url").label, "Unknown");
  assert.equal(describeBackend(undefined).label, "Unknown");
});
