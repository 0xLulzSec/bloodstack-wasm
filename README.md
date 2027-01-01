# bloodstack-wasm

A capability-based sandbox policy engine and host runtime for
WebAssembly guests, written in pure Blood. A host that runs
untrusted guest code asks this
package before servicing every host call the guest attempts — read a
path, write a path, connect to a host, read an environment variable —
and services the call only on an allow verdict.

The engine performs no I/O of its own and holds no ambient authority.
The host builds a `Policy`, wraps it in a `Sandbox` with resource
`Limits`, and calls `check()` per guest request. Every check lands in
a bounded audit log.

## What it covers

- **Filesystem rules.** `fs.read`, `fs.write`, and `fs.list` grants are
  absolute path prefixes: `/data` matches `/data` and `/data/x`, never
  `/database`. A read grant implies neither write nor list. Paths are
  canonicalized before matching — empty segments collapse (`//`),
  percent-encoding decodes repeatedly — and deny rules additionally
  match a case/Unicode-folded form, so `/data//secrets`,
  `/data/secrets%2fkey`, and `/data/SECRETS/key` cannot slip past a
  `/data/secrets` deny. The fold covers fullwidth capitals/digits,
  Greek/Cyrillic/Armenian/Georgian/Cherokee/Deseret/Osage (and other
  contiguous-pair) case, Latin Extended-A/B/Additional, ligatures,
  Kelvin/long-s signs, combining and zero-width marks, NFC/NFD
  spellings (precomposed letters fold to their base, Hangul
  syllables to jamo), the NFKC compatibility classes (halfwidth
  katakana/Hangul, enclosed/parenthesized/squared/negative forms,
  mathematical alphanumerics, squared words, regional indicators,
  enclosed CJK and square katakana words, Arabic presentation
  forms, CJK compatibility ideographs, mathematical Greek),
  Latin Extended-C/D/E
  and IPA/modifier look-alikes (insular, stroke, small-capital,
  superscript letters), letterlike signs, Roman numerals, and
  space/tab/Unicode-space padding. Dot look-alike segments are
  traversal, and an invisible-only segment cannot hide a denied
  segment behind it. Allow
  rules match only the exact canonical form; folding can only
  refuse more, never grant more. Windows 8.3 short names
  (`SECRET~1`, `SECRET~1.PEM`) and reserved device names (`CON`,
  `NUL`, `COM1`, with any extension/ADS/fullwidth spelling) are
  refused outright (`windows_shortname` / `windows_reserved_name`)
  in resources and patterns alike: the alias is lossy and the
  device is not a file under the granted prefix.
- **Network rules.** `net.connect` and `net.listen` grants are `host`,
  `host:port`, `*.suffix`, `*.suffix:port`, a CIDR range over IP
  literals (`10.0.0.0/8`, `fd00::/8`), or `*`. A wildcard suffix
  matches subdomains, never the apex. Hosts are canonicalized before
  matching: case-insensitive, one trailing dot dropped, and every
  inet_aton spelling (`2852039166`, `0xa9fea9fe`, `0177.0.0.1`,
  `127.1`) and IPv4-mapped IPv6 form parsed to the same numeric
  address. A pinned port must match exactly; ports with leading
  zeros, signs, or values outside 1–65535 are refused. ACE
  (`xn--`) labels must be canonical punycode decoding to a vetted
  U-label (no controls, separators, format/bidi marks, private
  use, pure ASCII, variation selectors/tags, or separator
  look-alikes; no leading combining mark; bidi rules -- no
  RTL/LTR or AN/EN mixing, no digit-first RTL label -- and
  contextual rules for geresh, the Greek numeral sign, tatweel,
  and the two Arabic digit sets), in resources and suffix
  patterns alike, so the
  rules and the resolver cannot read different hosts. Deny rules
  and the metadata/private classification additionally judge the
  IDNA-folded host, so ß/ss and final-sigma spellings (IDNA2003 /
  UTS46 transitional), uppercase, fullwidth, and enclosed
  U-labels meet the deny (and a fullwidth spelling of
  `metadata.google.internal` or a `.local` suffix, ACE-encoded,
  is still that destination) whichever IDNA profile the resolver
  runs; allow rules stay exact. A CIDR
  deny also matches embedded spellings (a v6 range deny covers the
  compat/mapped/SIIT embedding of a v4 resource; a v4 range deny
  covers the IPv4 inside NAT64/6to4/Teredo/ISATAP), while CIDR
  allows stay family-exact; a compat range mixing `::`/`::1` with
  normalizing addresses (`::/96`–`::/126`) is refused at build
  time instead of becoming a half-dead rule.
