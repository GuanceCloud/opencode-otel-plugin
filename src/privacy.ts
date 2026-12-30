import { RE2JS } from "re2js"
import { redactText, SECRET_KEY_PATTERN } from "./redaction.js"

const categories = ["userInput", "assistantOutput", "toolArguments", "toolResults", "systemInstructions", "attachments"] as const
export type Category = typeof categories[number]
type Fields = Record<string, unknown>
type Rule = {
  id: string
  category?: Category
  fieldPath?: string
  pattern?: string
  enabled: boolean
  action: "mask" | "replace" | "keep" | "drop"
  replacement?: string
  regex?: RE2JS
  key?: boolean
  configured?: boolean
}
export type Policy = { categories: Fields; rules: Rule[] }

const builtins: Rule[] = [
  { id: "credential-key", key: true, enabled: true, action: "mask" },
  { id: "credential-private-key-block", enabled: true, action: "mask", pattern: String.raw`(?is)-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE[ \t]+KEY-----.*?-----END[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE[ \t]+KEY-----` },
  { id: "credential-private-key-remainder", enabled: true, action: "mask", pattern: String.raw`(?is)-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE[ \t]+KEY-----.*` },
  { id: "credential-header", enabled: true, action: "mask", pattern: String.raw`(?im)\b(authorization|cookie)\s*:\s*[^\r\n]+` },
  { id: "credential-assignment", enabled: true, action: "mask", pattern: String.raw`(?i)\b(password|passwd|secret|token|api[-_ ]?key|access[-_ ]?key)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)` },
  { id: "credential-bearer", enabled: true, action: "mask", pattern: String.raw`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+` },
  { id: "credential-token", enabled: true, action: "mask", pattern: String.raw`(?i)\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,})\b` },
  { id: "phone-number", enabled: false, action: "mask", pattern: String.raw`(?:\+86[ .-]?)?\b1[3-9][0-9]{9}\b|(?:\+?\b1[ .-])?(?:\([2-9][0-9]{2}\)[ .-]?|\b[2-9][0-9]{2}[ .-])[2-9][0-9]{2}[ .-][0-9]{4}\b` },
  { id: "email-address", enabled: false, action: "mask", pattern: String.raw`(?i)\b[A-Z0-9_%+.-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}\b` },
  { id: "ipv4-address", enabled: false, action: "mask", pattern: String.raw`\b(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\b` },
  { id: "credential-jwt", enabled: false, action: "mask", pattern: String.raw`\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}` },
]

export class PolicyError extends Error {}
function invalid(path: string): never {
  throw new PolicyError("PRIVACY_POLICY_INVALID at " + path)
}

function object(value: unknown, path: string, keys?: readonly string[]): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(path)
  if (keys && Object.keys(value).some(k => !keys.includes(k))) invalid(path)
  return value as Fields
}

const label = /^[a-zA-Z0-9_-]{1,64}$/
const ruleKeys = ["id", "enabled", "category", "fieldPath", "pattern", "action", "replacement", "riskType"]
function compile(pattern: string, path: string): RE2JS {
  if (pattern.length > 512) invalid(path)
  try {
    const re = RE2JS.compile(pattern)
    if (re.programSize() > 2048) invalid(path)
    return re
  } catch {
    invalid(path)
  }
}

export function checkCaptureMode(config: Fields) {
  for (const key of ["captureContent", "capture_content"]) {
    const mode = config[key]
    if (mode !== undefined && mode !== "none" && mode !== "preview" && mode !== "full") invalid(key)
  }
}

export function parsePrivacy(raw: unknown, agent: string): Policy {
  const root = object(raw, "privacy", ["defaults", "agents"])
  let remaining = 128
  let instructions = 16384
  function section(raw: unknown, path: string, parent: Policy): Policy {
    const layer = object(raw, path, ["categories", "rules"])
    const switches = object(layer.categories === undefined ? {} : layer.categories, path + ".categories", categories)
    for (const [name, value] of Object.entries(switches)) {
      if (typeof value !== "boolean") invalid(path + ".categories." + name)
    }
    const list = layer.rules === undefined ? [] : layer.rules
    if (!Array.isArray(list) || (remaining -= list.length) < 0) invalid(path + ".rules")
    const seen = new Set<string>()
    const rules = list.map((item, index): Rule => {
      const at = path + ".rules[" + index + "]"
      const patch = object(item, at, ruleKeys)
      for (const [name, value] of Object.entries(patch)) {
        if (typeof value !== (name === "enabled" ? "boolean" : "string")) invalid(at + "." + name)
      }
      const id = patch.id
      if (typeof id !== "string" || !label.test(id) || seen.has(id)) invalid(at + ".id")
      seen.add(id)
      const inherited = parent.rules.find(rule => rule.id === id)
      const rule = { enabled: true, ...inherited, ...patch, configured: true } as Rule
      if (rule.category !== undefined && !categories.includes(rule.category)) invalid(at + ".category")
      if (rule.fieldPath && (rule.fieldPath.length > 256 ||
          rule.fieldPath.split(".").some(key => key !== "*" && !label.test(key)))) invalid(at + ".fieldPath")
      if (patch.riskType && !label.test(String(patch.riskType))) invalid(at + ".riskType")
      if (!["mask", "replace", "drop", "keep"].includes(rule.action)) invalid(at + ".action")
      if ((rule.replacement?.length ?? 0) > 1024) invalid(at + ".replacement")
      if (patch.pattern !== undefined || patch.fieldPath) rule.key = false
      if (!rule.key && !rule.category && !rule.fieldPath && !rule.pattern) invalid(at + ".selectors")
      rule.regex = rule.pattern ? compile(rule.pattern, at + ".pattern") : undefined
      if ((instructions -= rule.regex?.programSize() ?? 0) < 0) invalid(at + ".pattern")
      return rule
    })
    return {
      categories: { ...parent.categories, ...switches },
      rules: rules.concat(parent.rules.filter(rule => !seen.has(rule.id))),
    }
  }
  const defaults = section(root.defaults === undefined ? {} : root.defaults, "privacy.defaults",
    { categories: {}, rules: builtins })
  const agents = object(root.agents === undefined ? {} : root.agents, "privacy.agents")
  if (Object.keys(agents).length > 64) invalid("privacy.agents")
  let result = defaults
  for (const [index, key] of Object.keys(agents).sort().entries()) {
    const policy = section(agents[key], "privacy.agents[" + index + "]", defaults)
    if (key === agent) result = policy
  }
  return { ...result, rules: result.rules.filter(rule => rule.enabled).map(rule =>
    rule.pattern && !rule.regex ? { ...rule, regex: compile(rule.pattern, "privacy") } : rule) }
}

