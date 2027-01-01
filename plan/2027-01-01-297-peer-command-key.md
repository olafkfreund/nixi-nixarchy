---
status: approved
issue: 297
tiers:
  1: "light — one option, its output and one assertion, with the existing flake check extended first; two files, about 25 lines"
reviewers:
  - codex (diff)   # team default; no plan review: the only step is light and has a check
files:
  - plan/2027-01-01-297-peer-command-key.md
  - nix/hm-module.nix
  - flake.nix   # the check hm-companion-peers only, no input changes
dependencies: []
---

# Plan: a command key for the companion's peers (#297)

## Why

Since nixoarchy-snowflake#298 the companion can ask a peer for one of four fixed commands, such as locking its screen. It reads the key for that from `command_key_file` in `peers.json`
(`app/peers.py`), and only for a peer that also has a visit key. This module can't write the field.

## Proposed outcome

- **O1.** A peer with `commandKeyFile` gets `command_key_file` in `peers.json`; every other peer is written exactly as today.
- **O2.** A store path is refused, and so is a command key without a visit key or the same file for both.

## Design

`peers.*.commandKeyFile`: null by default, otherwise an absolute path outside the store, the same type as `visitKeyFile`. An assertion asks for a `visitKeyFile` that is another file: without one the
companion ignores the field silently, and one key for both would undo the reason for having two. What may be run is decided on the other machine, by `services.nixi-visit.callers.*.commands`.

**Rejected:** a list of commands here (the machine that runs them decides); one key for both.

**Risk:** none for existing configurations: the field appears only when set.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 The field is written for that peer only | flake check `hm-companion-peers` | pre-merge |
| O2 Wrong paths are refused | flake check `hm-companion-peers` | pre-merge |

## Steps

1. `flake.nix:267` (the check first), then `nix/hm-module.nix:240` (the option), `:512` (the assertion) and `:519` (the output) → verify by `nix build .#checks.x86_64-linux.hm-companion-peers`
   Deps: none
   Traps: only the path is written, never the key.
   Skills: none

## Post-merge

Used in nixos_config for p620 and razer, in a change of its own.

## Tests

The check above and `nix flake check --no-build`.

## Rollback

Revert the commit.

## Deviations

None yet.

## Evidence

- 1: `nix build .#checks.x86_64-linux.hm-companion-peers` → builds
- 1 red: `nix build .#checks.x86_64-linux.hm-companion-peers` with the check extended first → error: the option `peers.*.commandKeyFile` does not exist
- O1: `nix build .#checks.x86_64-linux.hm-companion-peers` → builds
- O2: `nix build .#checks.x86_64-linux.hm-companion-peers` → builds

## Review triage
- codex-diff r1: 2 findings
- codex-diff r1 F1 two spellings of one path pass as two files => fixed (paths are compared, tested)
- codex-diff r1 F2 the check looks at one peer only => fixed (the whole list is compared)
