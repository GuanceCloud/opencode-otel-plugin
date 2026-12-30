import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import plugin from "../src/index.js"
import mimo from "../src/mimo.js"

const number = "number 123456789012"
const rule = { id: "number", action: "replace", replacement: "[BANK_CARD]", category: "userInput", pattern: "\\b[0-9]{12}\\b" }

it.each([
  ["opencode", "preview"], ["mimo", "full"], ["opencode", "none"],
  ["mimo", "invalid"], ["opencode", "changed"], ["mimo", "disabled"],
])("checks %s server wire data, history and retries in %s mode", async (variant, mode) => {
  const root = mkdtempSync(join(tmpdir(), "privacy-wire-"))
  const dir = join(root, variant!)
  mkdirSync(dir)
  const file = join(dir, "gtrace.json")
  const traces: Buffer[] = [], metrics: Buffer[] = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    if (request.url?.endsWith("traces")) {
      traces.push(Buffer.concat(chunks))
      if (traces.length === 1) {
        if (mode === "changed") writeFileSync(file, '{"captureContent":"none"}')
        response.writeHead(503, { "Retry-After": new Date(0).toUTCString() })
      }
    } else metrics.push(Buffer.concat(chunks))
    response.end()
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw Error()
  const disabled = ["none", "invalid", "disabled"].includes(mode!)
  const section = {
    categories: mode === "disabled" ? {
      userInput: false, assistantOutput: false, toolArguments: false, toolResults: false,
    } : {},
    rules: [
      rule,
      { id: "cmd", fieldPath: "gen_ai.tool.call.arguments.command", action: "mask" },
      { id: "result", category: "toolResults", pattern: "PRIVATE", action: "replace", replacement: "safe" },
      { id: "preview", category: "toolResults", fieldPath: "input_preview", pattern: "safe", action: "replace", replacement: "history" },
      { id: "error", fieldPath: "error.message", action: "drop" },
    ],
  }
  writeFileSync(file, JSON.stringify({
    endpoint: "http://127.0.0.1:" + address.port,
    captureContent: mode === "none" || mode === "full" ? mode : "preview",
    privacy: { agents: { [variant!]: section, other: mode === "invalid" ?
      { rules: [{ ...rule, category: "PRIVATE" }] } : {} } },
  }))
  vi.stubEnv("OPENCODE_HOME", join(root, "opencode"))
  vi.stubEnv("MIMOCODE_CONFIG_DIR", join(root, "mimo"))
  vi.stubEnv("MIMOCODE_HOME", join(root, "unused"))
  const host = variant === "mimo" ? mimo : plugin.server!
  try {
    const hooks = await host({ directory: root } as Parameters<typeof host>[0], {
      captureContent: "preview", batchDelayMs: 60000, hookLogFile: join(root, "events.log"),
    })
    const sessionID = "s", agent = "build", model = { id: "model", modelID: "model", providerID: "fixture" }
    const info = { sessionID, agent, model, role: "user", id: "u", time: { created: Date.now() } }
    const parts = [{ id: "p", type: "text", text: number + " 1234567890123456", sessionID, messageID: "u" }]
    await hooks["chat.message"]!({ sessionID }, { message: info, parts } as never)
    await hooks["experimental.chat.messages.transform"]!({}, { messages: [{ info, parts }] } as never)
    await hooks["chat.params"]!({ sessionID, agent, model } as never, {} as never)
    const tool = { sessionID, tool: "shell", callID: "c", args: { command: "PRIVATE", other: "args 123456789012" } }
    await hooks["tool.execute.before"]!(tool, { args: tool.args })
    const output = "PRIVATE result 123456789012"
    await hooks["tool.execute.after"]!(tool, { title: "PRIVATE", output, metadata: { data: "PRIVATE" } })
    const part = { ...tool, id: "t", messageID: "a", type: "tool", state: { input: tool.args, output, status: "completed" } }
    await hooks["experimental.chat.messages.transform"]!({}, { messages: [
      { info, parts }, { info: { sessionID, role: "assistant" }, parts: [part] },
    ] } as never)
    await hooks["chat.params"]!({ sessionID, agent, model } as never, {} as never)
    const event = (type: string, properties: unknown) => hooks.event!({ event: { type, properties } } as never)
    await event("message.part.updated", { part })
    await event("message.part.updated", { part: { id: "a1", sessionID, messageID: "a", type: "text", text: "answer 123456789012" } })
    await event("message.updated", { info: { sessionID, ...model, id: "a", role: "assistant",
      time: { completed: Date.now() }, tokens: { input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } } })
    await event("session.error", { sessionID, error: { name: "FixtureError", message: "PRIVATE" } })
    await hooks.dispose!()
    expect(traces.length).toBe(mode === "changed" ? 1 : 2)
    if (traces.length === 2) expect(traces[1]!.equals(traces[0]!)).toBe(true)
    const body = traces[0]!.toString()
    expect(body).toContain("invoke_agent")
    expect(body).not.toContain("PRIVATE")
    expect(body).not.toContain(number)
    if (disabled) {
      expect(body).not.toContain("123456789012")
      expect(body).not.toContain("BANK_CARD")
    } else {
      for (const expected of ["number [BANK_CARD]", "1234567890123456", "args 123456789012",
        "safe result 123456789012", "answer 123456789012"]) expect(body).toContain(expected)
      expect(body).toContain("history result 123456789012")
      expect(body.split("safe result").length).toBeGreaterThan(2)
    }
    expect(Buffer.concat(metrics).toString()).toContain("gen_ai.agent.operation.count")
    expect(Buffer.concat(metrics).toString()).not.toMatch(/PRIVATE|123456789012/)
    expect(readFileSync(join(root, "events.log"), "utf8")).not.toMatch(/PRIVATE|123456789012/)
  } finally {
    vi.unstubAllEnvs()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
