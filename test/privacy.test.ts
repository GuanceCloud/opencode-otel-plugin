import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { filter, parsePrivacy } from "../src/privacy.js"
import { resolveConfig } from "../src/config.js"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const guide = readFileSync("docs/telemetry-privacy.md", "utf8")
const example = JSON.parse(guide.split("```json")[1]!.split("```")[0]!)
const input = "gen_ai.input.messages.0.parts.0.content"
const args = "gen_ai.tool.call.arguments"
const number = "number 123456789012"

it("uses the guide verbatim, only for the exact agent and category", () => {
  const p = parsePrivacy(example.privacy, "opencode")
  expect(filter(p, "userInput", input, "🤖 " + number + " 1234567890123456")).toBe("🤖 number [BANK_CARD] 1234567890123456")
  for (const category of ["assistantOutput", "toolArguments", "toolResults", "systemInstructions", "attachments"] as const) {
    expect(filter(p, category, args, number)).toBe(number)
  }
  expect(filter(parsePrivacy(example.privacy, "mimo"), "userInput", input, number)).toBe(number)
})

it("inherits switches, enabled state and selectors, and keeps legacy rules", () => {
  const raw = {
    defaults: { categories: { toolResults: false, assistantOutput: false }, rules: [
      { id: "n", category: "toolArguments", pattern: "[0-9]+", action: "mask" },
      { id: "off", enabled: false, category: "userInput", action: "drop" },
      { id: "old", pattern: "foo", action: "mask" },
    ] },
    agents: { mimo: { categories: { assistantOutput: true }, rules: [
      { id: "n", fieldPath: args + ".items.*.id", action: "replace", replacement: "$1" },
      { id: "off", action: "mask" },
    ] } },
  }
  const p = parsePrivacy(raw, "mimo")
  const value = { items: [{ id: "a123", other: "123" }] }
  expect(filter(p, "toolArguments", args, JSON.stringify(value))).toEqual({ items: [{ id: "a$1", other: "123" }] })
  expect(filter(p, "userInput", args, value)).toEqual(value)
  expect(filter(p, "assistantOutput", input, "foo")).toBe("[REDACTED]")
  expect(filter(p, "toolResults", args, "foo")).toBeUndefined()
})

it("honors whole rules, explicit children, overlap priority, drop and mandatory credentials", () => {
  const p = parsePrivacy({ defaults: { rules: [
    { id: "root", fieldPath: args, action: "keep" },
    { id: "keep", pattern: "abc", action: "keep" },
    { id: "next", pattern: "bcd|foo", action: "mask" },
    { id: "drop", pattern: "abcde", action: "drop" },
    { id: "mask", category: "userInput", action: "mask" },
    { id: "credential-key", enabled: false },
    { id: "email-address", enabled: true },
  ] } }, "mimo")
  expect(filter(p, "toolArguments", args, {
    password: "private", msg: "abcd foo", remove: "xabcde", email: "a@example.org",
  })).toEqual({ password: "[REDACTED]", msg: "abcd [REDACTED]", email: "[REDACTED]" })
  expect(filter(p, "userInput", input, "abcde")).toBe("[REDACTED]")
  expect(filter(p, "toolArguments", args, "Bearer secretvalue")).not.toContain("secretvalue")
})

it("limits recursion, scalar size, typed attachments and edit amplification", () => {
  const p = parsePrivacy({ defaults: { categories: { attachments: false }, rules: [
    { id: "many", pattern: "A", action: "replace", replacement: "AA" },
  ] } }, "opencode")
  let deep: unknown = "PRIVATE"
  for (let i = 0; i < 100; i++) deep = { deep }
  const circular: Record<string, unknown> = { deep, image: { type: "image", data: "PRIVATE" } }
  circular.self = circular
  expect(JSON.stringify(filter(p, "toolResults", args, circular))).not.toContain("PRIVATE")
  expect(filter(p, "userInput", input, "A".repeat(3000))).toBeUndefined()
  expect(filter(p, "userInput", input, "x".repeat(300000))).toBeUndefined()
})

it.each([
  { category: "UserInput" }, { category: null }, { pattern: "(?=PRIVATE)" },
  { pattern: "(PRIVATE" }, { fieldPath: "PRIVATE..x" }, { enabled: 1 }, { PRIVATE: "PRIVATE" },
  { pattern: "a".repeat(513) }, { action: "PRIVATE" },
])("rejects invalid overrides with only trusted locations", patch => {
  const check = () => parsePrivacy({ agents: { PRIVATE: { rules: [
    { id: "PRIVATE", category: "userInput", action: "mask", ...patch },
  ] } } }, "mimo")
  expect(check).toThrow(/^PRIVACY_POLICY_INVALID at privacy\.agents\[0\]\.rules\[0\](?:\.[a-zA-Z]+)?$/)
})

it.each(["mimo", "opencode"])("reads %s independently and fails closed even on an unrelated override", variant => {
  const home = mkdtempSync(join(tmpdir(), "privacy-"))
  roots.push(home)
  const dir = join(home, variant === "mimo" ? ".config/mimocode" : ".config/opencode")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "gtrace.json")
  const read = () => resolveConfig({ variant, captureContent: "preview" }, {}, { home, cwd: home })
  writeFileSync(file, JSON.stringify({ captureContent: "none" }))
  expect(read().captureContent).toBe("none")
  writeFileSync(file, JSON.stringify({ captureContent: "full", privacy: { agents: { [variant]: {
    categories: { toolArguments: false },
  } } } }))
  const config = read()
  expect(config.captureContent).toBe("full")
  expect(config.privacy.categories.toolArguments).toBe(false)
  writeFileSync(file, '{"privacy":{"agents":{"PRIVATE":{"categories":{"PRIVATE":false}}}}}')
  expect(config.privacyCurrent()).toBe(false)
  expect(read().captureContent).toBe("none")
  expect(read().configSourceWarnings.join()).not.toContain("PRIVATE")
  writeFileSync(file, "{")
  expect(read().captureContent).toBe("none")
})

it("keeps bounded RE2 matching and protects credentials even on whole-field keep", () => {
  const p = parsePrivacy({ defaults: { rules: [
    { id: "repeated", category: "userInput", pattern: "(a+)+$", action: "mask" },
    { id: "keep", category: "toolArguments", action: "keep" },
  ] } }, "opencode")
  const long = "a".repeat(12000) + "!"
  expect(filter(p, "userInput", input, long)).toBe(long)
  const value = { authorization: "PRIVATE", note: "Bearer PRIVATE", child: { apiKey: "PRIVATE" } }
  expect(JSON.stringify(filter(p, "toolArguments", args, value))).not.toContain("PRIVATE")
})
