# MCP Market

An [Orca](https://github.com/stablyai/orca) plugin (`worker-panel`) to discover, install, update, and remove MCP servers across **8 local AI coding agents** without polluting Orca's global MCP list or bloating unrelated agents' tool schemas.

## Install

```sh
orca plugin install qyw20080621-sketch/orca-plugin-mcp-market
```

Review the permissions prompt (`trusted-worker`, `storage:own`, `workspace:read`, `agent:read`) and approve with `--approve <fingerprint>` as printed by Orca.

## Supported Agents & Config Formats

| Agent | Config Path | Format | Notes |
|---|---|---|---|
| Codex | `~/.codex/config.toml` | TOML | Managed fenced blocks under `[mcp_servers.<name>]` |
| Grok | `~/.grok/config.toml` | TOML | Managed fenced blocks under `[mcp_servers.<name>]` |
| Cursor | `~/.cursor/mcp.json` | JSON | `mcpServers.<name>` |
| OpenCode | `~/.config/opencode/opencode.json` | JSON | `mcp.<name>` (`local` / `remote`) |
| CodeBuddy | `~/.codebuddy/.mcp.json` | JSON | `mcpServers.<name>` |
| GitHub Copilot | `~/.copilot/mcp-config.json` | JSON | `mcpServers.<name>` |
| Antigravity | `~/.gemini/config/mcp_config.json` | JSON | `mcpServers.<name>` (safe on 0-byte file) |
| DeepSeek Harness (ACP) | `~/.dsh/profiles/acp/cordis.patch.yml` | YAML | Lossless CST `- insert:` preserving `llm-pi-ai` |

## Architecture

- `src/protocol.ts` — Strongly typed `PluginRequests` and `PluginPanelEvents` contract shared between panel and worker.
- `src/worker.ts` & `src/core/` — Core engine (`engine.ts`), Official MCP Registry `v0.1` + Smithery clients (`registry.ts`), salted-hash redacted ledger (`ledger.ts`), snapshot backups (`backups.ts`), secret redaction/validation (`secrets.ts`), atomic file writes (`atomic-fs.ts`), and format-preserving adapters (`adapters/`).
- Orca `# BEGIN ORCA MCP SERVERS ...` blocks are treated as read-only and never overwritten. Uninstalling checks the ledger hash first (requiring explicit `force` when locally modified) to leave unrelated bytes untouched.

## Panel

`src/panel.tsx` draws the MCP Market UI with Orca Components (`"ui": "components"`: no DOM tags, every
element comes from `orca`). The UI sub-modules live in `src/ui/`:

- `ui/state.ts` — atoms plus the `plugin.request` actions (load / install / uninstall / update /
  restore / sync / export / settings), including the cross-agent fingerprint comparison used by the
  deployment summary. Only event handlers and async callbacks write state.
- `ui/installed.tsx` — Installed tab: the 8 agent groups, ownership badges (Managed, Locally
  modified, Orca global, Manual), drift-aware uninstall with an explicit force, manual-entry
  uninstall behind a snapshot warning, the cross-agent deployment summary, the in-place
  **Convert / Sync** drawer, the multi-select **global `mcpServers` JSON** generator, and the inline
  update diff (`UpdateDiffField` table) with confirm/cancel.
- `ui/discover.tsx` — Discover tab: search plus source/sort filters, non-blocking registry warnings,
  and transparent trust signals (namespace, reverse-DNS, Smithery verification, use count, registry
  status) — never a fake "officially certified" claim.
- `ui/installer.tsx` — one install drawer shared by catalog installs and manual imports: server name,
  transport, target agents, `${VAR}` vs literal secret fields, `mcp.planInstall` per-agent conflict
  preview with skip / rename / overwrite, Orca-managed blocks kept blocked, per-agent results and the
  restart banner.
- `ui/sources.tsx` — Sources tab: settings bound to `mcp.getSettings` / `mcp.updateSettings`, and
  backups with confirm-then-restore; snapshot reasons cover install, overwrite, update, restore,
  uninstall, sync and move.
- `ui/forms.tsx`, `ui/i18n.ts` — shared field renderers (agent pickers, sync target pickers with
  cross-agent status, secret fields, env/header pairs) and the Chinese/English copy chosen from
  `env.locale`.

Installs write into each agent's own config file, so token overhead stays isolated and outside Orca's
global MCP list; the footer's "Global / Orca Settings (P2 bridge)" section shows and exports the
matching `mcpServers` JSON for Orca Settings → MCP. Any mutation that reports
`requiresRestartAgents` raises a dismissible banner naming the agents that need a new session.

`src/fixtures.ts` holds the realistic mock data shared by `src/panel.test.tsx` and the
`orca plugin check` scenarios in `src/panel.check.ts` (installed / global-json / discover / sources /
empty).

## What's new in 0.2.0

### Manual uninstall (Orca entries stay read-only)

Entries with `ownership: "manual"` can now be uninstalled from the card, but only after an inline
`Callout` warning explains that the entry was installed manually or externally and that a **full
snapshot backup of that agent's config file** is taken first. `Confirm uninstall` calls
`mcp.uninstall`; `Cancel` closes the warning without touching the disk. `ownership: "orca"` entries
remain strictly read-only (their uninstall button is disabled with an explanatory note).

### Cross-agent deployment summary and in-place Convert / Sync

When a server name exists on two or more agents, each card shows a compact line such as
`Deployed: Codex, Cursor, Antigravity (differs)` (`分布：...（有差异）`). It compares
`configFingerprint`, falling back to canonicalised `JSON.stringify(config)` when a fixture or an
older scan has no fingerprint.

Every card — including `manual` and `orca` entries — has a **Convert / Sync** button that opens an
in-place drawer inside that card:

- **Presets** — `All 8 Agents` (all seven other agents), `Align differing copies` (only agents whose
  copy of the same name differs, switching `conflictPolicy` to `overwrite`) and `Clear`.
- **Targets with cross-agent status** — the source agent is a disabled, always-checked checkbox
  (`(Source)`), installed copies are marked `(Installed · identical)` or `(Installed · differs)`, and
  the rest are `(Not installed)`.
- **Conflict policy** — `skip` / `rename` (with an optional new name) / `overwrite`.
- **Optional move (`removeSource`, unchecked by default)** — `Remove original after transfer (Move,
  auto-backed up)`. It is disabled for Orca-managed entries (they may only be copied), and a
  `mcp-market-modified` source additionally requires `Force move modified original`
  (`forceRemoveSource`) before `mcp.sync` is allowed; until then the submit button stays disabled.
- **Results** — a per-target table (`installed` / `skipped` / `blocked` / `failed` plus `backupId`),
  `sourceRemoved` / `sourceBackupId` / `sourceRemovalMessage` feedback, and the usual restart banner
  fed with `requiresRestartAgents`. Because the source card disappears after a successful move, the
  source backup id is echoed at panel level as well.

### Multi-select global `mcpServers` JSON

Installed MCP cards have selection checkboxes plus a quick `Export JSON` button; the collapsible
**Export Global JSON** section at the top of the Installed tab shows the selected count, `Select
all` / `Clear`, and an `Include literal secrets (default replaces with ${VAR})` switch (off by
default). `Generate Global JSON` calls `mcp.exportGlobalJson` and renders the result with
`CodeView language="json"`, the `serverCount`, a `redactedEnvVars` notice
(`已自动转为 ${VAR} 占位符: ...`), and `conflicts` / `warnings` callouts when present.
`Save .json file` hands the text to `files.saveAs` as `orca-global-mcp.json`; a one-line tip points to
Orca Settings → Global MCP for pasting it in.

### Fixtures, check scenarios and tests

`src/fixtures.ts` now ships `configFingerprint`s, three copies of `github` (identical on Cursor,
diverging on Antigravity), sync/move backup snapshots, and stateful `mcp.sync` /
`mcp.exportGlobalJson` / `mcp.uninstall` handlers (`statefulInstalledMock()`).
`src/panel.check.ts` renders installed / global-json / discover / sources / empty scenarios, and
`src/panel.test.tsx` covers manual uninstall confirmation, the Orca read-only note, sync presets,
status hints, move + drift gate, the Orca-disabled move, and multi-select export with `${VAR}`
redaction and `files.saveAs`.

## Develop

```sh
orca plugin validate .
orca plugin dev watch .    # loads this folder into Orca and prints its logs and reloads; Ctrl-C unloads it
```

Orca names the publisher after where the plugin is installed from: the GitHub or GitLab owner of
its repository, or `local` for a folder. See
https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md.
