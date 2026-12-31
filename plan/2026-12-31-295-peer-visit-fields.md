---
status: approved
issue: 295
tiers:
  1: "light — two options and their output, with the existing flake check extended first; two files, about 30 lines"
reviewers:
  - codex (diff)   # team default; no plan review: the only step is light and has a check
files:
  - plan/2026-12-31-295-peer-visit-fields.md
  - nix/hm-module.nix
  - flake.nix   # the check hm-companion-peers only, no input changes
dependencies: []
---

# Plan: visit fields for the companion's peers (#295)

## Why

Since nixoarchy-snowflake#291 the companion reads `visit_port` and `visit_key_file` per peer from `peers.json`. This module can't
write them, so visits can't be set up from the NixOS configuration.

## Proposed outcome

- **O1.** A peer with `visitKeyFile` gets both fields in `peers.json`; a peer without it is written exactly as today.
- **O2.** A key file in the Nix store is refused.

## Design

Two options in the `peers` submodule (`nix/hm-module.nix:219`):

- `visitKeyFile`: null by default, otherwise an absolute path outside the store, the same type as `peerTokenFile`. Setting it is what
  turns visits to that peer on.
- `visitPort`: 9189 by default, the port of `services.nixi-visit`.

`peers.json` (`nix/hm-module.nix:505`) gets `visit_port` and `visit_key_file` only when the key file is set.

**Rejected:** a port without a default, which needs an extra rule that both must be set.

**Risk:** none for existing users, as nothing changes without the new option.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 A peer with visitKeyFile gets both fields, one without is written as today | flake check `hm-companion-peers` | pre-merge |
| O2 A key file in the Nix store is refused | flake check `hm-companion-peers` | pre-merge |

## Steps

1. `flake.nix`, check `hm-companion-peers`: the two new cases first, and see it fail. Then `nix/hm-module.nix:219` and `:505`
   → verify by `nix build .#checks.x86_64-linux.hm-companion-peers`.
   Deps: none
   Traps: `peers.json` for peers without a key must stay the same, byte for byte.
   Skills: none

## Post-merge

None; the setup of the two machines is nixos_config#4026.

## Tests

`nix flake check`. Expected: exit 0.

## Rollback

Revert the commit.

## Deviations

None yet.

## Evidence

- 1: e9eecd5
- 1 red: `nix build .#checks.x86_64-linux.hm-companion-peers` → error: the option `peers.*.visitKeyFile` does not exist
- 1: `nix build .#checks.x86_64-linux.hm-companion-peers` → exit 0
- O1: `nix build .#checks.x86_64-linux.hm-companion-peers` → exit 0; only the peer with a key has the two fields
- O2: `nix build .#checks.x86_64-linux.hm-companion-peers` → exit 0; a key path in the store does not evaluate
- O1: `nix flake check -L` → exit 0

## Review triage

- codex-diff r1: 1 finding
- codex-diff r1 F1 `visitPort = 0` is accepted here and refused by the companion => rejected: `types.port` is what NixOS uses for ports, the `port` option beside it is the same, and no door can listen on port 0
