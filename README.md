# MCP Market

A right-sidebar panel (`src/panel.tsx`) and the plugin's own worker (`src/worker.ts`). The panel asks with `plugin.request`, the worker answers with `orca.panels.handle`, keeps the total in `orca.storage` and tells every open panel with `orca.panels.post`; `src/protocol.ts` types both sides. Orca transpiles both files when they load, so there is no build step: save and the panel or worker reloads (a worker reload drops its in-memory state, so keep what must last in storage). `orca plugin test .` runs `src/panel.test.tsx` and `src/worker.test.ts` in Node with `orca/testing`, and `orca plugin check .` renders the panel with the worker in each `src/panel.check.ts` scenario; `npx tsc -p .` type-checks against the typings `orca plugin types .` writes to `.orca/types/`. With the folder loaded, `orca plugin dev request . counter.add --data '{"by":1}'` calls the worker as the panel does.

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
