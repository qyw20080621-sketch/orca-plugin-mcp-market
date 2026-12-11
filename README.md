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
  restore / settings). Only event handlers and async callbacks write state.
- `ui/installed.tsx` — Installed tab: the 8 agent groups, ownership badges (Managed, Locally
  modified, Orca global, Manual), drift-aware uninstall with an explicit force, and the inline
  update diff (`UpdateDiffField` table) with confirm/cancel.
- `ui/discover.tsx` — Discover tab: search plus source/sort filters, non-blocking registry warnings,
  and transparent trust signals (namespace, reverse-DNS, Smithery verification, use count, registry
  status) — never a fake "officially certified" claim.
- `ui/installer.tsx` — one install drawer shared by catalog installs and manual imports: server name,
  transport, target agents, `${VAR}` vs literal secret fields, `mcp.planInstall` per-agent conflict
  preview with skip / rename / overwrite, Orca-managed blocks kept blocked, per-agent results and the
  restart banner.
- `ui/sources.tsx` — Sources tab: settings bound to `mcp.getSettings` / `mcp.updateSettings`, and
  backups with confirm-then-restore.
- `ui/forms.tsx`, `ui/i18n.ts` — shared field renderers (agent pickers, secret fields, env/header
  pairs) and the Chinese/English copy chosen from `env.locale`.

Installs write into each agent's own config file, so token overhead stays isolated and outside Orca's
global MCP list; the footer's "Global / Orca Settings (P2 bridge)" section shows and exports the
matching `mcpServers` JSON for Orca Settings → MCP. Any mutation that reports
`requiresRestartAgents` raises a dismissible banner naming the agents that need a new session.

`src/fixtures.ts` holds the realistic mock data shared by `src/panel.test.tsx` and the four
`orca plugin check` scenarios in `src/panel.check.ts` (installed / discover / sources / empty).

## Develop

```sh
orca plugin validate .
orca plugin dev watch .    # loads this folder into Orca and prints its logs and reloads; Ctrl-C unloads it
```

Orca names the publisher after where the plugin is installed from: the GitHub or GitLab owner of
its repository, or `local` for a folder. See
https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md.
