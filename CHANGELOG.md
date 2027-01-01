# Changelog

## [Unreleased]

- Host runtime: `runtime.blood` is a fail-closed WebAssembly
  interpreter for the core integer subset (i32/i64 types, direct
  calls, one memory with a required declared maximum, globals,
  active data, full i32/i64 numeric/control/memory instruction
  set), so executing a guest no longer depends on an external
  runtime supplying fuel/memory bounds. Zero imports, operand
  typing validated before execution, fuel charged per instruction
  and persistent per instance, memory growth bounded by the
  declared maximum and the caller cap, stack/call-depth caps, and
  every trap discards the instance. Imports, tables, floats,
  reference types, a start section, and unknown opcodes/sections
  are refused at instantiation, never approximated. There is no
  unlimited `RuntimeLimits` form.

- QC round 2 hardening: legacy `%uXXXX` escapes produced by
  percent-decoding itself (`%25u002f`, `%25%75002f`) are refused
  like the literal spelling, in resources and patterns alike.
  The narrow `allow_*` helpers refuse the bare `"*"` wildcard
  (a deliberate wildcard uses `Policy.allow(action, "*")`).
  The IANA special-purpose IPv4 /24s (AS112/AMT: `192.31.196.0/24`,
  `192.52.193.0/24`, `192.12.109.0/24`, `192.175.48.0/24`) are
  non-public. `examples/host.mjs` no longer instantiates an
  untrusted guest on the main thread: module-size cap, zero
  imports, declared memory maximum within 256 pages, ABI export
  checks, and worker-thread execution under resource limits with
  a wall-clock kill, covered by `examples/host.test.mjs` in CI.
  Breaking: `allow_*("*")` now returns false and adds no rule;
  paths whose percent-decoding yields a `%uXXXX` escape are
  refused as `encoded_path`.

## [0.1.1] - 2027-01-01

### Changed

- Workspace toolchain pin moved from Blood 0.0.28 to Blood 0.0.29; package patch version bumped for the 0.0.29 retest. SHA256SUMS regenerated (workflow file excluded; it is landed separately).

## [0.1.0] - 2027-01-01

- Audit verification (2026-12-31 report): fullwidth capital
  and digit folding, checked/saturating byte-budget
  arithmetic at u64::MAX, IPv6 public classification, and
  IPv4-mapped CIDR deny matching are pinned by a consolidated
  audit regression test.

