// Adversarial tests for examples/host.mjs (WASM-07): an untrusted
// module must not hang, OOM, or crash the host example.
// Run: node --test examples/host.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = fileURLToPath(new URL('./host.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'wasm-host-'));

function uleb(n) {
  const out = [];
  do {
    let byte = n & 0x7f;
    n >>= 7;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return out;
}
function section(id, body) {
  return [id, ...uleb(body.length), ...body];
}
function vec(items) {
  return [...uleb(items.length), ...items.flat()];
}
function name(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  return [...uleb(bytes.length), ...bytes];
}

// Minimal guest: memory (initial, maximum?), __wasm_call_ctors,
// sandbox_abi_version, sandbox_action_valid. ctorBody lets a test
// make the constructors loop forever.
function guest({ maximum = 256, ctorBody = [0x0b], exports = true } = {}) {
  const types = section(1, vec([
    [0x60, 0x00, 0x00],             // () -> ()
    [0x60, 0x00, 0x01, 0x7f],       // () -> i32
    [0x60, 0x01, 0x7f, 0x01, 0x7f], // (i32) -> i32
  ]));
  const functions = section(3, vec([[0x00], [0x01], [0x02]]));
  const memory = section(5, vec([
    maximum === null ? [0x00, 0x01] : [0x01, 0x01, ...uleb(maximum)],
  ]));
  const exportSection = exports
    ? section(7, vec([
        [...name('memory'), 0x02, 0x00],
        [...name('__wasm_call_ctors'), 0x00, 0x00],
        [...name('sandbox_abi_version'), 0x00, 0x01],
        [...name('sandbox_action_valid'), 0x00, 0x02],
      ]))
    : section(7, vec([[...name('memory'), 0x02, 0x00]]));
  const code = section(10, vec([
    [...uleb(ctorBody.length + 1), 0x00, ...ctorBody],
    [0x04, 0x00, 0x41, 0x03, 0x0b],       // i32.const 3
    [0x04, 0x00, 0x20, 0x00, 0x0b],       // local.get 0
  ]));
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...types, ...functions, ...memory, ...exportSection, ...code,
  ]);
}

function run(bytes) {
  const path = join(dir, `guest-${Math.random()}.wasm`);
  writeFileSync(path, bytes);
  return spawnSync(process.execPath, [host, path], {
    encoding: 'utf8',
    timeout: 30000,
  });
}

test('well-formed guest probes cleanly', () => {
  const result = run(guest());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /sandbox_abi_version\(\): 3/);
});

test('memory without a declared maximum is refused', () => {
  const result = run(guest({ maximum: null }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /maximum/);
});

test('memory maximum past the cap is refused', () => {
  const result = run(guest({ maximum: 65536 }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /maximum/);
});

test('missing ABI exports are a clean refusal, not a crash', () => {
  const result = run(guest({ exports: false }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing function export/);
});

test('infinite constructor loop hits the wall-clock bound', () => {
  // loop { br 0 } end, end
  const result = run(guest({ ctorBody: [0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b] }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /wall-clock/);
});
