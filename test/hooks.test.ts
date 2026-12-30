import type { Hooks, Plugin } from "@opencode-ai/plugin"
import { ROOT_CONTEXT, trace } from "@opentelemetry/api"
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base"
import { afterEach, describe, expect, it, vi } from "vitest"
import plugin, { OpenCodeOtelPlugin } from "../src/index.js"
import { TraceLifecycle } from "../src/lifecycle.js"
import { createTelemetry } from "../src/telemetry.js"
import { createFileLogger } from "../src/filelog.js"

vi.mock("../src/telemetry.js", () => ({ createTelemetry: vi.fn() }))
vi.mock("../src/filelog.js", () => ({ createFileLogger: vi.fn() }))

afterEach(() => vi.restoreAllMocks())

function mockRuntime() {
  const exporter = new InMemorySpanExporter()
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
  const log = vi.fn().mockResolvedValue(undefined)
  vi.mocked(createFileLogger).mockReturnValue(log)
  vi.mocked(createTelemetry).mockReturnValue({
    tracer: provider.getTracer("test"),
    contextFor: (span) => trace.setSpan(ROOT_CONTEXT, span),
    recordWorkflow: vi.fn(), recordOperation: vi.fn(), recordTokenUsage: vi.fn(),
    forceFlush: () => provider.forceFlush(), shutdown: () => provider.shutdown(),
  })
  return { exporter, provider, log }
}

async function setup() {
  const { exporter, provider, log } = mockRuntime()
  const hooks = await OpenCodeOtelPlugin({ directory: "/tmp" } as Parameters<Plugin>[0], {
    enabled: true, captureContent: "full",
  })
  return { hooks, exporter, provider, log }
}

describe("host hook isolation", () => {
  it("completes tools with missing args, output and metadata and preserves host results", async () => {
    const { hooks, exporter, provider } = await setup()
    try {
      const input = { tool: "db2", sessionID: "session", callID: "call", args: undefined }
      const result = { title: "db2", output: undefined, metadata: undefined }
      await expect(hooks["tool.execute.before"]!(input, { args: undefined })).resolves.toBeUndefined()
      await expect(hooks["tool.execute.after"]!(input,
        result as unknown as Parameters<NonNullable<Hooks["tool.execute.after"]>>[1],
      )).resolves.toBeUndefined()
      expect(result).toEqual({ title: "db2", output: undefined, metadata: undefined })
      const tool = exporter.getFinishedSpans().find((span) => span.name === "tool:db2")
      expect(tool?.attributes.tool_result_status).toBe("success")
      expect(tool?.attributes["gen_ai.tool.call.result"]).toBe("[Unserializable]")
      await hooks.dispose!()
    } finally { await provider.shutdown() }
  })

  it.each([
    ["chat.message", "onChatMessage"],
    ["experimental.chat.messages.transform", "onMessagesTransform"],
    ["chat.params", "onChatParams"],
    ["tool.execute.before", "onToolBefore"], ["tool.execute.after", "onToolAfter"],
    ["event", "onEvent"], ["dispose", "dispose"],
  ] as const)("contains sync and async failures from %s, including logger failures", async (hook, method) => {
    const { hooks, provider, log } = await setup()
    try {
      const spy = vi.spyOn(TraceLifecycle.prototype, method)
      const invoke = hooks[hook] as (...args: unknown[]) => Promise<void>
      const output = Object.freeze({ output: "business result" })
      spy.mockImplementationOnce(() => { throw new Error("secret payload") })
      await expect(invoke({ event: {} }, output)).resolves.toBeUndefined()
      expect(log).toHaveBeenCalledWith("warn", "failed", { stage: "hook", hook })
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret payload")
      log.mockRejectedValueOnce(new Error("logger failed"))
      spy.mockRejectedValueOnce(new Error("secret payload"))
      await expect(invoke({ event: {} }, output)).resolves.toBeUndefined()
      spy.mockResolvedValueOnce(undefined)
      await expect(invoke({ event: {} }, output)).resolves.toBeUndefined()
      expect(spy).toHaveBeenCalledTimes(3)
      expect(output).toEqual({ output: "business result" })
    } finally { await provider.shutdown() }
  })
})

