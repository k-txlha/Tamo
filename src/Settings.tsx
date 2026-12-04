import { useEffect, useRef, useState } from 'react'
import { Settings as SettingsIcon, X } from 'lucide-react'
import type { Preferences, SettingsInfo, Theme } from '../shared/settings'
import type { DockPosition } from '../shared/types'
import { useHorizontalWheel } from './use-horizontal-wheel'

const sections = ['Behaviour', 'Position', 'Appearance'] as const
type Section = typeof sections[number]

function NumberSetting({ label, value, min, max, disabled, revision, onSave }: {
  label: string; value: number; min: number; max?: number; disabled: boolean
  revision: number; onSave: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  const [invalid, setInvalid] = useState(false)
  useEffect(() => { setDraft(String(value)); setInvalid(false) }, [value, revision])
  const save = (): void => {
    const number = Number(draft)
    if (!draft.trim() || !Number.isSafeInteger(number) || number < min || (max !== undefined && number > max)) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (number !== value) onSave(number)
  }
  return <label>{label}<input type="number" min={min} max={max} value={draft} disabled={disabled}
    onChange={(event) => { setDraft(event.target.value); setInvalid(false) }} onBlur={save}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    {invalid && <small role="alert">Enter a whole number between {min} and {max ?? Number.MAX_SAFE_INTEGER}.</small>}</label>
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void
}) {
  return <label className="settings-toggle">{label}<input type="checkbox" checked={checked} disabled={disabled}
    onChange={(event) => onChange(event.target.checked)} /></label>
}

function SettingCard({ eyebrow, title, description, children }: {
  eyebrow: string; title: string; description: string; children: React.ReactNode
}) {
  return <article className="settings-card">
    <header className="settings-card-header">
      <small>{eyebrow}</small>
      <h2>{title}</h2>
      <p>{description}</p>
    </header>
    <div className="settings-card-controls">{children}</div>
  </article>
}