- Ethical-review round 5 hardening: local-use NAT64
  (`64:ff9b:1::/48`) destinations are reconstructed per
  RFC 6052 (IPv4 bits around the reserved u octet) instead of
  judged by their low 32 suffix bits, so an explicit allow on
  that prefix can no longer reach an encoded cloud metadata
  address, a v4 CIDR deny down to `/32` catches the embedded
  destination, and an exact `/128` allow naming a NAT64
  metadata embedding is refused at build time. Resolved-connect
  audit records render at most 16 presented addresses plus an
  omission summary, and an over-cap address list is refused on
  length before it is scanned, so it cannot amplify the audit
  log. U+29F9 (big reverse solidus) joins the refused Unicode
  separator look-alikes (and folds to `\` on the deny side).
  Documented firmly, with no ABI change: never clone a live
  `Sandbox`/`HostShim` (a pre-revocation clone keeps the revoked
  grant), and action code 8 (`audit.event`) is host-only
  vocabulary — `sandbox_action_valid(8) == 1` is not invocable
  authority, and removing/renumbering it is a breaking ABI
  change needing an explicit owner decision. Breaking: paths
  containing U+29F9 and connects to local-use NAT64 encodings
  of metadata/denied v4 addresses are now refused; audit
  records for over-cap resolved lists are summarized instead
  of enumerating every address.

- Differential-review round 4 hardening: deny-side fold now
  covers Arabic presentation forms A/B (isolated/initial/medial/
  final forms and ligatures fold to the plain spelling), CJK
  compatibility ideographs (BMP and supplement, to the unified
  ideograph), and mathematical Greek (all five styles, symbols
  and digamma included, through the Greek base). ACE labels must
  now also satisfy bidi/contextual U-label rules: no leading
  combining mark (any Mn/Me/Mc), no RTL/LTR or AN/EN mixing, no
  digit-first RTL label, no mixing of the two Arabic digit sets,
  and geresh / Greek numeral sign / tatweel only in context;
  bidi-invalid patterns are refused at build time instead of
  becoming dead rules. The audit byte ceiling costs each record
  at the larger of its stored form and its exact rendered line,
  so percent-escape expansion of non-ASCII resources can no
  longer render to a multiple of the ceiling.
  `decision_current()` is audit-bound (forged, mutated,
  cross-session, and consumed Decisions are never current), and
  new `decision_current_for()` / `consume_decision_for()` (also
  on the shim) pin the action and servicing clock/deadline and
  make servicing one-shot against replay/double-spend. Shim:
  `fuel_metered()` / `fuel_exhausted()` distinguish an unmetered
  zero budget from a spent one, and `service_env_bytes()` charges
  an environment value's size. Breaking: paths spelling a denied
  name in presentation/compatibility/mathematical-Greek form are
  now refused, bidi/context-invalid ACE labels are refused in
  resources and patterns, and audit byte accounting trips earlier
  on escape-heavy records (`audit_bytes_used()` values change;
  ASCII records cost no less than before). Symbol/emoji U-labels
  still pass; middle-dot/katakana-middle-dot and ZWJ/ZWNJ labels
  remain refused in every context. Cloning a live Sandbox/HostShim
  forks the session (Blood built-in clone) and remains host
  discipline, now documented.

- Differential-review round 3 hardening: deny-side path fold now
  covers the NFKC classes round 2 left open — halfwidth katakana
  (voiced/small forms normalized with their fullwidth bases) and
  halfwidth Hangul jamo, enclosed/parenthesized/dotted/
  double-circled/squared/negative letters and digits, squared
  words, regional indicators, enclosed CJK and square katakana
  words, mathematical alphanumerics, variation selectors and tag
  characters (dropped) — plus Latin Extended-C/D/E, IPA and
  modifier (superscript/subscript) look-alikes, letterlike
  signs, Roman numerals, and vulgar fractions; dot look-alike
  segments are traversal and an invisible-only segment cannot
  hide a denied segment. Network deny rules and the
  metadata/private classification judge the IDNA-folded host, so
  ß/ss and final-sigma spellings, uppercase/fullwidth/enclosed
  U-labels, and ACE-encoded fullwidth metadata/private names
  meet the deny under either IDNA profile (allow rules stay
  exact); U-labels carrying separator look-alikes, variation
  selectors/tags, a vanishing folded label, or an enclosed-digit
  TLD are refused. Capability revocation: `Policy.revoke_allow`
  / `revoke_all_allows` and live-session
  `Sandbox.revoke_allow` / `revoke_all_allows` (also on the shim)
  remove allow grants by canonical or folded spelling, never a
  deny, bump the grant generation (`Decision.generation`,
  `decision_current()`), and are recorded in the audit chain even
  when the log is full. Audit completeness: records carry the
  deciding rule index and grant generation (hash v2, rendered
  line gains both columns), host events (revocation,
  discard/trap/fuel/memory, clock recovery) are chained
  `Action.AuditEvent` records, resolved targets are
  length-prefixed, dropped records report their sequence range,
  and `policy_fingerprint()` pins the live policy beside the
  audit head. Shim memory boundary: `check_memory_pages` with
  checked page arithmetic (a huge page count cannot wrap under
  the cap) and `new_with_initial_memory[_pages]` judging declared
  initial memory at construction; exactly at the cap stays
  allowed. Breaking: `Decision` gains `generation`, audit hash
  and rendered-line formats change, discard/clock-recovery now
  append audit records (counts of guest checks unchanged), and
  the guest ABI is version 3 (action code 8, `audit.event`,
  host-only; `check` refuses it and no rule can name it).

- Differential-review round 2 hardening: deny-side path fold now
  covers Cherokee/Deseret/Osage (and Glagolitic/Coptic/Adlam/Old
  Hungarian/Warang Citi/Medefaidrin/Vithkuqi) case and NFC/NFD
  spellings (Latin Extended-B/Additional, Greek Extended, and
  Cyrillic precomposed letters fold to their base; Hangul
  syllables fold to jamo); Windows 8.3 short names and reserved
  device names are refused in resources and patterns
  (`windows_shortname` / `windows_reserved_name`, breaking for
  literal tilde-digit/device-named files); ACE (`xn--`) labels must
  be canonical punycode for a vetted U-label; only global unicast
  `2000::/3` IPv6 is public (reserved space needs an explicit
  grant); CIDR deny rules match embedded spellings across families
  while allows stay family-exact, and mixed compat ranges
  (`::/96` to `::/126`) are refused at build time; new
  `audit_chain_valid_with_head()` detects audit tail truncation
  against a pinned head/length. Port, CIDR `/0`/`/32`/`/128`, and
  fuel/deadline exact boundaries are pinned by named tests.

- Differential-review hardening: deny-side path fold now covers
  fullwidth capitals/digits (previously mis-folded), Greek/
  Cyrillic/Armenian/Georgian case, Latin Extended-A, ligatures,
  Kelvin/long-s, combining/zero-width marks, and whitespace
  padding; SIIT/ISATAP/Teredo embedded-IPv4 destinations and
  metadata subdomains are classified (metadata embeddings denied
  unconditionally); special-use/LAN name suffixes and
  `3fff::/20`/`5f00::/16`/`2001::/23` are non-public; unmatchable
  wildcard-suffix patterns are refused at build time instead of
  becoming dead deny rules, trailing-dot suffixes canonicalize,
  and embedded-IPv4 CIDR ranges match normalized resources; env
  deny rules match case-folded; a future outlier cannot advance
  the session clock past the deadline horizon whatever its
  verdict; canonicalization helpers refuse oversized input;
  rendered audit lines are ASCII-safe (non-ASCII percent-escaped),
  resolved checks record their presented target/addresses, and
  discard leaves a tombstone; shim fuel spent exactly to zero
  discards the instance; `0.0.0.0/32` / `::/128` count as explicit
  wildcard-bind grants.

- Opaque sandbox state (breaking): `Rule`, `Policy`, `Limits`,
  `Sandbox`, and `AuditEntry` fields are private with read-only
  accessors; the policy/limits are frozen at `Sandbox.new`, rules
  enter only through validated `Policy.add`, and budgets/audit
  cannot be reset or rewritten from outside. `Limits` variants are
  built with `with_*` builders instead of struct literals.
  `Decision` gains `canonical` (the exact form to service, empty on
  deny).
- Resource/probing caps: resources and patterns over 4096 bytes and
  policies over 1024 rules are refused outright; denied checks
  consume a denial budget (`Limits.with_max_denials`, default 1000,
  `denial_budget_exceeded`); the audit log has a byte ceiling
  (`with_max_audit_bytes`, default 4 MiB) beside the entry ceiling;
  byte arithmetic is checked/saturating; rule matching is one pass
  over precomputed rule forms.
- Reference host shim (`HostShim`, `shim.blood`):
  `check_resolved_path` (symlink target must also pass) and
  `check_resolved_connect` (every resolved address judged, first
  pinned, public-name-to-private-answer denied as `dns_rebinding`)
  in the engine, plus per-chunk charging, fuel/memory ceilings, and
  trap discard (`instance_discarded`). Stdio is now a policy action
  (`Action.StdioWrite`, `allow_stdio`, ABI v2 code 7).
- Audit/listen hygiene: audit records are SHA-256 hash-chained
  (`verify_audit` / `audit_chain_valid`), rendering escapes every
  control byte, dropped records and clock repairs leave tombstone
  trailer lines, a future clock outlier no longer poisons the
  session (`recover_clock` for explicit host repair), and
  `net.listen` wildcard binds / privileged ports need explicit
  exact grants (`wildcard_listen` / `privileged_port`).

- Canonicalization before matching, closing deny-bypass spellings:
  filesystem paths collapse empty segments (`/data//secrets` no
  longer slips past a `/data/secrets` deny), percent-decode
  repeatedly, refuse Unicode separator look-alikes and `%uXXXX`
  escapes, and deny rules additionally match a case/Unicode-folded
  form. Hosts lower-case, drop a trailing dot, and parse inet_aton
  and IPv6 spellings to numeric addresses.
