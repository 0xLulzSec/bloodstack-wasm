// Instantiate the freestanding guest module with an empty import
// object and probe its ABI exports.
//
// Build the guest first:
//   blood build --target wasm32-unknown-unknown --emit cdylib -o sandbox.wasm
// Then:
//   node examples/host.mjs sandbox.wasm
import { readFile } from 'node:fs/promises';

const path = process.argv[2] ?? 'sandbox.wasm';
const bytes = await readFile(path);
const module = new WebAssembly.Module(bytes);
console.log('imports:', JSON.stringify(WebAssembly.Module.imports(module)));
console.log('exports:', JSON.stringify(WebAssembly.Module.exports(module)));

const { instance } = await WebAssembly.instantiate(bytes, {});
instance.exports.__wasm_call_ctors();
console.log('sandbox_abi_version():', instance.exports.sandbox_abi_version());
for (const code of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
  console.log(`sandbox_action_valid(${code}):`, instance.exports.sandbox_action_valid(code));
}