- **Environment and stdio rules.** `env.read` grants are an exact
  name, a `PREFIX*` prefix, or `*`; an env deny also matches
  case-folded (Windows names are case-insensitive), so `secret_key`
  cannot walk past a `SECRET_KEY` deny. `stdio.write` grants are
  `stdout`, `stderr`, or `*`, charged per chunk like any other host
  call, so a stdout flood hits the same budgets and audit log.
- **Fail-closed semantics.** The default verdict is deny. A matching
  deny rule beats every allow rule in any order. Malformed resources
  — relative paths, `..` or `.` segments in any encoding, backslashes,
  Unicode separator look-alikes, userinfo or paths inside a host, junk
  after an IPv6 bracket, ports outside 1–65535 or with leading zeros,
  malformed environment names — are denied before any rule is
  consulted, so a broad allow can never bless them.
- **SSRF posture.** The cloud metadata endpoints are denied
  unconditionally in every spelling: `169.254.169.254`,
  `169.254.170.2`, `100.100.100.200`, `[fd00:ec2::254]`,
  `metadata.google.internal`, `metadata.google` (and subdomains of
  either), plus inet_aton, IPv4-mapped, IPv4-translatable (SIIT),
  NAT64, 6to4, Teredo, and ISATAP embeddings of those addresses.
  NAT64 means both spellings: the well-known `64:ff9b::/96`
  prefix (IPv4 in the low 32 bits) and the local-use
  `64:ff9b:1::/48` prefix, whose IPv4 is reconstructed per
  RFC 6052 around the reserved u octet — so an explicit allow
  on `64:ff9b:1::/48` still cannot reach the metadata address
  it encodes, and a v4 CIDR deny (down to a `/32`) catches the
  embedded destination under either spelling. An allow rule
  naming a metadata endpoint (including an exact `/128` NAT64
  embedding of one) is refused when the policy is built. Loopback, private, link-local, CGNAT, documentation,
  multicast, the IANA special-purpose IPv4 /24s (`192.31.196.0/24`,
  `192.52.193.0/24`, `192.12.109.0/24`, `192.175.48.0/24`), and
  reserved addresses (including `3fff::/20`
  documentation, `5f00::/16` SRv6, and `2001::/23` protocol
  assignments; only global unicast `2000::/3` can be public at
  all, so reserved space such as `4000::/3` is non-public) — and
  `localhost`, single-label, `.local`,
  `.internal`, special-use (`.onion`, `.test`, `.invalid`,
  `.example`, `.alt`, `.arpa`), and LAN (`.corp`, `.lan`, `.home`,
  `.private`, `.localdomain`) names — are denied for `net.connect`
  (`private_address`) unless a rule grants that exact host or a
  CIDR range narrower than `/0` explicitly: `*` and `*.suffix`
  wildcards never bless a non-public destination. Binding
  (`net.listen`) on loopback/private follows the ordinary rules,
  but a wildcard bind (`0.0.0.0`, `[::]`, any spelling) or a
  privileged port (<1024) needs an explicit exact grant naming that
  address / that host and port (`wildcard_listen` /
  `privileged_port`); `*` never blesses either.
- **Resource limits.** Operation budget, per-operation byte ceiling,
  total byte budget, and a session deadline. Only allowed operations
  consume budget; denied checks consume a separate denial budget, so
  probing the policy is bounded too (`denial_budget_exceeded`).
  Oversized resources and patterns (>4096 bytes) and rule counts
  (>1024) are refused before they cost memory or CPU, even under
  `Limits.unlimited()`. Byte arithmetic is checked/saturating, never
  wrapping. A clock reading earlier than the previous check is
  denied as a regression; a future outlier does not poison the
  session clock, and the host can repair its clock explicitly with
  `recover_clock()`.