- SSRF posture: cloud metadata endpoints denied in every spelling
  (inet_aton, IPv4-mapped, NAT64/6to4-embedded, trailing-dot and
  case variants; allow patterns naming one are refused at build
  time). Non-public `net.connect` destinations (loopback, private,
  link-local, CGNAT, documentation, multicast, reserved,
  `localhost`, single-label, `.local`/`.internal`) require an
  explicit exact-host or non-`/0` CIDR grant — `*` and `*.suffix`
  no longer bless them, so `[::1]` under a wildcard allow is now
  denied (`private_address`). New CIDR patterns (`10.0.0.0/8`,
  `fd00::/8`) and helpers `canonical_fs_path`,
  `canonical_net_host`, and `net_host_is_public` for servicing the
  judged resource and vetting resolved addresses.
- Library shape for registry listing (bloodbank): removed `entry` from the
  library manifest, declared `caps: []` (smallest true set; see manifest),
  moved the example program to the `examples/` workspace member, and pinned
  the toolchain in `workspace.blood`.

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

### Honest limits

- Decisions only: servicing an allowed call is the host
  runtime's job, and the reference `HostShim` performs no I/O.
  Symlinks and DNS are judged on what the host presents, byte
  counts are declared per check, and fuel/memory ceilings must
  be paired with the runtime's own execution limits; a host
  that presents a different target than it services, or
  under-declares chunk sizes, defeats the corresponding budget.
  IDNA validity is not full UTS46. Nothing here is audited or
  certified.

Tested with Blood toolchain 0.0.28.