describe("OpenCode 2.6 event stream", () => {
  it.each(["succeeded", "interrupted", "failed"])("handles %s once and releases the subscription", async (terminal) => {
    expect(plugin.server).toBe(OpenCodeOtelPlugin)
    const { provider, exporter } = mockRuntime()
    const shutdown = vi.spyOn(provider, "shutdown")
    const now = Date.now() - 100
    const step = { assistantMessageID: "answer" }
    const tool = { ...step, id: "call" }
    const events = [
      ["inbox.enqueued", { inboxID: "user", item: { type: "user", payload: { text: "PRIVATE_input" } } }],
      ["inbox.delivered", { inboxID: "user" }],
      ["step.started", { ...step, started: now, agent: "build", model: { id: "model", providerID: "local" } }],
      ["step.first-token", step],
      ["tool.input.started", { ...tool, name: "shell" }],
      ["tool.called", { ...tool, input: { command: "PRIVATE_command" } }],
      ["tool.success", { ...tool, content: [{ text: "PRIVATE_result" }], metadata: { title: "PRIVATE_title" } }],
      ["text.ended", { ...step, ordinal: 0, text: "PRIVATE_output" }],
      ["step.streamed", step],
      ["step.ended", { ...step, finish: "stop", tokens: { input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } }],
      ["execution." + terminal, {}],
    ] as const
    const subscribe = vi.fn(async function* ({ signal, types }) {
      for (const [seq, [name, fields]] of events.entries()) {
        const type = "session." + name
        if (!types.includes(type)) continue
        const event = { type, created: now + seq, durable: { seq }, data: { sessionID: "s", ...fields } }
        yield event
        yield event
      }
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))
    })
    vi.stubEnv("OPENCODE_OTEL_CAPTURE_CONTENT", "full")
    try {
      const cleanup = await plugin.setup({ location: { directory: "/tmp" }, options: { captureContent: "none" }, event: { subscribe } })
      expect(subscribe).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(exporter.getFinishedSpans()).toHaveLength(4))
      const spans = exporter.getFinishedSpans()
      expect(spans.map(s => s.name)).toEqual(["tool:shell", "llm", "assistant", "invoke_agent"])
      expect(spans[1]?.attributes["gen_ai.response.time_to_first_chunk"]).toBe(0.003)
      expect(spans[3]?.attributes["gen_ai.usage.input_tokens"]).toBe(5)
      expect(spans[3]?.attributes.final_status).toBe(terminal === "succeeded" ? "completed" : "cancelled")
      expect(JSON.stringify(spans.map(s => [s.attributes, s.status]))).not.toContain("PRIVATE")
      await cleanup!()
      await cleanup!()
      expect(shutdown).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
      await provider.shutdown()
    }
  })
})

it.each(["preview", "full"])("filters native step content before %s clipping and replay", async captureContent => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const directory = mkdtempSync(join(tmpdir(), "native-privacy-"))
  vi.stubEnv("OPENCODE_HOME", directory)
  const { provider, exporter } = mockRuntime()
  const step = { assistantMessageID: "a" }
  const tokens = { input: 7, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
  const now = Date.now()
  const events = [
    ["inbox.enqueued", { inboxID: "u", item: { type: "user", payload: { text: "number 123456789012" } } }],
    ["inbox.delivered", { inboxID: "u" }],
    ["step.started", { ...step, started: now, agent: "build", model: { id: "model", providerID: "local" } }],
    ["text.ended", { ...step, ordinal: 0, text: "answer 123456789012 PRIVATE" + "x".repeat(1500) }],
    ["step.ended", { ...step, finish: "stop", tokens }],
    ["execution.succeeded", {}],
  ] as const
  const subscribe = vi.fn(async function* () {
    for (const [seq, [name, fields]] of events.entries()) {
      yield { type: "session." + name, created: now + seq, durable: { seq }, data: { sessionID: "s", ...fields } }
    }
  })
  try {
    writeFileSync(join(directory, "gtrace.json"), JSON.stringify({
      captureContent, privacy: {
        defaults: { rules: [{ id: "long", category: "assistantOutput", pattern: "PRIVATEx+$", action: "mask" }] },
        agents: { opencode: { rules: [{
          id: "n", category: "userInput", pattern: "\\b[0-9]{12}\\b", action: "replace", replacement: "[BANK_CARD]",
        }] } },
      },
    }))
    const cleanup = await plugin.setup({ location: { directory }, options: { maxAttributeLength: 128 }, event: { subscribe } })
    await vi.waitFor(() => expect(exporter.getFinishedSpans()).toHaveLength(3))
    const attrs = exporter.getFinishedSpans().map(span => span.attributes)
    for (const a of attrs) expect(a.output_preview).toBe("answer 123456789012 [REDACTED]")
    expect(attrs.filter(a => a.input_preview === "number [BANK_CARD]")).toHaveLength(2)
    expect(JSON.stringify(attrs)).not.toMatch(/number 123456789012|PRIVATE/)
    await cleanup!()
  } finally {
    vi.unstubAllEnvs()
    await provider.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
