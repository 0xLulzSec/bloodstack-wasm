# Changelog

## Unreleased

- Library shape for registry listing (bloodbank): removed `entry` from the
  library manifest, declared `caps: []` (smallest true set; see manifest),
  moved the example program to the `examples/` workspace member, and pinned
  the toolchain in `workspace.blood`.

## 0.1.0

- Capability-based sandbox policy engine in pure Blood: allow/deny
  rules for filesystem prefixes, network hosts with optional port
  pins, and environment name patterns, with deny winning over allow
  and a default deny.
- Shape validation before rules: traversal, relative paths, malformed
  hosts and ports, malformed environment names, and unconditional
  refusal of the cloud metadata endpoints.
- Resource limits: operation budget, per-operation and total byte
  budgets, session deadline, clock-regression refusal.
- Bounded audit log with one-line pipe-separated rendering; a full
  log denies further checks.
- Guest ABI probe exports (`sandbox_abi_version`,
  `sandbox_action_valid`) building to a zero-import module on
  `wasm32-unknown-unknown`; example host building and running on
  `wasm32-wasip1`. Measured target results in DESIGN.md.
