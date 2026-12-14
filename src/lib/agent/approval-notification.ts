import { getCurrentWindow } from "@tauri-apps/api/window"
import { invoke } from "@tauri-apps/api/core"
import { isPermissionGranted } from "@tauri-apps/plugin-notification"

interface AgentNotification {
  title: string
  body: string
}

async function isAppInBackground() {
  if (typeof window === "undefined") return false
  if (document.visibilityState !== "visible") return true

  try {
    return !(await getCurrentWindow().isFocused())
  } catch {
    return false
  }
}

/** Only notify in the background and never prompt for permission during a run. */
export async function notifyAgentInBackground({ title, body }: AgentNotification) {
  if (!(await isAppInBackground())) return

  try {
    const permissionGranted = await isPermissionGranted()

    if (permissionGranted) {
      await invoke('plugin:notification|notify', { options: { title, body } })
    }
  } catch (error) {
    console.warn("Unable to send Agent notification:", error)
  }
}
