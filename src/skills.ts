import { readFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, resolve } from "node:path"

export interface SkillInfo {
  name: string
  path: string
  sourceType: "system" | "user" | "workspace"
  description?: string
  version?: string
}

const SKILL_PATH_PATTERN = /(?:^|[\s"'=`])((?:\/|\.{1,2}\/)[^\s"'`]*?SKILL\.md)(?=$|[\s"'`;,)])/g

function normalizeCandidate(candidate: string, directory: string): string {
  const cleaned = candidate.replace(/[),;]+$/, "")
  return isAbsolute(cleaned) ? cleaned : resolve(directory, cleaned)
}

function sourceType(path: string, directory: string): SkillInfo["sourceType"] {
  if (path.includes("/skills/.system/") || path.includes("/.system/skills/")) return "system"
  if (path.startsWith(`${resolve(directory)}/`)) return "workspace"
  return "user"
}

function parseFrontmatter(content: string): { name?: string; description?: string; version?: string } {
  if (!content.startsWith("---")) return {}
  const end = content.indexOf("\n---", 3)
  if (end === -1) return {}
  const result: Record<string, string> = {}
  for (const line of content.slice(3, end).split("\n")) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.+?)\s*$/)
    if (!match) continue
    const key = match[1]
    const raw = match[2]
    if (!key || !raw) continue
    result[key] = raw.replace(/^["']|["']$/g, "")
  }
  return {
    name: result.name,
    description: result.description,
    version: result.version,
  }
}

function findSkillPaths(value: unknown, directory: string): Set<string> {
  const result = new Set<string>()
  let nodes = 1024, chars = 262144
  function visit(item: unknown, depth: number) {
    if (depth > 8 || --nodes < 0 || chars < 0 || result.size >= 32) return
    if (typeof item === "string") {
      if ((chars -= item.length) < 0) return
      for (const match of item.matchAll(SKILL_PATH_PATTERN)) {
        if (match[1]) result.add(normalizeCandidate(match[1], directory))
        if (result.size >= 32) break
      }
    } else if (item && typeof item === "object") {
      for (const key in item) {
        if (nodes <= 0 || chars < 0 || result.size >= 32) break
        if (Object.hasOwn(item, key)) visit((item as Record<string, unknown>)[key], depth + 1)
      }
    }
  }
  visit(value, 0)
  return result
}

export async function detectSkills(args: unknown, directory: string, original: unknown = args): Promise<SkillInfo[]> {
  const skills: SkillInfo[] = []
  const paths = findSkillPaths(args, directory)
  if (!paths.size) return skills
  const source = findSkillPaths(original, directory)
  for (const path of paths) {
    if (!source.has(path)) continue
    let frontmatter: ReturnType<typeof parseFrontmatter> = {}
    try {
      frontmatter = parseFrontmatter(await readFile(path, "utf8"))
    } catch {
      continue
    }
    skills.push({
      name: frontmatter.name || basename(dirname(path)),
      path,
      sourceType: sourceType(path, directory),
      description: frontmatter.description,
      version: frontmatter.version,
    })
  }
  return skills
}
