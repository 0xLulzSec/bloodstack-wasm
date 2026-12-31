# Design: capability sandbox for WebAssembly guests

## Goal

Run untrusted guest code with exactly the host access it was granted —
a directory it may read, a host it may dial, a few environment
variables it may see — and a complete record of everything it
attempted. This package is the decision layer of that sandbox: a pure
Blood policy engine the host consults before servicing any guest host
call. Execution itself belongs to a WebAssembly runtime; this design
covers where the policy engine sits, what the Blood Wasm targets can
do today, and how the two meet.

## Measured feasibility (Blood 0.0.28, this machine)

Probes run 2026-12-31 against `blood 0.0.28 (#de7e0ab5)`, linker
`wasm-ld-23`, runtime Node v24.22.1 (`node:wasi` preview1 and plain
`WebAssembly`). Every row below is an observed result, not a reading
of documentation.

| Probe | Command shape | Result |
| --- | --- | --- |
| Hello program, WASI | `blood build --target wasm32-wasip1` | Builds; 2.9 KiB module; imports are exactly `fd_write` and `proc_exit` from `wasi_snapshot_preview1`; runs under Node WASI, prints, exits cleanly |
| This package, WASI | `blood build --target wasm32-wasip1` | Builds; 66 KiB module; same two imports; the example host runs under Node WASI and prints the same decisions and audit log as the native build |
| This package, freestanding | `blood build --target wasm32-unknown-unknown --emit cdylib` | Builds; 3.7 KiB module; **zero imports**; exports `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, and the two ABI probes; instantiates with an empty import object; `sandbox_abi_version()` returns 1, `sandbox_action_valid` returns 1 for codes 1–6 and 0 outside |
| Freestanding without exports | `--emit cdylib` on a package with no `@export` | Refused at build time: a cdylib needs at least one `@export` function |
| Export without declaration | `@export("add")` with no `ffi` block | Refused at build time, naming the exact fix: `ffi: Ffi { symbols: ["add"] }` in `package.blood` |
| Filesystem capability, WASI | `std.sys.Fs.read_text` under `wasm32-wasip1` | **Link fails**: `wasm-ld` reports undefined symbols `open`, `fstat`, `close`. There is no WASI filesystem backing today |
| Environment capability, WASI | `std.sys.Env.var("HOME")` under `wasm32-wasip1` | Builds and runs, but the module imports no `environ_*` function and the lookup returns unset even when the WASI host supplies `HOME`. Environment access is a stub on this target today |

Consequences that shape the design:

1. **The guest cannot reach the host filesystem or environment
   through Blood's own capability surface on Wasm targets today.**
   That is a strong starting posture: a Blood guest compiled
   freestanding has zero imports, and a WASI guest can only write to
   stdio and exit. Any richer access must arrive as host-provided
   imports the host chooses to offer — which is exactly the seam
   where this policy engine sits.
2. **The policy engine runs anywhere.** It is pure computation with
   no capabilities, so the same code decides natively in a Blood
   host, inside a WASI program, or compiled freestanding. The
   decision logic is identical in all three; the native test suite
   covers the Wasm builds by construction, and the WASI run above
   confirms it end to end.
3. **Integer exports are a clean guest boundary.** Plain `i32` in and
   out needs no memory protocol. Anything richer (strings, buffers)
   goes through exported `memory` plus `blood_alloc`/`blood_free`,
   with the host refreshing its views after any `memory.grow`.

Build wall time note: the first Wasm build of a package took roughly
100 seconds on this machine while later builds of the same package
took about 10 seconds, so build caching matters in any pipeline that
compiles guests on demand.

## Architecture

```
guest module (untrusted)
    |  host import call: fs_read("/data/x", 2048)
    v
host shim (trusted, thin)
    |  sandbox.check(Action.FsRead, "/data/x", 2048, now_ms)
    v
policy engine (this package) ----> audit log
    |  Decision { allowed, reason, rule_index, seq }
    v