- **Opaque state, revocable grants.** Policy, limits, budgets, and
  the audit log sit behind private fields with read-only
  accessors; the policy is frozen (cloned) at `Sandbox.new`, rules
  enter only through validated `Policy.add`, and there is no API
  to reset a budget, rewrite the audit log, or widen a grant.
  Grants can be narrowed mid-session: `Sandbox.revoke_allow()`
  (canonical or folded spelling, so revoking `fass.example.de`
  removes a `xn--fa-hia.example.de` grant) and
  `revoke_all_allows()` remove allow rules only — a deny rule can
  never be revoked — bump the grant generation so outstanding
  Decisions go stale (`decision.generation`,
  `Sandbox.decision_current()`, which is audit-bound: a forged,
  mutated, replayed-after-consume, or cross-session Decision is
  never current; `decision_current_for()` /
  `consume_decision_for()` also pin the action and the servicing
  clock/deadline, and consume makes servicing one-shot), and
  record the revocation in the
  audit chain, even when the audit log is full. Snapshots
  returned by accessors cannot mutate the sandbox. Do not clone
  a live `Sandbox` or `HostShim`: Blood's built-in `clone()`
  forks the session, so revoking, discarding, or exhausting one
  copy does not propagate to the other — a copy made before a
  revocation still carries the revoked grant. Keep exactly one
  live sandbox/shim per guest instance and revoke that one; if
  a copy exists, discard every copy.
- **Audit log.** Every check is recorded in order with sequence
  number, timestamp, action, resource, canonical form, byte count,
  verdict, reason, deciding rule index, grant generation, and a
  SHA-256 hash chained to the previous record (`verify_audit()` /
  `audit_chain_valid()`; pin `audit_head()` + `audit_len()` (and
  `policy_fingerprint()`) and verify a snapshot with
  `audit_chain_valid_with_head()` to detect tail truncation,
  which a bare prefix check cannot). Host-side events — grant
  revocation, discard/trap/fuel/memory exhaustion, clock
  recovery — are chained records too (`Action.AuditEvent`), not
  just trailer lines, and never consume guest budgets or counts.
  `render_audit()` emits one pipe-separated, terminal-safe ASCII
  line per record
  (`seq|at_ms|action|verdict|reason|bytes|resource|canonical|rule_index|generation|hash`)
  with every control and non-ASCII byte (bidi and zero-width
  marks included) percent-escaped. Resolved checks record the
  presented target/addresses length-prefixed beside the
  guest-named resource, so a separator inside a guest spelling
  cannot forge the boundary; at most 16 resolved addresses
  (`max_resolved_addresses()`) are rendered and any remainder
  collapses to an omission summary, so presenting thousands of
  addresses cannot amplify one audit record. A full log (entry or byte ceiling)
  denies further checks instead of dropping records silently;
  dropped records are counted with their sequence range
  (`audit_dropped_first_seq()` / `audit_dropped_last_seq()`) and
  leave a tombstone trailer line. The byte ceiling costs each
  record at the larger of its stored form and its exact rendered
  line (percent-escape expansion included), so `render_audit()`
  cannot grow to a multiple of `max_audit_bytes` on non-ASCII
  resources (trailer lines excluded).
- **Reference host shim.** `HostShim` (`shim.blood`) owns the
  Sandbox and turns each guest host call into one check:
  symlink-resolved filesystem paths (`check_resolved_path`), connect
  calls with every resolved address judged and the first pinned
  (`check_resolved_connect` — a public name resolving to a private
  address denies as `dns_rebinding`), per-chunk stream charging,
  stdio policy, fuel/memory ceilings, and trap discard
  (`instance_discarded` thereafter, still audited). Memory is
  judged in bytes (`check_memory`) or WASM pages
  (`check_memory_pages`, checked arithmetic — a huge page count
  cannot wrap under the cap), exactly at the cap is allowed, and
  `new_with_initial_memory[_pages]` judges a module's declared
  initial memory at construction instead of at first growth.
  Mid-session grant revocation passes through the shim.
  `fuel_metered()` / `fuel_exhausted()` distinguish an unmetered
  zero budget from a spent one, and `service_env_bytes()` charges
  an environment value's size. One shim (or Sandbox) per guest,
  never cloned mid-session: Blood's built-in `clone()` forks the
  session, budgets, and fuel, so revoking or exhausting one copy
  does not touch the other. There is no accept/stdin/socket-read
  action; a listen grant authorizes the bind only.
- **Host runtime.** `runtime.blood` executes guest modules itself:
  a fail-closed interpreter for the core integer subset (i32/i64,
  direct calls, one memory, globals, active data, the full
  i32/i64 numeric/control/memory instruction set) with zero
  imports, operand typing validated before execution, fuel charged
  per instruction and persistent per instance, a required declared
  memory maximum inside the caller cap, bounded growth, and
  operand-stack/call-depth caps. Every trap discards the instance.
  Imports, tables, floats, reference types, a start section, and
  unknown opcodes are refused at instantiation, never
  approximated; `RuntimeLimits` has no unlimited form. See
  "Running a guest" below.