export function Settings({ info, position, onInfo, onClose, onError }: {
  info: SettingsInfo
  position: DockPosition
  onInfo: (info: SettingsInfo) => void
  onClose: () => void
  onError: (reason: unknown) => void
}) {
  const preferences = info.preferences
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const [recording, setRecording] = useState(false)
  const [revision, setRevision] = useState(0)
  const [excluded, setExcluded] = useState(preferences.excludedApps.join(', '))
  const [notice, setNotice] = useState('')
  const [section, setSection] = useState<Section>('Behaviour')
  const cards = useRef<HTMLDivElement>(null)
  useHorizontalWheel(cards, position === 'top', true)
  useEffect(() => setExcluded(preferences.excludedApps.join(', ')), [preferences.excludedApps])
  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (active.current) { onError(new Error('Wait for the current settings change to finish')); return }
    active.current = true
    setBusy(true)
    try { await operation() } catch (error) { onError(error) } finally { active.current = false; setBusy(false) }
  }
  const save = (changes: Partial<Preferences>): void => {
    void run(async () => {
      try { onInfo(await window.whelf.setPreferences({ ...preferences, ...changes })) }
      finally { setRevision((value) => value + 1) }
    })
  }
  const saveShortcut = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') { setRecording(false); return }
    const key = event.key === ' ' ? 'Space'
      : /^[a-z0-9]$/i.test(event.key) ? event.key.toUpperCase()
      : /^F(?:[1-9]|1\d|2[0-4])$/.test(event.key) ? event.key : null
    const modifiers = [
      ...(event.ctrlKey ? ['Ctrl'] : []), ...(event.altKey ? ['Alt'] : []),
      ...(event.shiftKey ? ['Shift'] : []), ...(event.metaKey ? ['Super'] : [])
    ]
    if (!key || !modifiers.length) return
    setRecording(false)
    save({ hotkey: [...modifiers, key].join('+') })
  }
  const pauseValue = preferences.pausedUntil === -1 ? 'indefinite'
    : preferences.pausedUntil !== null && preferences.pausedUntil > Date.now() ? 'timed' : 'active'
  return <section className="settings-panel" aria-label="Settings">
    <header className="settings-header">
      {position === 'top'
        ? <strong>Settings</strong>
        : <span className="settings-title-icon" role="img" aria-label="Settings"><SettingsIcon size="1.0625rem" /></span>}
      <nav className="settings-nav" role="tablist" aria-label="Settings sections">
        {sections.map((name) => <button key={name} type="button" role="tab"
          aria-selected={section === name} className={section === name ? 'active' : ''}
          onClick={() => setSection(name)}>{name}</button>)}
      </nav>
      <button className="settings-close" onClick={onClose} aria-label="Close settings" title="Close settings"><X size="1.0625rem" /></button>
    </header>
    <div className="settings-cards" ref={cards} role="tabpanel" aria-label={section}>
      {section === 'Behaviour' && <>
        <SettingCard eyebrow="Startup" title="Launch" description="Set startup and click behavior.">
          <Toggle label="Start with Windows" checked={preferences.startWithWindows}
            disabled={busy || !info.canStartWithWindows} onChange={(value) => save({ startWithWindows: value })} />
          {!info.canStartWithWindows && <small>Available in the installed app.</small>}
          <label>Click action<select disabled={busy} value={preferences.clickAction}
            onChange={(event) => save({ clickAction: event.target.value === 'copy' ? 'copy' : 'paste' })}>
            <option value="paste">Paste</option><option value="copy">Copy only</option>
          </select></label>
        </SettingCard>
        <SettingCard eyebrow="Clipboard" title="Item actions" description="Choose paste format and reopening.">
          <Toggle label="Paste plain text by default" checked={preferences.pastePlain} disabled={busy}
            onChange={(value) => save({ pastePlain: value })} />
          <Toggle label="Reopen on all items" checked={preferences.reopenAll} disabled={busy}
            onChange={(value) => save({ reopenAll: value })} />
        </SettingCard>
        <SettingCard eyebrow="Access" title="Global shortcut" description="Set the shortcut used to open Whelf.">
          <label>Global shortcut<button disabled={busy} onClick={() => setRecording(true)} onKeyDown={saveShortcut}>
            {recording ? 'Press a shortcut (Esc cancels)' : preferences.hotkey}</button></label>
        </SettingCard>
        <SettingCard eyebrow="Visibility" title="Dock behavior" description="Choose when the dock closes or stays open.">
          <Toggle label="Close after paste" checked={preferences.autoClose} disabled={busy}
            onChange={(value) => save({ autoClose: value })} />
          <Toggle label="Close on focus loss" checked={preferences.closeOnBlur} disabled={busy}
            onChange={(value) => save({ closeOnBlur: value })} />
          <Toggle label="Keep dock open" checked={preferences.keepOpen} disabled={busy}
            onChange={(value) => save({ keepOpen: value })} />
        </SettingCard>
        <SettingCard eyebrow="History" title="Retention" description="Set how long unprotected items are kept.">
          <label>Retention<select disabled={busy}
            value={preferences.retentionDays === null ? 'never' : [1, 7, 30].includes(preferences.retentionDays) ? String(preferences.retentionDays) : 'custom'}
            onChange={(event) => {
              if (event.target.value === 'custom') return
              save({ retentionDays: event.target.value === 'never' ? null : Number(event.target.value) })
            }}>
            <option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
            <option value="custom" disabled>Custom (use the field below)</option><option value="never">Never</option>
          </select></label>
          <NumberSetting label="Custom retention (days)" value={preferences.retentionDays ?? 7} min={1} max={36_500}
            disabled={busy} revision={revision} onSave={(value) => save({ retentionDays: value })} />
        </SettingCard>
        <SettingCard eyebrow="History" title="Protected items" description="Keep comments and uploads during cleanup.">
          <Toggle label="Keep commented items" checked={preferences.keepCommented} disabled={busy}
            onChange={(value) => save({ keepCommented: value })} />
          <Toggle label="Keep uploads" checked={preferences.keepUploads} disabled={busy}
            onChange={(value) => save({ keepUploads: value })} />
          <small>Limits protect pinned items only.</small>
        </SettingCard>
        <SettingCard eyebrow="History" title="Storage limits" description="Limit item count and managed storage.">
          <NumberSetting label="Maximum history items" value={preferences.maxItems} min={1} disabled={busy} revision={revision}
            onSave={(value) => save({ maxItems: value })} />
          <NumberSetting label="Storage budget (MiB)" value={Math.max(1, Math.round(preferences.budgetBytes / 1_048_576))}
            min={1} max={Math.floor(Number.MAX_SAFE_INTEGER / 1_048_576)} disabled={busy} revision={revision}
            onSave={(value) => save({ budgetBytes: value * 1_048_576 })} />
        </SettingCard>
        <SettingCard eyebrow="Files" title="Copy size limit" description="Set the maximum local file size to copy.">
          <NumberSetting label="Copy local files up to (MiB)" value={Math.max(1, Math.round(preferences.copyLimitBytes / 1_048_576))}
            min={1} max={Math.floor(Number.MAX_SAFE_INTEGER / 1_048_576)} disabled={busy} revision={revision}
            onSave={(value) => save({ copyLimitBytes: value * 1_048_576 })} />
          <small>Browser-file drops also have a 100 MiB transfer limit.</small>
        </SettingCard>
        <SettingCard eyebrow="Data" title="Backups" description="Open, export, or restore Whelf data.">
          <button disabled={busy} onClick={() => void run(() => window.whelf.openDataFolder())}>Open data folder</button>
          <button disabled={busy} onClick={() => void run(async () => {
            const path = await window.whelf.exportBackup()
            if (path) setNotice(`Backup exported to ${path}`)
          })}>Export backup</button>
          <button disabled={busy} onClick={() => void run(async () => {
            const result = await window.whelf.importBackup()
            if (result) setNotice(`Imported ${result.imported}; kept ${result.conflicts} existing.${result.skippedCode ? ` Skipped ${result.skippedCode} unsupported code items.` : ''}`)
          })}>Import backup</button>
          {notice && <small role="status">{notice}</small>}
        </SettingCard>
        <SettingCard eyebrow="Privacy" title="Capture control" description="Pause clipboard capture temporarily.">
          <label>Capture pause<select disabled={busy} value={pauseValue} onChange={(event) => {
            const value = event.target.value
            save({ pausedUntil: value === 'active' ? null : value === 'indefinite' ? -1
              : Date.now() + (value === '15m' ? 15 : 60) * 60_000 })
          }}>
            <option value="active">Capture active</option>
            {pauseValue === 'timed' && <option value="timed">Paused until {new Date(preferences.pausedUntil!).toLocaleTimeString()}</option>}
            <option value="15m">Pause 15 minutes</option><option value="1h">Pause 1 hour</option>
            <option value="indefinite">Pause until resumed</option>
          </select></label>
        </SettingCard>
        <SettingCard eyebrow="Privacy" title="Excluded apps" description="Ignore content from selected apps.">
          <label>Executable names<input value={excluded} disabled={busy}
            placeholder="example.exe, other.exe" onChange={(event) => setExcluded(event.target.value)}
            onBlur={() => {
              const names = excluded.split(',').map((name) => name.trim()).filter(Boolean)
              if (JSON.stringify(names) !== JSON.stringify(preferences.excludedApps)) save({ excludedApps: names })
            }} /></label>
        </SettingCard>
        <SettingCard eyebrow="Privacy" title="Capture types" description="Choose which content types to save.">
          <Toggle label="Capture images" checked={preferences.captureImages} disabled={busy}
            onChange={(value) => save({ captureImages: value })} />
          <Toggle label="Capture files" checked={preferences.captureFiles} disabled={busy}
            onChange={(value) => save({ captureFiles: value })} />
        </SettingCard>
        <SettingCard eyebrow="Privacy" title="Sensitive content" description="Skip likely secrets and clear history on restart.">
          <Toggle label="Skip likely secrets" checked={preferences.skipSecrets} disabled={busy}
            onChange={(value) => save({ skipSecrets: value })} />
          <small>Detection is imperfect and may miss secrets or skip harmless text.</small>
          <Toggle label="Clear unpinned history on restart" checked={preferences.clearOnRestart} disabled={busy}
            onChange={(value) => save({ clearOnRestart: value })} />
        </SettingCard>
      </>}
      {section === 'Position' && <>
        <SettingCard eyebrow="Placement" title="Edge placement" description="Choose the screen edge for the dock.">
          <div className="settings-choice-row">
            {(['left', 'top', 'right'] as const).map((value) => <button key={value} type="button"
              className={position === value ? 'selected' : ''} disabled={busy}
              onClick={() => void run(() => window.whelf.setDockPosition(value))}>
              {value[0]!.toUpperCase()}{value.slice(1)}
            </button>)}
          </div>
        </SettingCard>
        <SettingCard eyebrow="Display monitor" title="Display screen" description="Choose which display shows Whelf.">
          <label>Display<select disabled={busy} value={preferences.displayId === null ? '' : String(preferences.displayId)}
            onChange={(event) => save({ displayId: event.target.value ? Number(event.target.value) : null })}>
            <option value="">Cursor display</option>
            {preferences.displayId !== null && !info.displays.some((display) => display.id === preferences.displayId) &&
              <option value={preferences.displayId}>Unavailable display (using cursor)</option>}
            {info.displays.map((display) => <option key={display.id} value={display.id}>{display.label}</option>)}
          </select></label>
        </SettingCard>
        <SettingCard eyebrow="Location hint" title="Edge activation" description="Open the dock when you reach its edge.">
          <Toggle label="Open on edge hover" checked={preferences.edgeHover} disabled={busy}
            onChange={(value) => save({ edgeHover: value })} />
          <NumberSetting label="Hover delay (ms)" value={preferences.hoverDelay} min={0} max={10_000} disabled={busy} revision={revision}
            onSave={(value) => save({ hoverDelay: value })} />
        </SettingCard>
        <SettingCard eyebrow="Top edge" title="Fullscreen behavior" description="Avoid edge activation over fullscreen apps.">
          <Toggle label="Disable edge hover in fullscreen" checked={preferences.hideFullscreen} disabled={busy}
            onChange={(value) => save({ hideFullscreen: value })} />
        </SettingCard>
      </>}
      {section === 'Appearance' && <>
        <SettingCard eyebrow="Interface" title="UI scale" description="Adjust the size of the interface.">
          <div className="settings-choice-row" role="group" aria-label="UI scale">
            {(['compact', 'default', 'large'] as const).map((value) => <button key={value} type="button"
              className={preferences.uiScale === value ? 'selected' : ''} aria-pressed={preferences.uiScale === value}
              disabled={busy} onClick={() => save({ uiScale: value })}>
              {value[0]!.toUpperCase()}{value.slice(1)}
            </button>)}
          </div>
        </SettingCard>
        <SettingCard eyebrow="Theme" title="Color theme" description="Choose theme and accent colors.">
          <select aria-label="Theme" className="settings-theme-select" disabled={busy} value={preferences.theme}
            onChange={(event) => save({ theme: event.target.value as Theme })}>
            <option value="system">System</option><option value="pitch-black">OLED Black</option><option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
          {preferences.accent !== null && <button className="settings-reset-accent" disabled={busy}
            onClick={() => save({ accent: null })}>Use theme accent</button>}
        </SettingCard>
        <SettingCard eyebrow="Feedback" title="Indicators" description="Show feedback after copying.">
          <Toggle label="Show copy indicator" checked={preferences.copyIndicator} disabled={busy}
            onChange={(value) => save({ copyIndicator: value })} />
        </SettingCard>
      </>}
    </div>
  </section>
}
