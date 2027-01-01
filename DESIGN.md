# Design: capability sandbox for WebAssembly guests

## Goal

Run untrusted guest code with exactly the host access it was granted —
a directory it may read, a host it may dial, a few environment
variables it may see — and a complete record of everything it
attempted. This package is the decision layer of that sandbox: a pure
Blood policy engine the host consults before servicing any guest host
call, plus a fail-closed host runtime (`runtime.blood`, a core
integer-subset interpreter with mandatory fuel/memory bounds and
zero imports) for guests that need no host services. Guests that do
need services run on a full runtime behind the shim; this design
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
| This package, freestanding | `blood build --target wasm32-unknown-unknown --emit cdylib` | Builds; 3.7 KiB module; **zero imports**; exports `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, and the two ABI probes; instantiates with an empty import object; `sandbox_abi_version()` returns 1, `sandbox_action_valid` returns 1 for codes 1–6 and 0 outside (measured then; ABI v2 since adds `stdio.write`, code 7) |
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
- **The shim is the enforcement point.** `HostShim` (`shim.blood`)
  owns the Sandbox and translates each host import into one check
  with the exact resource and byte count it is about to service:
  symlink-resolved paths, connect calls with every resolved address
  judged and the first pinned, per-chunk stream charging, stdio as
  a policy action, fuel/memory ceilings, and trap discard. It must
  not service a different resource than `Decision.canonical`.
- **Time is host-supplied.** `check()` takes `now_ms` from the host
  clock, which keeps the engine deterministic and testable, and lets
  the host use a monotonic source.

## Decision order

`check()` evaluates in a fixed order, fail-closed at each stage:

1. **Canonicalization and shape validation.** Resources are
   canonicalized before anything matches: paths percent-decode
   repeatedly and collapse empty segments (`//` can no longer hide a
   denied segment), hosts lower-case, drop one trailing dot, and
   parse every inet_aton / IPv6 spelling to a numeric address.
   Empty resources, NUL bytes, relative paths, `..` and `.` segments
   in any encoding, backslashes, Unicode separator look-alikes,
   userinfo or paths inside a host, junk after an IPv6 bracket,
   ports outside 1–65535 or with leading zeros, malformed
   environment names, and the cloud metadata endpoints in every
   spelling (inet_aton, IPv4-mapped, NAT64/6to4-embedded included)
   are denied with a specific reason before any rule is consulted.
   A broad allow therefore cannot bless a malformed or dangerous
   resource.
2. **Clock and limits.** Denial (probing) budget first, then clock
   regression, deadline, operation budget, per-operation byte
   ceiling, and total byte budget, all with checked arithmetic.
   Only allowed operations consume the operation/byte budgets;
   denied checks consume the denial budget, so probing the policy
   is bounded and every probe is still audited. Oversized resources
   (>4096 bytes) deny before canonicalization or matching, with a
   summary in the audit record instead of the oversized string.
3. **Rules.** Any matching deny beats every allow, in any order;
   otherwise any matching allow grants; otherwise the default deny.
   Rule order only selects which rule the Decision names. Filesystem
   deny rules additionally match a case/Unicode-folded path form
   (allow rules never do), and a `net.connect` to a non-public
   destination — loopback, private, link-local, CGNAT,
   documentation, multicast, reserved, `localhost`, single-label,
   `.local`/`.internal` names — needs an explicit exact-host or
   non-`/0` CIDR grant: `*` and `*.suffix` wildcards never bless it
   (`private_address`). `net.listen` binds follow the ordinary
   rules.
4. **Audit.** The verdict is appended to the bounded log, with the
   deciding rule index and grant generation in the record and its
   hash. Host events (grant revocation, discard, clock recovery)
   are chained records of the same log. A full log denies the
   check (`audit_full`) and counts the dropped record with its
   sequence range, rather than letting checks proceed unrecorded.
   Grants narrow mid-session through `revoke_allow` /
   `revoke_all_allows` (allow rules only, by canonical or folded
   spelling); each revocation bumps the generation so a Decision
   checked before it is detectably stale at service time.

Pattern syntax is deliberately small — path prefixes, host suffixes
with optional port pins, CIDR ranges over IP literals, environment
name prefixes, and `*` — so a policy can be reviewed at a glance and
matching has no backtracking or expression-language surprises.
Malformed patterns, and allow patterns naming a metadata endpoint,
are refused when the policy is built, not discovered at check time.
`canonical_fs_path` / `canonical_net_host` expose the exact form the
rules judged, for the shim to service.

## Threat model and host obligations

In scope: a guest that attempts host operations beyond its grant,
probes for sensitive paths, hosts, and variables, or tries to exhaust
host resources through operation volume, byte volume, or session
length. The engine answers all of these with a deny verdict and an
audit record.

The host retains obligations the engine cannot discharge from strings
alone:

- **Symlinks.** The shim presents the resolved target and
  `check_resolved_path` requires both paths to pass; a host that
  services a different target than it presented defeats it. Windows
  8.3 short names and reserved device names are refused by the
  engine, and the deny-side fold covers NFC/NFD spellings and the
  NFKC compatibility classes (halfwidth, enclosed, mathematical,
  Latin Extended-D look-alikes) for the covered scripts;
  compatibility forms beyond the fold remain host-resolved;
  round 4 folded Arabic presentation forms, CJK compatibility
  ideographs, and mathematical Greek, and added bidi/contextual
  U-label rules, an audit-bound decision_current with one-shot
  consume, and rendered-line audit byte costing (87 tests). Network deny rules judge the IDNA-folded host,
  so the resolver IDNA profile (ß/ss, final sigma) cannot split
  the verdict from the dialed name.