- **Guest ABI probe.** Two integer exports, `sandbox_abi_version`
  (3; code 8 is the host-only `audit.event` vocabulary word, never
  a guest service action) and
  `sandbox_action_valid`, form the whole guest-side surface.
  `sandbox_action_valid(8) == 1` means only that code 8 is a
  known vocabulary word — it is not authority to invoke
  anything, and a host must never dispatch code 8 to a guest
  service (`check()` refuses it and no rule can name it).
  Removing or renumbering code 8 would be a breaking ABI change
  requiring an explicit owner decision and an ABI version bump;
  it will not happen silently. Compiled
  for `wasm32-unknown-unknown` the module has zero host imports, so a
  host can instantiate it with an empty import object. The stateful
  `Sandbox` stays host-side; a guest never grades its own work.

## Install

Local development version 0.2.0, so there is no pinned `blood pkg add github:…@vX.Y.Z` install to copy today. Clone the repository next to your project and vendor it as a path dependency in `package.blood`:

```blood
Dep { name: "bloodstack_wasm", source: .Path { path: "../bloodstack-wasm" }, caps: [], allow_ffi: true }
```

Path dependencies must be workspace members: put a `workspace.blood`
at the common ancestor of your project and the clone, declaring both
(a bare `../bloodstack-wasm` path dependency without it is refused by the
toolchain):

```blood
Workspace {
    members: ["app", "bloodstack-wasm"]
    toolchain: "0.0.29"
}
```

That is, `app/` (your project; replace `app` with its directory name)
sits next to `bloodstack-wasm/` under that ancestor, and the `Dep` above goes in
`app/package.blood`. If your layout differs, adjust the member names
and the `Dep` path together so both still resolve to workspace members.

No capabilities need granting on the dependency edge: the policy
engine is pure computation. The example `main` uses `Stdio` only.

## Quick start

```blood
let policy = Policy.new()
let _ = policy.allow_fs_read("/data")
let _ = policy.allow_fs_list("/data")
let _ = policy.deny(Action.FsRead, "/data/secrets")
let _ = policy.allow_net_connect("*.example.com:443")
let _ = policy.allow_env("APP_*")

let sandbox = Sandbox.new(policy, Limits.default(), now_ms)
let decision = sandbox.check(Action.FsRead, "/data/report.csv", 2048, now_ms)
if decision.allowed {
    // service the read here, and only here
}
```

`check` takes the action, the resource string, the byte count the
operation would move, and the host clock reading in milliseconds.
`decision.reason` is a stable machine-readable string:
`allowed_by_rule`, `denied_by_rule`, `default_deny`, a validation
reason such as `path_traversal`, `metadata_endpoint`,
`private_address`, `wildcard_listen`, or `privileged_port`, or a
limit reason such as `op_budget_exceeded`, `byte_budget_exceeded`,
`op_too_large`, `deadline_exceeded`, `clock_regression`,
`denial_budget_exceeded`, `resource_too_large`, `audit_full`, or
`instance_discarded`. `decision.rule_index` names the deciding rule,
or -1 when validation, a limit, or the default deny decided.
`decision.canonical` is the exact form to service (empty on deny).

Service the canonical resource, not the guest's spelling:
`canonical_fs_path(path)` and `canonical_net_host(resource)` return
the exact form the rules judged (`None` for malformed resources and
metadata endpoints). Neither helper is an authorization on its own;
pair it with `check()`.

Rule builders return `false` and add nothing when a pattern is empty
or malformed for its action kind — including wildcard-suffix
patterns that could never match a canonical host (`**.example.com`,
`*.exam_ple.com`) — so a policy never carries a dead deny rule the
host believes is live. A trailing dot on a suffix pattern
canonicalizes away, and an embedded-IPv4 CIDR deny
(`::ffff:10.0.0.0/104`) matches the normalized IPv4 resource.

## Limits

`Limits.default()` allows 10,000 operations, 1 MiB per operation,
16 MiB in total, a 30-second deadline, 10,000 audit entries (4 MiB
of audit), and 1,000 denied checks. A zero field removes that
ceiling; `Limits.unlimited()` removes them all while rules,
validation, and the hard resource/pattern/rule-count ceilings still
apply. Fields are private; build variants with the `with_*`
builders:

