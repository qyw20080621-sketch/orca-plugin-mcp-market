import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  withSettings: {
    storage: {
      'mcp-market:settings:v1': {
        enableOfficialRegistry: true,
        enableSmithery: true,
        defaultSort: 'popular',
        defaultConflictPolicy: 'skip',
        defaultTargetAgents: ['codex', 'cursor', 'opencode']
      }
    }
  }
})
