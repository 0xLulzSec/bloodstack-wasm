# bloodstack-wasm

A capability-based sandbox policy engine for WebAssembly guests,
written in pure Blood. A host that runs untrusted guest code asks this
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
  `/database`. A read grant implies neither write nor list.
- **Network rules.** `net.connect` and `net.listen` grants are `host`,
  `host:port`, `*.suffix`, `*.suffix:port`, or `*`. A wildcard suffix
  matches subdomains, never the apex. Host matching is
  case-insensitive; a pinned port must match exactly.
- **Environment rules.** `env.read` grants are an exact name, a
  `PREFIX*` prefix, or `*`.
- **Fail-closed semantics.** The default verdict is deny. A matching
  deny rule beats every allow rule in any order. Malformed resources
  — relative paths, `..` or `.` segments, backslashes, userinfo or
  paths inside a host, ports outside 1–65535, malformed environment
  names — are denied before any rule is consulted, so a broad allow
  can never bless them. The cloud metadata endpoints
  `169.254.169.254` and `metadata.google.internal` are denied
  unconditionally.
- **Resource limits.** Operation budget, per-operation byte ceiling,
  total byte budget, and a session deadline. Only allowed operations
  consume budget. A clock reading earlier than the previous check is
  denied as a regression.
- **Audit log.** Every check is recorded in order with sequence
  number, timestamp, action, resource, byte count, verdict, and
  reason. `render_audit()` emits one pipe-separated line per record
  with separators percent-escaped. A full log denies further checks
  instead of dropping records silently.
- **Guest ABI probe.** Two integer exports, `sandbox_abi_version` and
  `sandbox_action_valid`, form the whole guest-side surface. Compiled
  for `wasm32-unknown-unknown` the module has zero host imports, so a
  host can instantiate it with an empty import object. The stateful
  `Sandbox` stays host-side; a guest never grades its own work.

## Install

```bash
blood pkg add github:0xLulzSec/bloodstack-wasm@v0.1.0 --name bloodstack_wasm
```

No capabilities need granting on the dependency edge: the policy
engine is pure computation. The example `main` uses `Stdio` only.

Or vendor the package and add it as a path dependency in
`package.blood`.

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
reason such as `path_traversal` or `metadata_endpoint`, or a limit
reason such as `op_budget_exceeded`, `byte_budget_exceeded`,
`op_too_large`, `deadline_exceeded`, `clock_regression`, or
`audit_full`. `decision.rule_index` names the deciding rule, or -1
when validation, a limit, or the default deny decided.

Rule builders return `false` and add nothing when a pattern is empty
or malformed for its action kind, so a policy never carries a rule
that matches by accident.

## Limits

`Limits.default()` allows 10,000 operations, 1 MiB per operation,
16 MiB in total, a 30-second deadline, and 10,000 audit entries. A
zero field removes that ceiling; `Limits.unlimited()` removes them
all while rules and validation still apply. Build variants by
overriding fields:

```blood
let limits = Limits { max_ops: 100, ..Limits.default() }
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
empty import object and probes the ABI exports.

## Limits of this package

- Decisions only. Servicing an allowed call — opening the file,
  dialing the socket, reading the variable — is the host's job, and
  the host must re-check the exact resource it services against the
  decision it received.
- Path rules judge the path string. A host that follows symlinks must
  resolve the final target and check that path too, or a link inside
  an allowed prefix can point outside it.
- Host rules judge the hostname string. A host that resolves names
  must also judge the resolved address, or a public name can resolve
  to a private address.
- Byte counts are declared by the host per check. A host that streams
  must charge each chunk, or split one operation into checked pieces.
- The deadline compares host-supplied timestamps; it does not preempt
  a guest that never makes a host call. Pair it with the runtime's
  own execution limits (fuel, epoch interruption, memory ceilings).

## License

MIT. See LICENSE.
