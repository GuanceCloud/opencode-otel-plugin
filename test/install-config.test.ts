import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { it, expect } from "vitest"

it("preserves options, consolidates v1 and v2 entries and honors explicit capture choices", () => {
  const root = mkdtempSync(join(tmpdir(), "config-"))
  const file = join(root, "opencode.json")
  const url = pathToFileURL(join(root, "opencode-otel-plugin")).href
  const install = (mode = "") => {
    execFileSync(process.execPath, ["scripts/install-config.mjs", "write-opencode-config"], {
      env: {
        HOME: root, OPENCODE_CONFIG_FILE_RUNTIME: file, OPENCODE_PLUGIN_URL_RUNTIME: url,
        OPENCODE_PLUGIN_NAME_RUNTIME: "opencode-otel-plugin", OPENCODE_CAPTURE_CONTENT_RUNTIME: mode,
      },
    })
    return JSON.parse(readFileSync(file, "utf8"))
  }
  try {
    expect(install().plugin).toEqual([[url, { captureContent: "preview" }]])
    expect(install("none").plugin).toEqual([[url, { captureContent: "none" }]])
    expect(install().plugin).toEqual([[url, { captureContent: "none" }]])
    writeFileSync(file, JSON.stringify({
      plugin: ["other-opencode-otel-plugin", [url, { debug: true, captureContent: "preview" }]],
      plugins: ["other", { package: url, options: { captureContent: "full" } }],
    }))
    expect(install()).toMatchObject({
      plugin: ["other-opencode-otel-plugin", [url, { debug: true, captureContent: "full" }]],
      plugins: ["other"],
    })
    expect(install("none").plugin[1][1]).toEqual({ debug: true, captureContent: "none" })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
