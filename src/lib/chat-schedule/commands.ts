type Launch = (syncId: string, manual: boolean, preview: boolean) => Promise<void>

let launch: Launch | undefined

// Only the main app window owns the scheduler. Menu actions and the Agent
// share its execution path, including the same workspace and busy checks.
export function registerScheduleRunner(runner: Launch) {
  launch = runner
  return () => {
    if (launch === runner) launch = undefined
  }
}

export async function runSchedule(syncId: string, preview = false) {
  if (!launch) throw new Error('SCHEDULER_NOT_READY')
  await launch(syncId, true, preview)
}
