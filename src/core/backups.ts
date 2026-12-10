import { randomUUID } from 'node:crypto'
import type { JsonValue } from 'orca/host'
import type { AgentId, BackupRecord } from '../protocol.ts'
import type { StorageLike } from './types.ts'

const BACKUP_INDEX_KEY = 'mcp-market:backups:index:v1'
const BACKUP_PAYLOAD_PREFIX = 'mcp-market:backups:data:v1:'
const MAX_BACKUPS = 40

export interface BackupSnapshot {
  record: BackupRecord
  previousContent: string
}

export class BackupStore {
  private readonly storage: StorageLike

  constructor(storage: StorageLike) {
    this.storage = storage
  }

  async list(): Promise<BackupRecord[]> {
    const raw = await this.storage.get(BACKUP_INDEX_KEY)
    if (!Array.isArray(raw)) return []
    return (raw as unknown as BackupRecord[]).slice().sort((a, b) => b.createdAt - a.createdAt)
  }

  async saveBackup(params: {
    agentId: AgentId
    targetPath: string
    serverName: string
    reason: BackupRecord['reason']
    existedBefore: boolean
    previousContent: string
    now?: number
  }): Promise<BackupRecord> {
    const createdAt = params.now ?? Date.now()
    const id = `bk_${createdAt}_${randomUUID().slice(0, 8)}`
    const record: BackupRecord = {
      id,
      agentId: params.agentId,
      targetPath: params.targetPath,
      serverName: params.serverName,
      reason: params.reason,
      existedBefore: params.existedBefore,
      createdAt
    }

    await this.storage.set(`${BACKUP_PAYLOAD_PREFIX}${id}`, {
      existedBefore: params.existedBefore,
      previousContent: params.previousContent
    } as unknown as JsonValue)

    const current = await this.list()
    const next = [record, ...current]
    const overflow = next.slice(MAX_BACKUPS)
    const kept = next.slice(0, MAX_BACKUPS)

    await this.storage.set(BACKUP_INDEX_KEY, kept as unknown as JsonValue)
    for (const old of overflow) {
      await this.storage.delete(`${BACKUP_PAYLOAD_PREFIX}${old.id}`).catch(() => {})
    }

    return record
  }

  async getSnapshot(backupId: string): Promise<BackupSnapshot | null> {
    const records = await this.list()
    const record = records.find((r) => r.id === backupId)
    if (!record) return null

    const raw = await this.storage.get(`${BACKUP_PAYLOAD_PREFIX}${backupId}`)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null
    }
    const payload = raw as Record<string, unknown>
    return {
      record,
      previousContent: typeof payload.previousContent === 'string' ? payload.previousContent : ''
    }
  }
}
