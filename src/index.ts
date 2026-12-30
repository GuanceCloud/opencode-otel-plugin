import { subscribe, type V2Context } from "./v2.js"
import type { Hooks, Plugin, PluginModule } from "@opencode-ai/plugin"
import { resolveConfig } from "./config.js"
import { createFileLogger } from "./filelog.js"
import { TraceLifecycle, type LifecycleLogger } from "./lifecycle.js"
import { createTelemetry } from "./telemetry.js"

export { resolveConfig, type PluginConfig, type ContentCaptureMode } from "./config.js"
export { sanitize, stringifySanitized } from "./redaction.js"

const PERSISTED_MESSAGES = new Set([
  "gtrace disabled",
  "uploaded spans",
  "uploaded metrics",
  "failed",
])

async function initialize(directory: string, options: Record<string, unknown>) {
  const config = resolveConfig(options, process.env, { cwd: directory })
  const fileLog = createFileLogger(config)
  if (config.configSourceWarnings.length) {
    const location = config.configSourceWarnings.find(w => w.startsWith("PRIVACY_POLICY_INVALID"))
    await fileLog("warn", location ?? "PRIVACY_POLICY_INVALID at gtrace.json", undefined)
  }
  if (!config.enabled) {
    await fileLog("info", "gtrace disabled", undefined)
    return undefined
  }

  const log: LifecycleLogger = async (level, message, extra = {}) => {
    if (!PERSISTED_MESSAGES.has(message)) return
    await fileLog(level, message, extra)
  }

  const runtime = createTelemetry(config, log)
  const lifecycle = new TraceLifecycle(runtime, config, directory, log)

  // Telemetry failures must not reject a host hook and abort business execution.
  const safely = async (hook: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action()
    } catch {
      try {
        // Do not log the exception: it may contain tool output or credentials.
        await log("warn", "failed", { stage: "hook", hook })
      } catch {
        // Diagnostic logging must also fail open.
      }
    }
  }

  return { lifecycle, safely }
}

export const OpenCodeOtelPlugin: Plugin = async (input, options = {}) => {
  const runtime = await initialize(input.directory, options)
  if (!runtime) return {}
  const { lifecycle, safely } = runtime
  const hooks: Hooks = {
    "chat.message": async (hookInput, output) => {
      await safely("chat.message", () => lifecycle.onChatMessage(hookInput, output))
    },
    "experimental.chat.messages.transform": async (hookInput, output) => {
      await safely("experimental.chat.messages.transform", () =>
        lifecycle.onMessagesTransform(hookInput, output),
      )
    },
    "chat.params": async (hookInput, output) => {
      await safely("chat.params", () => lifecycle.onChatParams(hookInput, output))
    },
    "tool.execute.before": async (hookInput, output) => {
      await safely("tool.execute.before", () => lifecycle.onToolBefore(hookInput, output))
    },
    "tool.execute.after": async (hookInput, output) => {
      await safely("tool.execute.after", () => lifecycle.onToolAfter(hookInput, output))
    },
    event: async ({ event }) => {
      await safely("event", () => lifecycle.onEvent(
        event as unknown as {
          type: string
          properties: Record<string, unknown>
        },
      ))
    },
    dispose: async () => {
      await safely("dispose", () => lifecycle.dispose())
    },
  }
  return hooks
}

async function setup(ctx: V2Context) {
  try {
    const runtime = await initialize(ctx.location.directory, ctx.options)
    if (runtime) return subscribe(ctx, runtime.lifecycle)
  } catch {
    // A telemetry initialization failure must not prevent OpenCode startup.
  }
}

const pluginModule: PluginModule & { setup: typeof setup } = {
  setup,
  id: "opencode-otel-plugin",
  server: OpenCodeOtelPlugin,
}

export default pluginModule
