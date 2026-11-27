# Changelog

## [0.2.0] - 2026-11-28

### Added

- Load `CLAUDE.local.md` the same way as `AGENTS.local.md`. In a folder that has both, `AGENTS.local.md` comes first.

### Changed

- A local file with the same content as a file already in the context (a hard link or a copy, such as a `CLAUDE.local.md` linked to `AGENTS.local.md`) is not added. Before, only the same file reached through a symlink was skipped.

## [0.1.1] - 2026-11-20

### Fixed

- An `AGENTS.local.md` reached through two paths (a symlink and its target) was added twice ([#1](https://github.com/cardmage/pi-agents-local/issues/1)).

## [0.1.0] - 2026-11-20

### Added

- Load `AGENTS.local.md` right after each context file Pi loaded (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`) from the same folder.
- `/agents-local` command that shows the added files.
