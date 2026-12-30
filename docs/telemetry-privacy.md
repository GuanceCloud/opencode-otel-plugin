# Telemetry privacy

These rules and the offline checker require a build after v0.1.7. They
apply to this plugin only. Configure host transcripts and other exporters
separately. Restart the host after edits.

Merge the example into one native `gtrace.json`, keeping other settings.
Use `opencode` in `~/.config/opencode/gtrace.json` (or `$OPENCODE_HOME`)
and `mimo` in `$MIMOCODE_HOME/config/gtrace.json` (otherwise
`$XDG_CONFIG_HOME/mimocode/gtrace.json`, normally under `~/.config`).
MiMo's installed config directory takes precedence. Project files
`.opencode/gtrace.json` and `.mimocode/gtrace.json` can also supply the policy.
Defining privacy at both levels disables content.

## Replace 12 digits in prompts

Save as `privacy-test.json`. For MiMo change the key to `mimo`.

```json
{
  "privacy": {
    "agents": {
      "opencode": {
        "rules": [{
          "id": "test-number",
          "category": "userInput",
          "pattern": "\\b[0-9]{12}\\b",
          "action": "replace",
          "replacement": "[BANK_CARD]"
        }]
      }
    }
  }
}
```

From the installed plugin directory, check this file or the active file
offline with Node.js 20+. The command checks every override without starting
the host, contacting the exporter or writing files.

```sh
node dist/check-privacy.js privacy-test.json
node dist/check-privacy.js ../../gtrace.json
```

Try a synthetic prompt. `number 123456789012` becomes `number [BANK_CARD]`.
Replies, tool arguments, results and 16-digit numbers stay unchanged.

## Capture and paths

Both `captureContent` modes `preview` (default) and `full` filter before
clipping. Set `"captureContent": "none"` or install with
`--capture-content none` to omit bodies. A saved opt-out wins over
registration defaults. IDs, counts, lengths, status and metrics can remain.
To omit a category, put `"categories": {"userInput": false}` next to
`rules`. All categories default to enabled and names are case-sensitive.

| Category | Source paths and limits |
| --- | --- |
| `userInput` | `gen_ai.input.messages.0.parts.*.content` including prompts copied into LLM input. Session titles use part 0. |
| `assistantOutput` | `gen_ai.output.messages.0.parts.*.content` including legacy reasoning, and `error.message` including span status. |
| `toolArguments` | `gen_ai.tool.call.arguments` including command previews and copies in model output. Append `.command` for structured commands. |
| `toolResults` | `gen_ai.tool.call.result`, its `.error`, `gen_ai.tool.result.title` and `gen_ai.tool.result.metadata`. Legacy history uses the same result paths. |
| `attachments` | Typed image, file, attachment and audio blocks inside structured tool data also require the parent category. Standalone files are not read for capture. |
| `systemInstructions` | Accepted for shared policies. No separate system instruction field is collected. |

Use source paths to cover all copies. Rules for `input_preview`,
`output_preview`, `session.title` and `tool_command` only affect those copies.
OpenCode 2.6.7 supplies delivered
prompts and step events without full model history. Flattened text has no
child paths. Skill discovery uses filtered arguments and requires tool results.
The plugin does not emit risk findings. It validates `riskType` for compatibility.

## Rules

Set shared rules in `privacy.defaults`. Each `privacy.agents.<key>` overrides
switches and rules by ID, inheriting omitted fields including `enabled`.
Agent rules run first, then defaults and remaining built-ins, in array order.
New rules default to enabled and need a unique `id`, an action and at least
one selector. IDs and nonempty risk types use 1–64 ASCII letters, digits,
underscores or hyphens.

- All supplied selectors must match. Omit `category` for any source.
  A `fieldPath` has up to 256 characters. Separate ID-like keys, zero-based
  indexes or single-segment `*` wildcards with dots. A `pattern` uses RE2JS
  syntax without backreferences or lookaround.
- `mask` writes `[REDACTED]`, `replace` writes literal `replacement`,
  `drop` removes the entire value and `keep` retains it. The first whole-value
  rule wins. Explicit child rules still apply under a kept container.
  Patterns match original positions. Earlier matches win overlaps, except
  that any matching pattern with `drop` removes the value.
- Fixed credential protection always applies. Optional masks include
  `email-address`, `phone-number`, `ipv4-address` and `credential-jwt`.
  Enable one with `{"id":"email-address","enabled":true}`.
- Limits include 64 agent overrides, 128 rules total, 512 pattern and
  1,024 replacement characters. Oversized regex programs are rejected.
  Traversal stops beyond depth 8, 100 entries per container or 1,024 nodes.
  Excessively large or expensive values can be omitted.

Missing privacy uses built-ins at runtime and fails the explicit check.
Malformed files or invalid overrides disable content. Look for
`PRIVACY_POLICY_INVALID` in the hook log. Rule indexes start at zero and
agent indexes use sorted keys. Changed file policies stop pending trace
batches and retries until restart. Already sent data cannot be recalled.
