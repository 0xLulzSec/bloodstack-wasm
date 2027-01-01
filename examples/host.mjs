// Instantiate the freestanding guest module with an empty import
// object and probe its ABI exports -- without handing an
// untrusted module the host process.
//
// Build the guest first:
//   blood build --target wasm32-unknown-unknown --emit cdylib -o sandbox.wasm
// Then:
//   node examples/host.mjs sandbox.wasm
//
// A bare WebAssembly.instantiate() + __wasm_call_ctors() on the
// main thread has no CPU, memory, or wall-clock bound: a guest
// whose constructors loop forever, or whose memory grows without
// limit, hangs or OOMs the host. This example therefore, before
// running anything:
//   1. caps the module file size,
//   2. requires zero imports (the guest ABI is freestanding),
//   3. parses the memory section and requires a declared maximum
//      within MAX_MEMORY_PAGES, so memory.grow traps instead of
//      allocating without bound,
//   4. requires the ABI exports to exist with the right kind,
// and then runs instantiation + constructors + probes in a worker
// thread with V8 resource limits and a hard wall-clock timeout
// that terminates the worker. Node has no fuel metering; the
// timeout + worker isolation is the bound here. A production host
// should use a runtime with fuel/epoch interruption (Wasmtime,
// Wasmer) and charge the HostShim fuel/memory ceilings per epoch.
import { readFile, stat } from 'node:fs/promises';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';

const MAX_MODULE_BYTES = 16 * 1024 * 1024;
const MAX_MEMORY_PAGES = 256; // 256 * 64 KiB = 16 MiB
const TIMEOUT_MS = 5000;

function fail(message) {
  console.error(`host: ${message}`);
  process.exit(1);
}

// Minimal LEB128 section walk to find the memory section (id 5)
// and read each memory's declared initial/maximum pages. Returns
// null on malformed input; validation of everything else is left
// to WebAssembly.Module.
function declaredMemories(bytes) {
  let pos = 8; // magic + version
  const uleb = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (pos >= bytes.length || shift > 28) throw new Error('bad leb128');
      const byte = bytes[pos++];
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value >>> 0;
      shift += 7;
    }
  };
  try {
    while (pos < bytes.length) {
      const id = bytes[pos++];
      const size = uleb();
      const end = pos + size;
      if (end > bytes.length) return null;
      if (id === 5) {
        const count = uleb();
        const memories = [];
        for (let i = 0; i < count; i++) {
          const flags = uleb();
          const initial = uleb();
          const maximum = (flags & 1) !== 0 ? uleb() : null;
          memories.push({ initial, maximum });
        }
        return memories;
      }
      pos = end;
    }
    return [];
  } catch {
    return null;
  }
}

async function runGuest(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > MAX_MODULE_BYTES) {
    throw new Error(`module file exceeds ${MAX_MODULE_BYTES} bytes`);
  }
  const bytes = await readFile(path);
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length !== 0) {
    throw new Error(`guest must have zero imports, found ${imports.length}`);
  }
  const memories = declaredMemories(bytes);
  if (memories === null) throw new Error('malformed memory section');
  for (const memory of memories) {
    if (memory.initial > MAX_MEMORY_PAGES) {
      throw new Error(`initial memory ${memory.initial} pages exceeds cap ${MAX_MEMORY_PAGES}`);
    }
    if (memory.maximum === null || memory.maximum > MAX_MEMORY_PAGES) {
      throw new Error('guest memory must declare a maximum within the cap');
    }
  }
  const exports = WebAssembly.Module.exports(module);
  for (const name of ['__wasm_call_ctors', 'sandbox_abi_version', 'sandbox_action_valid']) {
    const entry = exports.find((e) => e.name === name);
    if (!entry || entry.kind !== 'function') {
      throw new Error(`missing function export ${name}`);
    }
  }
  const { instance } = await WebAssembly.instantiate(bytes, {});
  instance.exports.__wasm_call_ctors();
  const lines = [
    `imports: ${JSON.stringify(imports)}`,
    `exports: ${JSON.stringify(exports)}`,
    `sandbox_abi_version(): ${instance.exports.sandbox_abi_version()}`,
  ];
  for (const code of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    lines.push(`sandbox_action_valid(${code}): ${instance.exports.sandbox_action_valid(code)}`);
  }
  return lines;
}

if (!isMainThread) {
  // Worker: the only place guest code runs. The parent enforces
  // the wall-clock bound by terminating this thread.
  runGuest(workerData.path).then(
    (lines) => parentPort.postMessage({ ok: true, lines }),
    (error) => parentPort.postMessage({ ok: false, error: String(error?.message ?? error) }),
  );
} else {
  const path = process.argv[2] ?? 'sandbox.wasm';
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { path },
    resourceLimits: {
      maxOldGenerationSizeMb: 64,
      maxYoungGenerationSizeMb: 16,
      stackSizeMb: 4,
    },
  });
  let settled = false;
  const timer = setTimeout(() => {
    settled = true;
    worker.terminate().finally(() => fail(`guest exceeded ${TIMEOUT_MS} ms wall-clock bound`));
  }, TIMEOUT_MS);
  worker.once('message', (message) => {
    settled = true;
    clearTimeout(timer);
    worker.terminate();
    if (!message.ok) fail(message.error);
    for (const line of message.lines) console.log(line);
  });
  worker.once('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    fail(String(error?.message ?? error));
  });
  worker.once('exit', (code) => {
    // terminate() after a settled verdict also exits non-zero.
    if (!settled && code !== 0) {
      clearTimeout(timer);
      fail(`guest worker exited with code ${code}`);
    }
  });
}
