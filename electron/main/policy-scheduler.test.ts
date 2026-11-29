import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { defaultPreferences } from '../../shared/settings'

const mocks = vi.hoisted(() => ({
  retention: vi.fn(),
  limits: vi.fn()
}))

vi.mock('./retention', () => ({
  applyRetention: mocks.retention, applyLimits: mocks.limits,
  LimitsChangedError: class LimitsChangedError extends Error {}
}))

import { createPolicyScheduler } from './policy-scheduler'

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('storage policy scheduler', () => {
  it('coalesces requests, schedules purge, and warns once for an unchanged limit', async () => {
    vi.useFakeTimers()
    mocks.retention.mockReturnValue([1])
    mocks.limits.mockResolvedValue({ removeIds: [2], blocked: 'protected-count' })
    const changed = vi.fn()
    const schedulePurge = vi.fn()
    const warn = vi.fn()
    const reportError = vi.fn()
    const scheduler = createPolicyScheduler({
      db: {} as Database.Database, root: 'synthetic', getPreferences: () => defaultPreferences,
      changed, schedulePurge, warn, reportError
    })
    scheduler.schedule()
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.retention).toHaveBeenCalledOnce()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(schedulePurge).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.retention).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledOnce()
    expect(reportError).not.toHaveBeenCalled()
    scheduler.stop()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(mocks.retention).toHaveBeenCalledTimes(2)
  })

  it('reports policy errors rather than treating them as success', async () => {
    vi.useFakeTimers()
    const failure = new Error('test failure')
    mocks.retention.mockImplementation(() => { throw failure })
    const reportError = vi.fn()
    const scheduler = createPolicyScheduler({
      db: {} as Database.Database, root: 'synthetic', getPreferences: () => defaultPreferences,
      changed: vi.fn(), schedulePurge: vi.fn(), warn: vi.fn(), reportError
    })
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(250)
    expect(reportError).toHaveBeenCalledWith(failure)
    scheduler.stop()
  })

  it('waits until an open editor is released before enforcing policies', async () => {
    vi.useFakeTimers()
    mocks.retention.mockReturnValue([])
    mocks.limits.mockResolvedValue({ removeIds: [], blocked: null })
    let editing = true
    const scheduler = createPolicyScheduler({
      db: {} as Database.Database, root: 'synthetic', getPreferences: () => defaultPreferences,
      changed: vi.fn(), schedulePurge: vi.fn(), warn: vi.fn(), reportError: vi.fn(), canRun: () => !editing
    })
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.retention).not.toHaveBeenCalled()
    editing = false
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.retention).toHaveBeenCalledOnce()
    scheduler.stop()
  })

  it('abandons storage accounting if an editor opens during the asynchronous check', async () => {
    vi.useFakeTimers()
    mocks.retention.mockReturnValue([])
    let editing = false
    mocks.limits.mockImplementation(async (_db, _root, _settings, currentSettings: () => unknown) => {
      editing = true
      currentSettings()
      return { removeIds: [], blocked: null }
    })
    const reportError = vi.fn()
    const scheduler = createPolicyScheduler({
      db: {} as Database.Database, root: 'synthetic', getPreferences: () => defaultPreferences,
      changed: vi.fn(), schedulePurge: vi.fn(), warn: vi.fn(), reportError, canRun: () => !editing
    })
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(250)
    expect(mocks.limits).toHaveBeenCalledOnce()
    expect(reportError).not.toHaveBeenCalled()
    scheduler.stop()
  })
})