function replacement(rule: Rule) {
  return rule.action === "mask" ? "[REDACTED]" : rule.replacement ?? ""
}

// Reserve original offsets in priority order. Never run subsequent patterns on a replacement.
function edit(text: string, rules: Rule[]): string | undefined {
  const edits: { start: number; end: number; value: string }[] = []
  let size = text.length
  let remaining = 2048
  for (const rule of rules) {
    if (!rule.regex) continue
    const matcher = rule.regex.matcher(text)
    let cursor = 0, previousEnd = -1
    while (matcher.find()) {
      if (--remaining < 0 || rule.action === "drop") return undefined
      const start = matcher.start(), end = matcher.end()
      if (start === end && start === previousEnd) continue
      previousEnd = end
      while (cursor < edits.length && edits[cursor]!.end <= start && edits[cursor]!.start < start) cursor++
      const next = edits[cursor]
      if (next && (next.start < end || next.start === start)) continue
      const value = rule.action === "keep" ? text.slice(start, end) : replacement(rule)
      if ((size += value.length - (end - start)) > 262144) return undefined
      edits.splice(cursor++, 0, { start, end, value })
    }
  }
  let out = "", offset = 0
  for (const { start, end, value } of edits) {
    out += text.slice(offset, start) + value
    offset = end
  }
  return out + text.slice(offset)
}

export function filter(policy: Policy, category: Category, field: string, input: unknown, derived = false): unknown {
  if (policy.categories[category] === false) return undefined
  let nodes = 1024, chars = 262144, work = 32_000_000
  const seen = new WeakSet<object>()
  function walk(value: unknown, path: string[], source: Category, depth: number, kept = false): unknown {
    if (depth > 8 || --nodes < 0 || value === undefined) return undefined
    const key = path.at(-1)!
    if (value && typeof value === "object" && (source === "toolResults" || source === "toolArguments") &&
        ["image", "image_url", "input_image", "file", "attachment", "audio"].includes((value as Fields).type as string)) {
      if (policy.categories.attachments === false) return undefined
      source = "attachments"
    }
    const secret = SECRET_KEY_PATTERN.test(key)
    const rules = policy.rules.filter(rule => {
      if (kept && !rule.configured) return false
      if (rule.category && rule.category !== source) return false
      if (rule.key && !secret) return false
      if (!rule.fieldPath) return !derived
      const parts = rule.fieldPath.split(".")
      return parts.length === path.length && parts.every((part, i) => part === "*" || part === path[i])
    })
    const whole = rules.find(rule => !rule.regex)
    if (whole?.action === "drop") return undefined
    if (secret) return "[REDACTED]"
    if (whole && whole.action !== "keep") return redactText(replacement(whole))
    if (value && typeof value === "object") {
      if (seen.has(value)) return "[Circular]"
      seen.add(value)
      const result: Fields = Object.create(null)
      let count = 0
      for (const name in value) {
        if (!Object.hasOwn(value, name)) continue
        if (++count > 100 || nodes <= 0) break
        if (name.length > 256 || (chars -= name.length) < 0) continue
        const child = walk((value as Fields)[name], [...path, name], source, depth + 1, kept || whole?.action === "keep")
        if (child !== undefined) result[name] = child
      }
      seen.delete(value)
      return Array.isArray(value) ? Object.values(result) : result
    }
    if (value === null) return null
    if (!["number", "string", "boolean"].includes(typeof value)) return undefined
    const raw = String(value)
    if ((chars -= raw.length) < 0) return undefined
    for (const rule of rules) {
      if ((work -= (raw.length + 1) * (rule.regex?.programSize() ?? 0)) < 0) return undefined
    }
    // Fixed protection is mandatory even under keep and partial pattern overrides.
    const safe = redactText(raw)
    const result = whole ? safe : edit(safe, rules)
    if (result === undefined) return undefined
    return result === raw ? value : redactText(result)
  }
  try {
    if (!derived && category === "toolArguments" && typeof input === "string" && input.length <= chars && /^\s*[[{]/.test(input)) {
      try { input = JSON.parse(input) } catch { /* A plain command may start with a bracket. */ }
    }
    return walk(input, field.split("."), category, 0)
  } catch {
    return undefined
  }
}