host shim services the call only when allowed
```

- **One Sandbox per guest session.** Policy, limits, usage counters,
  and the audit log are session state. Guests never share a Sandbox.
- **The guest never grades its own work.** The stateful engine lives
  host-side. The guest-side exports are vocabulary probes only (ABI
  version, action-code validity), useful for a host to confirm it is
  talking to the expected guest shape before granting anything.
- **The shim is the enforcement point.** It translates each host
  import into one `check()` with the exact resource and byte count it
  is about to service, and it must not service a different resource
  than the one checked. Chunked transfers are charged per chunk.
- **Time is host-supplied.** `check()` takes `now_ms` from the host
  clock, which keeps the engine deterministic and testable, and lets
  the host use a monotonic source.

## Decision order

`check()` evaluates in a fixed order, fail-closed at each stage:

1. **Shape validation.** Empty resources, NUL bytes, relative paths,
   `..` and `.` segments, backslashes, userinfo or paths inside a
   host, ports outside 1–65535, malformed environment names, and the
   cloud metadata endpoints are denied with a specific reason before
   any rule is consulted. A broad allow therefore cannot bless a
   malformed or dangerous resource.
2. **Clock and limits.** Clock regression, deadline, operation
   budget, per-operation byte ceiling, and total byte budget. Only
   allowed operations consume budget, so a guest probing denied
   resources cannot burn its own allowance — but every probe is
   still audited.
3. **Rules.** Any matching deny beats every allow, in any order;
   otherwise any matching allow grants; otherwise the default deny.
   Rule order only selects which rule the Decision names.
4. **Audit.** The verdict is appended to the bounded log. A full log
   denies the check (`audit_full`) and counts the dropped record,
   rather than letting checks proceed unrecorded.

Pattern syntax is deliberately small — path prefixes, host suffixes
with optional port pins, environment name prefixes, and `*` — so a
policy can be reviewed at a glance and matching has no backtracking
or expression-language surprises. Malformed patterns are refused when
the policy is built, not discovered at check time.

## Threat model and host obligations

In scope: a guest that attempts host operations beyond its grant,
probes for sensitive paths, hosts, and variables, or tries to exhaust
host resources through operation volume, byte volume, or session
length. The engine answers all of these with a deny verdict and an
audit record.

The host retains obligations the engine cannot discharge from strings
alone:

- **Symlinks.** Path rules judge the requested string. A host that
  follows links must resolve the final target and check that path as
  well, or a link inside an allowed prefix can point outside it.
- **Name resolution.** Host rules judge the hostname. A host that
  resolves names must judge the resolved address too, or a public
  name can resolve to a private or link-local address. The metadata
  hostname and address are refused by the engine; the general
  rebinding case belongs to the resolver.
- **Declared byte counts.** The engine charges what the shim
  declares. A shim that under-declares defeats the budget, so shims
  charge actual chunk sizes.
- **Compute exhaustion.** The deadline is evaluated at host calls; a
  guest spinning without calling the host is bounded by the runtime
  (fuel metering, epoch interruption, memory ceilings, wall-clock
  kill), not by this package. Pair both layers.
- **Trap handling.** After a guest traps, discard the instance. The
  Sandbox and its audit log survive host-side for inspection; a fresh
  guest gets a fresh Sandbox.

## Roadmap

1. **Host shim reference.** A small host that instantiates a
   freestanding guest with policy-checked imports for file read,
   connect, and environment lookup, demonstrating the check-then-
   service discipline and per-chunk charging.
2. **Policy serialization.** A text form for policies and limits so
   grants can live in configuration, with the same build-time pattern
   validation on load.
3. **Address rules.** Network patterns over resolved IP ranges
   (CIDR allow/deny) to close the resolution gap inside the engine
   once the shim passes resolved addresses to `check()`.
4. **Audit export.** Streaming the audit log to host storage with the
   same one-line record format, so long sessions are bounded by disk
   policy instead of the in-memory entry ceiling.
5. **WASI preopen mapping.** When the WASI filesystem backing lands
   upstream, map each allowed path prefix to a preopened directory so
   the runtime and the policy agree by construction.