- **Name resolution.** The shim presents every resolved address and
  `check_resolved_connect` judges each one and pins the first; the
  host must dial the pinned address (TLS SNI/certificate against
  the hostname) and never re-resolve between check and dial. The
  engine does no DNS, so an incomplete address list from the
  resolver is a host bug the engine cannot see.
- **Declared byte counts.** The engine charges what the shim
  declares per chunk. A runtime that under-declares defeats the
  budget.
- **Compute exhaustion.** The shim charges fuel/memory ceilings the
  runtime reports per epoch/growth (memory in bytes or checked
  WASM pages, declared initial memory judged at construction);
  pair them with the runtime's own limits (epoch interruption,
  memory ceilings, wall-clock kill).
- **Trap handling.** `HostShim.trap()` / `Sandbox.discard()` make
  every later check deny as `instance_discarded` (still audited).
  The audit log survives host-side; a fresh guest gets a fresh
  Sandbox.

## Roadmap

1. ~~**Host shim reference.**~~ Done: `HostShim` in `shim.blood`
   (resolved path/connect, per-chunk charging, stdio, fuel/memory,
   trap discard), exercised by negative tests. Wiring it to a real
   runtime's imports remains integrator work; zero-import guests
   run on the built-in interpreter instead.
2. **Policy serialization.** A text form for policies and limits so
   grants can live in configuration, with the same build-time pattern
   validation on load.
3. ~~**Address rules.**~~ Done: CIDR allow/deny patterns over IP
   literals, non-public destinations requiring an explicit grant,
   and `net_host_is_public` for judging resolved addresses. The shim
   still owns resolution and pinning.
4. **Audit export.** Streaming the audit log to host storage with the
   same one-line record format, so long sessions are bounded by disk
   policy instead of the in-memory entry ceiling.
5. **WASI preopen mapping.** When the WASI filesystem backing lands
   upstream, map each allowed path prefix to a preopened directory so
   the runtime and the policy agree by construction.

## Differential review (2026-12-31)

A bypass-hunting pass over the policy/shim surface (probe tests
first, 32 of 35 candidate bypasses confirmed against the previous
build) closed: fullwidth-capital/digit and wider Unicode deny-fold
gaps; SIIT (`::ffff:0:0/96`), ISATAP, and Teredo embedded-IPv4
metadata/private destinations classifying as public; special-use
and LAN name suffixes (`.onion`, `.test`, `.corp`, `.arpa`, ...)
passing the non-public guard under a wildcard; `3fff::/20`,
`5f00::/16`, and `2001::/23` classifying as public; dead deny
rules from unmatchable wildcard-suffix patterns and
embedded-IPv4 CIDR ranges; env deny rules bypassed by case on
case-insensitive hosts; a future-timestamped malformed request
poisoning the session clock past the deadline horizon; oversized
input to the canonicalization helpers; bidi/zero-width bytes in
rendered audit lines; resolved targets/addresses missing from
audit records; and a shim fuel budget spent exactly to zero
leaving the instance serviceable. Each fix carries a negative
test (`differential ...` in `tests.blood`).

Round 2 closed the next layer (Cherokee/Deseret/Osage and
NFC/NFD fold gaps, Windows 8.3/reserved aliases, non-canonical
punycode, reserved IPv6 outside `2000::/3`, CIDR embedded deny
matching, audit tail truncation against a pinned head). Round 3
attacked the residuals those fixes named: NFKC halfwidth/enclosed
and mathematical spellings, Latin Extended-D look-alikes, IDNA
ß/ss and final-sigma profile splits (plus ACE-encoded fullwidth
metadata/private names), audit completeness (rule index and
generation in the chain, host events as records, unambiguous
resolved-target encoding, dropped sequence ranges, policy
fingerprint), capability grant revocation with stale-Decision
detection, and the shim memory boundary in pages and at
construction. Each carries a named negative test
(`differential r3 ...` in `tests.blood`, 79 tests total).

Round 4 attacked the residuals round 3 named: Arabic
presentation forms, CJK compatibility ideographs, and
mathematical Greek in the deny fold; IDNA bidi/contextual
U-label rules (leading combining marks, RTL/LTR and AN/EN
mixing, geresh/Greek-numeral/tatweel context); audit byte
ceiling accuracy against rendered escape expansion; revocation
races around `decision_current` (forged/mutated/cross-session/
replayed Decisions, cross-action and past-deadline servicing,
now audit-bound with one-shot `consume_decision_for`); the fuel
exhaustion boundary (exact spend discards, unmetered zero
distinguishable from exhausted); and host-import capability
confusion through the shim doors (non-fs actions at
`service_fs`, grants crossing listen/connect/env/stdio doors,
env value size chargeable). Each carries a named negative test
(`differential r4 ...` in `tests.blood`, 87 tests total).
Residuals, documented not fixed: symbol/emoji U-labels pass;
middle-dot/katakana-middle-dot and ZWJ/ZWNJ labels are refused
in every context; cloning a live Sandbox/HostShim forks the
session (Blood built-in clone, host discipline); no
accept/stdin/socket-read action exists.
