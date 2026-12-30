import type { TraceLifecycle } from "./lifecycle.js"

// Structural subset of @opencode/plugin 2.6.7. The v1 package stays usable
// without installing the v2 SDK or a second Effect runtime.
type Model = { id: string; providerID: string; variant?: string }
type Tokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
type Step = { assistantMessageID: string }
type Tool = Step & { id: string }
type Payloads = {
  "session.inbox.enqueued": { inboxID: string; item: { type: string; payload: { text: string } } }
  "session.inbox.delivered": { inboxID: string }
  "session.inbox.cancelled": { inboxID: string }
  "session.step.started": Step & { agent: string; model: Model; started: number }
  "session.step.first-token": Step
  "session.step.streamed": Step
  "session.text.ended": Step & { ordinal: number; text: string }
  "session.step.ended": Step & { tokens: Tokens; cost: number; finish: string }
  "session.step.failed": Step & { tokens?: Tokens; cost?: number; finish?: string }
  "session.tool.input.started": Tool & { name: string }
  "session.tool.called": Tool & { input: Record<string, unknown> }
  "session.tool.success": Tool & { content: Array<{ text?: string }>; metadata?: unknown }
  "session.tool.failed": Tool
  "session.execution.succeeded": unknown
  "session.execution.failed": unknown
  "session.execution.interrupted": unknown
  "session.deleted": unknown
}
type SessionEvent = {
  [K in keyof Payloads]: {
    type: K
    created: number
    durable: { seq: number }
    data: Payloads[K] & { sessionID: string }
  }
}[keyof Payloads]

export interface V2Context {
  location: { directory: string }
  options: Record<string, unknown>
  event: {
    subscribe(options: { types: Array<keyof Payloads>; signal: AbortSignal }): AsyncIterable<SessionEvent>
  }
}

const types: Array<keyof Payloads> = [
  "session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled",
  "session.step.started", "session.step.first-token", "session.step.streamed",
  "session.text.ended", "session.step.ended", "session.step.failed",
  "session.tool.input.started", "session.tool.called", "session.tool.success", "session.tool.failed",
  "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted",
  "session.deleted",
]

type Prompt = { id: string; text?: string; textLength: number; created: number }
interface Execution {
  prompt?: Prompt
  active: boolean
  step?: { id: string; model: Model; started: number; streamed?: number }
  tools: Map<string, string>
}

export function subscribe(ctx: V2Context, lifecycle: TraceLifecycle) {
  const controller = new AbortController()
  const pending = new Map<string, Prompt>()
  const executions = new Map<string, Execution>()
  // The same durable event can be delivered again. Sequence numbers are per session.
  const sequence = new Map<string, number>()

  async function accept({ type, created, durable, data }: SessionEvent) {
    const { sessionID } = data
    if (!sessionID || durable.seq <= (sequence.get(sessionID) ?? -1)) return
    sequence.set(sessionID, durable.seq)
    if (type === "session.inbox.enqueued") {
      if (data.item.type === "user") {
        const textLength = data.item.payload.text.length
        pending.set(data.inboxID, {
          id: data.inboxID, created, textLength,
          text: lifecycle.allows("userInput") && textLength <= 262144 ? data.item.payload.text : undefined,
        })
      }
      return
    }
    if (type === "session.inbox.cancelled") {
      pending.delete(data.inboxID)
      return
    }
    if (type === "session.inbox.delivered") {
      const prompt = pending.get(data.inboxID)
      pending.delete(data.inboxID)
      if (prompt && !executions.has(sessionID)) {
        executions.set(sessionID, { prompt, active: false, tools: new Map() })
      }
      return
    }
    if (type === "session.deleted") sequence.delete(sessionID)
    const run = executions.get(sessionID)
    if (!run) return
    if (!("assistantMessageID" in data)) {
      executions.delete(sessionID)
      if (!run.active) return
      const success = type === "session.execution.succeeded"
      await lifecycle.onEvent({
        type: success ? "session.idle" : "session.error",
        properties: { sessionID, error: { name: type === "session.execution.failed" ? "ExecutionError" : "Interrupted" } },
      })
      return
    }
    const messageID = data.assistantMessageID
    if (type === "session.step.started") {
      const { agent, model, started } = data
      if (agent === "title" || run.step?.id === messageID) return
      if (run.prompt) {
        const { id, text, textLength, created } = run.prompt
        const ref = { modelID: model.id, providerID: model.providerID }
        await lifecycle.onChatMessage({ sessionID, agent, model: ref, variant: model.variant }, {
          message: { sessionID, id, role: "user", time: { created }, agent, model: ref },
          parts: [{ id, sessionID, messageID: id, type: "text", text, textLength }],
        })
        run.prompt = undefined
        run.active = true
      }
      run.step = { id: messageID, model, started }
      await lifecycle.onChatParams({ sessionID, agent, model }, {}, started)
      return
    }
    const step = run.step
    if (!step || step.id !== messageID) return
    const callID = "id" in data ? data.id : ""
    const tool = run.tools.get(callID)
    switch (type) {
      case "session.step.first-token":
        lifecycle.firstChunk(sessionID, created)
        break
      case "session.step.streamed":
        step.streamed = created
        break
      case "session.text.ended":
        await lifecycle.onEvent({ type: "message.part.updated", properties: {
          part: { sessionID, messageID, id: String(data.ordinal), type: "text", text: data.text },
        } })
        break
      case "session.tool.input.started":
        run.tools.set(callID, data.name)
        break
      case "session.tool.called":
        if (tool) await lifecycle.onToolBefore({ sessionID, callID, tool }, { args: data.input })
        break
      case "session.tool.success":
        if (tool) await lifecycle.onToolAfter({ sessionID, callID, tool, args: undefined }, {
          title: "", metadata: data.metadata,
          output: lifecycle.allows("toolResults") ? data.content.map(item => item.text).join("\n") : "",
        })
        run.tools.delete(callID)
        break
      case "session.tool.failed":
        await lifecycle.onEvent({ type: "message.part.updated", properties: {
          part: { sessionID, messageID, id: callID, callID, type: "tool", tool, state: { status: "error", error: "ToolExecutionError" } },
        } })
        run.tools.delete(callID)
        break
      case "session.step.failed":
      case "session.step.ended":
        run.step = undefined
        await lifecycle.onEvent({ type: "message.updated", properties: { info: {
          id: messageID, sessionID, role: "assistant", modelID: step.model.id, providerID: step.model.providerID,
          time: { created: step.started, completed: step.streamed ?? created },
          tokens: data.tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: data.finish, cost: data.cost, error: type === "session.step.failed" ? { name: "StepError" } : undefined,
        } } })
        break
    }
  }

  // Consume in order without holding up setup or registering competing tool hooks.
  const consume = async () => {
    for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
      if (controller.signal.aborted) break
      await accept(event).catch(() => undefined)
    }
  }
  const done = consume().catch(() => undefined)
  let cleanup: Promise<void> | undefined
  return () => {
    controller.abort()
    return cleanup ??= done.then(() => lifecycle.dispose()).catch(() => undefined)
  }
}
