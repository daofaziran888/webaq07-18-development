import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadState,
  saveState,
  resetWindow,
  latestVerification,
  receiptsForTicket,
  type RepairWindowState,
} from '@/diagnostic/window-store'
import type { ProofPackage, PackageVerifyResult, WindowLedger } from '@/diagnostic/core'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
}

beforeEach(() => {
  ;(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage()
})

function pkg(packageId: string, ticketId: string): ProofPackage {
  return {
    packageId,
    ticketId,
    school: '合成学校',
    createdAt: '2026-12-12T00:00:00.000Z',
    items: [],
    digest: `digest-${packageId}`,
  }
}

function verification(packageId: string, matched: number): PackageVerifyResult {
  return {
    packageId,
    ticketId: packageId.includes('T1') ? 'T1' : 'T2',
    digestOk: true,
    items: [],
    matched,
    missing: 0,
    mismatched: 0,
  }
}

describe('维修窗口持久化', () => {
  it('首次加载返回带班组名录的默认状态', () => {
    const state = loadState()
    expect(state.tickets).toEqual([])
    expect(state.ledger.crews).toContain('甲维修班')
    expect(state.ledger.crews).toContain('乙接班班')
  })

  it('保存后可从 localStorage 恢复', () => {
    const state = loadState()
    state.ledger.receipts.push({
      slipId: 'S1',
      ticketId: 'T1',
      refId: 'R1',
      edition: 'E1',
      crew: '甲维修班',
      result: '试修完成',
      acceptedAt: '2026-12-12T01:00:00.000Z',
    })
    saveState(state)
    const reloaded = loadState()
    expect(reloaded.ledger.receipts).toHaveLength(1)
    expect(reloaded.ledger.receipts[0].slipId).toBe('S1')
  })

  it('latestVerification 取该报错单最新一个包的核验结果，不串单', () => {
    const state: RepairWindowState = loadState()
    state.packages = [pkg('PKG-T1-1', 'T1'), pkg('PKG-T1-2', 'T1'), pkg('PKG-T2-1', 'T2')]
    state.verifications = [
      verification('PKG-T1-1', 1),
      verification('PKG-T1-2', 2),
      verification('PKG-T2-1', 1),
    ]
    const latest = latestVerification(state, 'T1')
    expect(latest?.pkg.packageId).toBe('PKG-T1-2')
    expect(latest?.verification.matched).toBe(2)
    expect(latestVerification(state, 'NOPE')).toBeNull()
  })

  it('receiptsForTicket 只返回本报错单的收件', () => {
    const ledger: WindowLedger = {
      crews: ['甲维修班'],
      receipts: [
        { slipId: 'S1', ticketId: 'T1', refId: 'R', edition: 'E', crew: '甲维修班', result: 'x', acceptedAt: 't' },
        { slipId: 'S2', ticketId: 'T2', refId: 'R', edition: 'E', crew: '甲维修班', result: 'y', acceptedAt: 't' },
      ],
    }
    expect(receiptsForTicket(ledger, 'T1').map((r) => r.slipId)).toEqual(['S1'])
  })

  it('resetWindow 清空并回到默认状态', () => {
    const state = loadState()
    state.tickets.push({
      ticketId: 'T1',
      school: '校',
      createdAt: 't',
      items: [],
    })
    saveState(state)
    const reset = resetWindow()
    expect(reset.tickets).toEqual([])
  })
})
