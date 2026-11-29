import type Database from 'better-sqlite3'
import type { Preferences } from '../../shared/settings'
import { applyLimits, applyRetention, LimitsChangedError } from './retention'

class PolicyDeferredError extends Error {}

export function createPolicyScheduler(options: {
  db: Database.Database
  root: string
  getPreferences: () => Preferences
  changed: () => void
  schedulePurge: () => void
  warn: (reason: 'protected-budget' | 'protected-count') => void
  reportError: (error: unknown) => void
  canRun?: () => boolean
}): { schedule: () => void; stop: () => void } {
  let stopped = false
  let running = false
  let pending = false
  let timer: NodeJS.Timeout | undefined
  let lastWarning: 'protected-budget' | 'protected-count' | null = null

  const run = async (): Promise<void> => {
    if (stopped || running) return
    if (options.canRun && !options.canRun()) return
    running = true
    pending = false
    try {
      const settings = options.getPreferences()
      const expired = applyRetention(options.db, settings)
      if (expired.length) {
        options.schedulePurge()
        options.changed()
      }
      const limits = await applyLimits(options.db, options.root, settings, () => {
        if (options.canRun && !options.canRun()) throw new PolicyDeferredError()
        return options.getPreferences()
      })
      if (limits.removeIds.length) {
        options.schedulePurge()
        options.changed()
      }
      if (limits.blocked !== lastWarning) {
        lastWarning = limits.blocked
        if (limits.blocked) options.warn(limits.blocked)
      }
    } catch (error) {
      if (error instanceof LimitsChangedError) pending = true
      else if (error instanceof PolicyDeferredError) pending = false
      else options.reportError(error)
    } finally {
      running = false
      if (pending && !stopped) schedule()
    }
  }
  const schedule = (): void => {
    if (stopped) return
    pending = true
    if (running) return
    clearTimeout(timer)
    timer = setTimeout(() => { void run() }, 250)
  }
  const hourly = setInterval(schedule, 60 * 60 * 1000)
  return {
    schedule,
    stop: () => {
      stopped = true
      clearTimeout(timer)
      clearInterval(hourly)
    }
  }
}