```blood
let limits = Limits.default().with_max_ops(100).with_max_denials(50)
```

One `Sandbox` serves one guest session. Sharing one across guests
would blend their budgets and audit trails.

## Building for WebAssembly

Both Blood Wasm targets build this package today; see DESIGN.md for
the measured probe results behind these commands.

Guest module with zero host imports:

```bash
blood build --target wasm32-unknown-unknown --emit cdylib -o sandbox.wasm
```

WASI program (the example host, running under any WASI preview1
runtime):

```bash
blood build --target wasm32-wasip1 -o sandbox-wasi.wasm
```

`examples/host.mjs` instantiates the guest module in Node with an
empty import object and probes the ABI exports, but never on the
host's main thread: it caps the module size, requires zero imports
and a declared memory maximum within 256 pages, checks the ABI
exports exist, and runs instantiation in a worker thread under V8
resource limits with a 5-second wall-clock kill, so a guest whose
constructors loop forever or whose memory grows without bound
cannot hang or OOM the host. Node has no fuel metering; a
production host should use a runtime with fuel/epoch interruption.

## Running a guest

```blood
let inst = wasm_instantiate(module_bytes, RuntimeLimits.default())
if inst.is_valid() {
    let result = inst.call_export("add", [wasm_i32(40), wasm_i32(2)])
    // result.ok(), result.values()[0].as_i32() == 42
}
```

`module_bytes` is the raw binary module as `Vec<u64>`, one byte per
element. `RuntimeLimits.default()` allows 1,000,000 instructions
of fuel, a 1 MiB module, 16 memory pages, 1024 operand-stack
slots, and 64 nested calls; `with_*` builders narrow or widen
within hard ceilings (16 MiB module, 256 pages, 4096 stack slots,
256 call depth). Zero or over-ceiling fields refuse instantiation:
there is no unlimited form. Fuel persists across calls on one
instance, `memory.grow` past the declared maximum or the cap (or
without fuel to pay for the pages) returns -1, and any trap —
fuel exhaustion, out-of-bounds memory, divide by zero, integer
overflow, `unreachable`, call-depth overflow — discards the
instance permanently. The guest has zero imports, so it can reach
no filesystem, socket, environment, or stdio at all; a guest that
needs host services runs on a full runtime behind the `HostShim`,
whose checks then govern every import.

## Limits of this package

- The interpreter covers the core integer subset only: no imports,
  tables/`call_indirect`, floats, vectors, reference types, shared
  or 64-bit memory, passive data, block parameters, or a start
  section. Such modules are refused at instantiation
  (`imports_refused`, `tables_refused`, `start_section_refused`,
  `unsupported_opcode`, ...), never run half-supported; use a full
  runtime (Wasmtime/Wasmer) behind the `HostShim` for them.
- Decisions only for host services. Servicing an allowed call —
  opening the file, dialing the socket, reading the variable — is
  the servicing runtime's job, and it must service
  `decision.canonical`, not a re-spelling. The reference
  `HostShim` makes the check-then-service discipline executable,
  but it performs no I/O itself: the runtime supplies the
  symlink-resolved path and the resolver's addresses.
- Symlinks and DNS are judged on what the host presents:
  `check_resolved_path` requires both the requested and resolved
  paths to be allowed, and `check_resolved_connect` judges every
  resolved address and pins the first. A host that presents a
  different target than it services, or re-resolves between check
  and dial, defeats both. Windows 8.3 short names and reserved
  device names are refused by the engine, and the deny-side fold
  covers NFC/NFD and the NFKC classes listed above, Arabic
  presentation forms, CJK compatibility ideographs, and
  mathematical Greek included. IDNA validity is still not full
  UTS46: symbol/emoji U-labels pass, middle-dot and
  katakana-middle-dot labels are refused even in valid contexts
  (they fold to "."), and ZWJ/ZWNJ are refused in every context,
  so a host needing those labels must pin its own profile. This
  package performs no DNS lookups and no filesystem access.
- Byte counts are declared per check; the shim charges per chunk,
  but a runtime that under-declares chunk sizes defeats the budget.
- Fuel/memory ceilings in the shim are charged by an external
  runtime per epoch/growth; pair them with that runtime's own
  execution limits (epoch interruption, memory ceilings,
  wall-clock kill). The built-in interpreter needs no such pairing:
  it charges fuel per instruction and bounds memory itself.

## License

MIT. See LICENSE.
