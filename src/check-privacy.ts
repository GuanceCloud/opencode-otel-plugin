import { readFileSync } from "node:fs"
import { checkCaptureMode, parsePrivacy, PolicyError } from "./privacy.js"

try {
  if (process.argv.length !== 3) throw new PolicyError("Usage: node dist/check-privacy.js FILE")
  const config = JSON.parse(readFileSync(process.argv[2]!, "utf8").replace(/^\uFEFF/, ""))
  parsePrivacy(config?.privacy, "opencode")
  checkCaptureMode(config)
  console.log("Privacy policy valid")
} catch (error) {
  console.error(error instanceof PolicyError ? error.message : "Cannot read a valid JSON config")
  process.exitCode = 1
}
