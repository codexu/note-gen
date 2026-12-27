export interface PlatformSwitchStatusState {
  platform: string | null
  step: string
  skipped?: boolean
  mutated?: boolean
}

const TERMINAL_STEPS = new Set(['completed', 'error', 'cancelled'])

/** True while a platform switch still needs exclusive control of sync settings. */
export function isPlatformSwitchBusy(state: PlatformSwitchStatusState): boolean {
  return Boolean(state.platform && !TERMINAL_STEPS.has(state.step))
}

/**
 * True when a switch still owns a partially applied result. Clean stopped
 * attempts can be replaced, but mutated ones require explicit recovery first.
 */
export function blocksPlatformSwitchWrites(state: PlatformSwitchStatusState): boolean {
  return isPlatformSwitchBusy(state)
    || Boolean(state.platform && state.mutated && state.step !== 'completed')
}

/** True when a new attempt may safely replace a finished or non-mutating stopped attempt. */
export function canReplaceTerminalPlatformSwitch(state: PlatformSwitchStatusState): boolean {
  if (!state.platform) return false
  if (state.step === 'completed') return !state.skipped
  return (state.step === 'error' || state.step === 'cancelled') && !state.mutated
}
