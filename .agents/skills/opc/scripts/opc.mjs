#!/usr/bin/env node
/**
 * Universal OpenCode orchestrator runner.
 *
 * Drives one or many OpenCode worker sessions over HTTP (`opencode api`):
 *  - single:      one worker session (single agent, single model)
 *  - swarm-one:   N parallel sessions on the same model
 *  - swarm-multi: one parallel session per selected model
 *
 * Access is explicit:
 *  - read-only (default): edit/write denied, for audits/reviews/reports
 *  - write: edit allowed inside the repo, for implementation tasks
 *
 * Default model when none is named: the user's most-used model from
 * `opencode stats --all --models --cost`. Explicit loose/exact model names,
 * "auto", and "cheap" (live price tier from SKILL.md) are also supported.
 *
 * The script never commits, pushes, edits the tracker, or writes report files.
 * It only creates/prompts sessions and prints collected final reports to stdout.
 */

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const execFileAsync = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024
const FINDINGS_REL = "docs/audit/findings"
const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SKILL_PATH = path.join(SKILL_DIR, "SKILL.md")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const HELP = `
Usage: node .agents/skills/opc/scripts/opc.mjs [options]

Execution modes (agent counts are dynamic):
  --mode single            One worker session (default): single agent/model.
  --mode swarm-one         N parallel sessions on the same model (--count, default 3).
  --mode swarm-multi       One parallel session per selected model. Pass any number
                           of --model specs, or --count N to auto-select N distinct
                           models (default model set without --count: cheap price tier).

Model selection:
  --model <spec>           Repeatable; no fixed cap. Model ref: loose name ("muse ember"),
                           exact "providerID/modelID[#variant]", "auto" (default:
                           most-used from \`opencode stats --all --models --cost\`),
                           or "cheap" (Price Contract cheapest). Multiple specs
                           are only valid with --mode swarm-multi.
  --count <N>              swarm-one: sessions on the one model (default 3).
                           swarm-multi (without --model): auto-select N distinct
                           budget-eligible models (1 agent each). Explicit --model
                           lists need no --count.
  --allow-over-budget      Opt in to models above the Price Contract ceilings.
                           Off by default: all auto/cheap/swarm selections and
                           explicit models must fit the budget unless this is set.
  --list-models            Print most-used stats pick and cheap candidates; exit.

Prompt selection (exactly one):
  --prompt <text>          Inline raw prompt.
  --prompt-file <path>     Raw prompt file (base prompt; run context is appended).
  --template <path>        Template file (e.g. prompts/work.md or prompts/audit.md),
                           combined with --task or --task-file.

Task (for --template; optional to append to raw prompts):
  --task <text>            Task/brief text.
  --task-file <path>       Task/brief file.

Session options:
  --access <kind>          "read-only" (default; edit denied) or "write"
                           (edit allowed inside repo).
  --session <ses_...>      Resume/reprompt an existing session instead of creating one.
  --agent <name>           Agent for new sessions (default: "build").
  --title <text>           Base session title (default: derived).
  --timeout-minutes <N>    Wait timeout per session (default: 120; 0 = forever).
  --repo <path>            Repository root (default: git root of cwd).
  --scope <kind>           Append scoped git info to the prompt: auto,
                           uncommitted, commits, or none (default: none).
  --commit-limit <N>       Max non-CI commits in commit scope (default: 10).
  --dry-run                Resolve models/prompt and print plan; create nothing.
  --print-prompt           With --dry-run, also print the full prompt.
  -h, --help               Show this help.

Prompt placeholders: {{worker_index}}, {{worker_count}}, {{model}}, {{label}}.
Exit codes: 0 = all sessions succeeded, or partial swarm success (failed
workers are reported while successful reports still print); 1 = no session
produced a report; 2 = no report and one or more sessions timed out while still
running server-side.
`

function parseArgs(argv) {
  const opts = {
    mode: "single",
    models: [],
    count: null,
    allowOverBudget: false,
    listModels: false,
    prompt: null,
    promptFile: null,
    template: null,
    task: null,
    taskFile: null,
    access: "read-only",
    session: null,
    agent: "build",
    title: null,
    timeoutMinutes: 120,
    repo: null,
    scope: "none",
    commitLimit: 10,
    dryRun: false,
    printPrompt: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "-h" || arg === "--help") opts.help = true
    else if (arg === "--mode") opts.mode = argv[++i]
    else if (arg === "--model") opts.models.push(argv[++i])
    else if (arg === "--count") {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value < 1) throw new Error("--count must be a positive integer")
      opts.count = value
    } else if (arg === "--allow-over-budget") opts.allowOverBudget = true
    else if (arg === "--list-models") opts.listModels = true
    else if (arg === "--prompt") opts.prompt = argv[++i]
    else if (arg === "--prompt-file") opts.promptFile = argv[++i]
    else if (arg === "--template") opts.template = argv[++i]
    else if (arg === "--task") opts.task = argv[++i]
    else if (arg === "--task-file") opts.taskFile = argv[++i]
    else if (arg === "--access") opts.access = argv[++i]
    else if (arg === "--session") opts.session = argv[++i]
    else if (arg === "--agent") opts.agent = argv[++i]
    else if (arg === "--title") opts.title = argv[++i]
    else if (arg === "--timeout-minutes") {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value < 0) throw new Error("--timeout-minutes must be a non-negative integer")
      opts.timeoutMinutes = value
    } else if (arg === "--repo") opts.repo = argv[++i]
    else if (arg === "--scope") opts.scope = argv[++i]
    else if (arg === "--commit-limit") {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value < 1) throw new Error("--commit-limit must be a positive integer")
      opts.commitLimit = value
    } else if (arg === "--dry-run") opts.dryRun = true
    else if (arg === "--print-prompt") opts.printPrompt = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  if (!opts.help && !opts.listModels) {
    if (!["single", "swarm-one", "swarm-multi"].includes(opts.mode)) {
      throw new Error(`--mode must be single, swarm-one, or swarm-multi (got "${opts.mode}")`)
    }
    if (!["read-only", "write"].includes(opts.access)) {
      throw new Error(`--access must be read-only or write (got "${opts.access}")`)
    }
    if (!["auto", "uncommitted", "commits", "none"].includes(opts.scope)) {
      throw new Error(`--scope must be auto, uncommitted, commits, or none (got "${opts.scope}")`)
    }
    const promptSources = [opts.prompt, opts.promptFile, opts.template].filter((v) => v !== null).length
    if (promptSources !== 1) throw new Error("Pass exactly one of --prompt, --prompt-file, or --template")
    if ((opts.task !== null || opts.taskFile !== null) && opts.task !== null && opts.taskFile !== null) {
      throw new Error("Pass at most one of --task or --task-file")
    }
    if (opts.template && opts.task === null && opts.taskFile === null) {
      throw new Error("--template requires --task or --task-file")
    }
    if (opts.session && opts.mode !== "single") throw new Error("--session only works with --mode single")
    if (opts.count !== null && opts.mode === "single") {
      throw new Error("--count only works with --mode swarm-one or --mode swarm-multi")
    }
    if (opts.session && opts.models.length > 0) {
      // Model flags are ignored for resumed sessions; do not silently accept wrong intent.
      process.stderr.write(`[warn] --session ignores --model flags; using the session's existing model\n`)
    }
  }
  return opts
}

async function run(cmd, args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { cwd, maxBuffer: MAX_BUFFER })
    return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }
  } catch (error) {
    const errorOutput = [error.stderr, error.stdout].filter(Boolean).join("\n").trim()
    throw new Error(errorOutput || error.message || `Command failed: ${cmd} ${args.join(" ")}`)
  }
}

async function git(cwd, args) {
  const { stdout } = await run("git", args, cwd)
  return stdout.trim()
}

async function api(repo, method, apiPath, body) {
  const args = ["api", method.toLowerCase(), apiPath]
  if (body !== undefined) args.push("--data", JSON.stringify(body))
  const { stdout, stderr } = await run("opencode", args, repo)
  if (!stdout.trim()) return { raw: stdout, stderr, json: null }
  try {
    return { raw: stdout, stderr, json: JSON.parse(stdout) }
  } catch {
    return { raw: stdout, stderr, json: null }
  }
}

async function getRepoRoot(cwd) {
  try {
    return await git(cwd, ["rev-parse", "--show-toplevel"])
  } catch {
    throw new Error(`Not inside a git repository: ${cwd}`)
  }
}

function localDate() {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

function formatUSD(value) {
  return `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 4 })}`
}

function baseTierCost(model) {
  const tiers = Array.isArray(model.cost) ? model.cost : []
  const valid = tiers.filter((tier) => tier && typeof tier.input === "number" && typeof tier.output === "number")
  if (valid.length === 0) return null
  const base =
    valid.find((tier) => !tier.tier) ??
    [...valid].sort((a, b) => a.input - b.input || a.output - b.output)[0]
  return {
    input: base.input,
    output: base.output,
    cacheRead: typeof base.cache?.read === "number" ? base.cache.read : 0,
  }
}

async function loadPriceContract() {
  if (!existsSync(SKILL_PATH)) throw new Error(`Skill file not found: ${SKILL_PATH}`)
  const markdown = await readFile(SKILL_PATH, "utf8")
  const section = markdown.split(/^## Price Contract\s*$/m)[1]
  if (!section) throw new Error(`Price Contract section missing in ${SKILL_PATH}`)
  const match = section.match(/```json\s*\n([\s\S]*?)```/)
  if (!match) throw new Error(`Price Contract JSON block missing in ${SKILL_PATH}`)
  let contract
  try {
    contract = JSON.parse(match[1])
  } catch (error) {
    throw new Error(`Price Contract JSON is invalid in ${SKILL_PATH}: ${error.message}`)
  }
  for (const key of [
    "providerID",
    "type",
    "maxInputPerMillionTokensUSD",
    "maxOutputPerMillionTokensUSD",
    "maxCacheReadPerMillionTokensUSD",
    "maxModels",
  ]) {
    if (contract[key] === undefined) throw new Error(`Price Contract missing "${key}" in ${SKILL_PATH}`)
  }
  if (!Number.isInteger(contract.maxModels) || contract.maxModels < 1) {
    throw new Error(`Price Contract "maxModels" must be a positive integer in ${SKILL_PATH}`)
  }
  return contract
}

async function fetchCatalog(repo) {
  const locationQuery = encodeURIComponent(repo)
  const response = await api(repo, "get", `/api/model?location%5Bdirectory%5D=${locationQuery}`)
  const catalog = Array.isArray(response.json?.data) ? response.json.data : null
  if (!catalog) throw new Error(`GET /api/model returned no model catalog: ${response.raw.slice(0, 500)}`)
  return catalog
}

function catalogEntry(model) {
  return {
    raw: `${model.providerID}/${model.id}`,
    providerID: model.providerID,
    id: model.id,
    name: model.name ?? model.id,
    type: model.type ?? "chat",
    status: model.status,
    enabled: model.enabled !== false,
    released: typeof model.time?.released === "number" ? model.time.released : 0,
    tools: model.capabilities?.tools === true,
    defaultVariant: model.experimental?.defaultVariant ?? null,
    variants: Array.isArray(model.variants) ? model.variants.map((v) => v.id).filter(Boolean) : [],
    cost: baseTierCost(model),
  }
}

function isPromoId(id) {
  return /(^|[-_])(free|contributor)([-_]|$)/.test(id)
}

// Returns a human-readable reason when a model violates the Price Contract, or
// null when it fits. Price ceilings are hard limits unless --allow-over-budget.
function contractViolation(entry, contract) {
  const eps = 1e-9
  const issues = []
  if (entry.providerID !== contract.providerID) issues.push(`provider ${entry.providerID} != ${contract.providerID}`)
  if ((entry.type ?? "chat") !== contract.type) issues.push(`type ${entry.type ?? "chat"} != ${contract.type}`)
  if (!entry.cost) {
    issues.push("missing cost metadata")
  } else {
    if (entry.cost.input > contract.maxInputPerMillionTokensUSD + eps) {
      issues.push(`input $${entry.cost.input}/M > max $${contract.maxInputPerMillionTokensUSD}/M`)
    }
    if (entry.cost.output > contract.maxOutputPerMillionTokensUSD + eps) {
      issues.push(`output $${entry.cost.output}/M > max $${contract.maxOutputPerMillionTokensUSD}/M`)
    }
    if (entry.cost.cacheRead > contract.maxCacheReadPerMillionTokensUSD + eps) {
      issues.push(`cacheRead $${entry.cost.cacheRead}/M > max $${contract.maxCacheReadPerMillionTokensUSD}/M`)
    }
  }
  return issues.length > 0 ? issues.join("; ") : null
}

function cheapCandidates(catalog, contract) {
  const candidates = []
  for (const model of catalog) {
    if (!model || typeof model.id !== "string" || !model.id) continue
    const entry = catalogEntry(model)
    if (!entry.enabled) continue
    if (entry.status === "deprecated") continue
    if (contract.excludePromoIds === true && isPromoId(entry.id)) continue
    if (contractViolation(entry, contract)) continue
    candidates.push(entry)
  }
  candidates.sort(
    (a, b) =>
      a.cost.input - b.cost.input ||
      a.cost.output - b.cost.output ||
      a.cost.cacheRead - b.cost.cacheRead ||
      a.id.localeCompare(b.id),
  )
  return candidates.slice(0, contract.maxModels)
}

// Pick N distinct models from the live catalog for swarm-multi when no explicit
// model specs are given. Budget is a hard cap by default: only Price Contract
// qualifying models are eligible. If fewer than N qualify, clamp to the
// available qualifying count (fallback swarm) instead of going over budget or
// aborting. With --allow-over-budget, fill from other active tool-capable chat
// models, cheapest first, and flag every over-budget pick.
function selectMultiModelPool(catalog, contract, count, allowOverBudget) {
  const qualifying = cheapCandidates(catalog, contract)
  if (!allowOverBudget) {
    const available = qualifying.slice(0, Math.min(count, qualifying.length))
    if (available.length === 0) {
      throw new Error(
        `Budget limit: no model satisfies the Price Contract ` +
          `(input<=$${contract.maxInputPerMillionTokensUSD}/M, output<=$${contract.maxOutputPerMillionTokensUSD}/M, ` +
          `cacheRead<=$${contract.maxCacheReadPerMillionTokensUSD}/M, max ${contract.maxModels} models, ` +
          `promo excluded=${contract.excludePromoIds === true}). ` +
          "Relax the Price Contract in SKILL.md or pass --allow-over-budget to override deliberately.",
      )
    }
    if (available.length < count) {
      process.stderr.write(
        `[budget] requested ${count} model(s); only ${available.length} fit the Price Contract ` +
          `(within maxModels=${contract.maxModels}, promo excluded=${contract.excludePromoIds === true}); ` +
          `falling back to a ${available.length}-model swarm (no expensive fallback).\n`,
      )
    }
    return available.map((entry) => ({ ...entry, variant: entry.defaultVariant ?? null }))
  }

  const pool = catalog
    .map(catalogEntry)
    .filter(
      (entry) =>
        typeof entry.id === "string" &&
        entry.id &&
        entry.enabled &&
        entry.status === "active" &&
        entry.type === "chat" &&
        entry.tools &&
        entry.cost,
    )
    .filter((entry) => contract.excludePromoIds !== true || !isPromoId(entry.id))

  pool.sort((a, b) => {
    const providerRankA = a.providerID === contract.providerID ? 0 : 1
    const providerRankB = b.providerID === contract.providerID ? 0 : 1
    const cheapRankA = contractViolation(a, contract) ? 1 : 0
    const cheapRankB = contractViolation(b, contract) ? 1 : 0
    return (
      providerRankA - providerRankB ||
      cheapRankA - cheapRankB ||
      a.cost.input - b.cost.input ||
      a.cost.output - b.cost.output ||
      a.cost.cacheRead - b.cost.cacheRead ||
      a.id.localeCompare(b.id)
    )
  })

  if (pool.length < count) {
    throw new Error(
      `Only ${pool.length} eligible active tool-capable chat models are available; ` +
        `requested ${count}. Pass explicit --model specs to include other models.`,
    )
  }
  return pool.slice(0, count).map((entry) => ({ ...entry, variant: entry.defaultVariant ?? null }))
}

function tokenTotal(tokens) {
  if (!tokens || typeof tokens !== "object") return 0
  const read = tokens.cache && typeof tokens.cache.read === "number" ? tokens.cache.read : 0
  const write = tokens.cache && typeof tokens.cache.write === "number" ? tokens.cache.write : 0
  return (
    (typeof tokens.input === "number" ? tokens.input : 0) +
    (typeof tokens.output === "number" ? tokens.output : 0) +
    (typeof tokens.reasoning === "number" ? tokens.reasoning : 0) +
    read +
    write
  )
}

async function mostUsedModels(repo) {
  const { stdout } = await run("opencode", ["stats", "--all", "--models", "--cost", "--json"], repo)
  let stats
  try {
    stats = JSON.parse(stdout)
  } catch {
    throw new Error(
      `Could not parse \`opencode stats --all --models --cost --json\` output: ${stdout.slice(0, 300)}`,
    )
  }
  const entries = Array.isArray(stats.models) ? stats.models : []
  const ranked = entries
    .filter((entry) => entry && entry.model && typeof entry.model.id === "string" && entry.model.providerID)
    .map((entry) => ({
      providerID: entry.model.providerID,
      id: entry.model.id,
      variant: entry.model.variant ?? null,
      steps: typeof entry.steps === "number" ? entry.steps : 0,
      tokens: tokenTotal(entry.tokens),
    }))
    .sort((a, b) => b.tokens - a.tokens || b.steps - a.steps || a.id.localeCompare(b.id))
  return ranked
}

function attachStatsVariant(entry, statsVariant) {
  if (!statsVariant || statsVariant === "default") return { ...entry, variant: null }
  if (entry.variants.includes(statsVariant)) return { ...entry, variant: statsVariant }
  return { ...entry, variant: null }
}

async function resolveMostUsed(repo, catalog, { contract = null, allowOverBudget = true } = {}) {
  const ranked = await mostUsedModels(repo)
  if (ranked.length === 0) {
    throw new Error(
      "No model usage found in `opencode stats --all --models --cost`; pass an explicit --model or --model auto",
    )
  }
  const entries = catalog.map(catalogEntry)
  let skippedBudget = null
  for (const item of ranked) {
    const found = entries.find((m) => m.providerID === item.providerID && m.id === item.id)
    if (!found || !found.enabled || found.status === "deprecated") continue
    if (contract && !allowOverBudget) {
      const violation = contractViolation(found, contract)
      if (violation) {
        if (!skippedBudget) skippedBudget = `${modelLabel(found)} (${violation})`
        continue
      }
    }
    if (skippedBudget) {
      process.stderr.write(
        `[budget] skipped over-budget most-used model ${skippedBudget}; using next most-used qualifying model ${modelLabel(found)}\n`,
      )
    }
    return {
      ...attachStatsVariant(found, item.variant),
      mostUsedMeta: item,
      mostUsedRanked: ranked,
    }
  }
  if (skippedBudget) {
    throw new Error(
      `Most-used model(s) from stats are above the Price Contract (${skippedBudget}); no budget-qualifying model found. ` +
        "Pass an explicit budget-compliant --model or --allow-over-budget to override deliberately.",
    )
  }
  const names = ranked.slice(0, 8).map((m) => `${m.providerID}/${m.id}${m.variant ? `#${m.variant}` : ""}`)
  throw new Error(
    `Top most-used model(s) from stats are not in the live catalog (enabled/not deprecated): ${names.join(", ")}. ` +
      "Pass an explicit --model.",
  )
}

function normalize(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

// Resolve a loose human name ("muse ember") or exact ref against the catalog.
// Exact provider/id(#variant) passes through after validation. Loose names must
// match exactly one model by token containment; ties are an error, never a guess.
function resolveNamedModel(catalog, spec, preferredProvider = null) {
  const entries = catalog.map(catalogEntry)
  const [refPart, variantPart] = String(spec).split("#")
  if (refPart.includes("/")) {
    const found = entries.find((m) => m.raw === refPart)
    if (!found) throw new Error(`Model not in live catalog: ${refPart}. Run --list-models or check GET /api/model.`)
    if (variantPart && variantPart !== "default" && !found.variants.includes(variantPart)) {
      throw new Error(
        `Variant "${variantPart}" not available for ${refPart}; available: ${found.variants.join(", ") || "none"}`,
      )
    }
    const variant =
      variantPart && variantPart !== "default" ? variantPart : found.defaultVariant ?? null
    return { ...found, variant }
  }

  const wanted = normalize(refPart).split(/\s+/).filter(Boolean)
  if (wanted.length === 0) throw new Error("Empty model name")
  const scored = entries
    .filter((m) => m.enabled && m.status !== "deprecated" && m.tools)
    .filter((m) => m.type === "chat")
    .map((m) => {
      const haystack = new Set(normalize(`${m.raw} ${m.name}`).split(/\s+/).filter(Boolean))
      const hits = wanted.filter((token) => haystack.has(token) || [...haystack].some((h) => h.includes(token)))
      // Promo/free ids are penalized unless the user asked for them; tighter
      // token containment wins, then newest release, then id.
      const promo =
        /(^|[-_])(free|contributor)([-_]|$)/.test(m.id) &&
        !wanted.includes("free") &&
        !wanted.includes("contributor")
          ? 1
          : 0
      const providerMismatch = preferredProvider && m.providerID !== preferredProvider ? 1 : 0
      return { m, hits: hits.length, extra: haystack.size - hits.length, promo, providerMismatch }
    })
    .filter((s) => s.hits === wanted.length)
    .sort(
      (a, b) =>
        a.promo - b.promo ||
        a.providerMismatch - b.providerMismatch ||
        a.extra - b.extra ||
        b.m.released - a.m.released ||
        a.m.raw.localeCompare(b.m.raw),
    )

  if (scored.length === 0) throw new Error(`No catalog model matches "${spec}". Run --list-models to see candidates.`)
  const [best, runnerUp] = scored
  if (
    runnerUp &&
    runnerUp.promo === best.promo &&
    runnerUp.providerMismatch === best.providerMismatch &&
    runnerUp.extra === best.extra &&
    runnerUp.m.released === best.m.released
  ) {
    const tied = scored.filter(
      (s) =>
        s.promo === best.promo &&
        s.providerMismatch === best.providerMismatch &&
        s.extra === best.extra &&
        s.m.released === best.m.released,
    )
    const list = tied
      .slice(0, 8)
      .map((s) => `  - ${s.m.raw} (${s.m.name})`)
      .join("\n")
    throw new Error(`Ambiguous model "${spec}"; matches:\n${list}\nPass an exact providerID/modelID.`)
  }
  const found = scored[0].m
  if (variantPart && variantPart !== "default" && !found.variants.includes(variantPart)) {
    throw new Error(
      `Variant "${variantPart}" not available for ${found.raw}; available: ${found.variants.join(", ") || "none"}`,
    )
  }
  const variant = variantPart && variantPart !== "default" ? variantPart : found.defaultVariant ?? null
  return { ...found, variant }
}

function modelKey(model) {
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
}

function modelLabel(model) {
  return modelKey(model)
}

async function selectModels(opts, repo, catalog) {
  const contract = await loadPriceContract()
  const cheap = cheapCandidates(catalog, contract)
  const specs = opts.models.length > 0 ? opts.models : [null]

  if (opts.mode === "swarm-multi" && opts.models.length === 0) {
    if (opts.count !== null) {
      const models = selectMultiModelPool(catalog, contract, opts.count, opts.allowOverBudget)
      return {
        models,
        contract,
        cheap,
        selection: `auto (${opts.count} distinct models; ${opts.allowOverBudget ? "BUDGET OVERRIDE ALLOWED" : "Price Contract enforced"})`,
      }
    }
    if (cheap.length === 0) {
      throw new Error(
        `No ${contract.providerID} ${contract.type} models satisfy the Price Contract in ${SKILL_PATH}. ` +
          "Pass explicit --model names or --count N.",
      )
    }
    const models = cheap.map((entry) => ({ ...entry, variant: entry.defaultVariant ?? null }))
    return { models, contract, cheap, selection: "cheap-tier (default swarm-multi set)" }
  }

  const selected = []
  const seen = new Set()
  const push = (model) => {
    const key = modelKey(model)
    if (seen.has(key)) return
    seen.add(key)
    selected.push(model)
  }

  for (const rawSpec of specs) {
    const spec = rawSpec === null || rawSpec === undefined || rawSpec === "auto" ? "auto" : rawSpec
    if (spec === "cheap") {
      if (cheap.length === 0) {
        throw new Error(
          `No ${contract.providerID} ${contract.type} models satisfy the Price Contract in ${SKILL_PATH}`,
        )
      }
      if (opts.mode === "swarm-multi") for (const entry of cheap) push({ ...entry, variant: entry.defaultVariant ?? null })
      else push({ ...cheap[0], variant: cheap[0].defaultVariant ?? null })
    } else if (spec === "auto") {
      const model = await resolveMostUsed(repo, catalog, {
        contract,
        allowOverBudget: opts.allowOverBudget,
      })
      push({ ...model, variant: model.variant ?? null })
    } else {
      const model = resolveNamedModel(catalog, spec, contract.providerID)
      const violation = contractViolation(model, contract)
      if (violation && !opts.allowOverBudget) {
        throw new Error(
          `Model ${modelLabel(model)} is above the Price Contract (${violation}). ` +
            "Pick a budget-qualifying model, adjust the Price Contract in SKILL.md, or pass --allow-over-budget to override deliberately.",
        )
      }
      push(model)
    }
  }

  if (opts.mode !== "swarm-multi" && selected.length !== 1) {
    throw new Error(`--mode ${opts.mode} needs exactly one model; got ${selected.length}. Use --mode swarm-multi.`)
  }
  if (opts.mode === "swarm-multi" && opts.count !== null && selected.length !== opts.count) {
    throw new Error(
      `--count ${opts.count} does not match the ${selected.length} resolved model(s). ` +
        `Pass exactly ${opts.count} distinct --model specs or omit --count.`,
    )
  }
  const selection =
    opts.models.length === 0
      ? `auto (most-used from opencode stats --all --models --cost; ${opts.allowOverBudget ? "BUDGET OVERRIDE ALLOWED" : "Price Contract enforced"})`
      : `explicit (${opts.models.join(", ")}; ${opts.allowOverBudget ? "BUDGET OVERRIDE ALLOWED" : "Price Contract enforced"})`
  return { models: selected, contract, cheap, selection }
}

// ---------------------------------------------------------------------------
// Git scope detection (for read-only audits or any scope-aware task)
// ---------------------------------------------------------------------------

function isCiCommit(commit) {
  const identity = `${commit.author} ${commit.email} ${commit.committer} ${commit.committerEmail}`
  const botIdentity = /\[bot\]|github-actions|dependabot|renovate|(?:^|\W)(?:ci|automation)[-_ ]?bot(?:\W|$)/i
  const ciSubject = /\[(?:skip|ci) (?:ci|cd|autover)\]|\[ci skip\]|\[skip ci\]/i
  return botIdentity.test(identity) || ciSubject.test(commit.subject)
}

function isUnderExcluded(entryPath) {
  const normalized = entryPath.replaceAll("\\", "/")
  return normalized === FINDINGS_REL || normalized.startsWith(`${FINDINGS_REL}/`)
}

function parsePorcelainPath(line) {
  const raw = line.slice(3)
  const updated = raw.includes(" -> ") ? raw.split(" -> ").pop() : raw
  return updated.replace(/^"|"$/g, "")
}

async function getHeadInfo(repo) {
  const [head, branch] = await Promise.all([
    git(repo, ["rev-parse", "HEAD"]),
    git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]),
  ])
  return { head, shortHead: head.slice(0, 12), branch }
}

async function detectUncommitted(repo, headInfo) {
  const statusRaw = await git(repo, ["status", "--porcelain=v1", "--untracked-files=normal"])
  const statusLines = statusRaw
    ? statusRaw
        .split("\n")
        .filter(Boolean)
        .filter((line) => !isUnderExcluded(parsePorcelainPath(line)))
    : []
  if (statusLines.length === 0) return null

  const untrackedRaw = await git(repo, ["ls-files", "--others", "--exclude-standard"])
  const untracked = untrackedRaw
    ? untrackedRaw
        .split("\n")
        .filter(Boolean)
        .filter((file) => !isUnderExcluded(file))
    : []

  let diffStat = ""
  let nameStatus = ""
  try {
    diffStat = await git(repo, ["diff", "HEAD", "--stat", "--", ".", ":(exclude)docs/audit/findings"])
  } catch {
    // ignore
  }
  try {
    nameStatus = await git(repo, ["diff", "HEAD", "--name-status", "--", ".", ":(exclude)docs/audit/findings"])
  } catch {
    // ignore
  }

  return { mode: "uncommitted", statusLines, untracked, diffStat, nameStatus, headInfo, repo }
}

async function detectCommits(repo, headInfo, limit) {
  const logRaw = await git(repo, [
    "log",
    "-n",
    "200",
    "--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%s",
  ])
  const all = logRaw
    ? logRaw
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [hash, author, email, committer, committerEmail, ...subjectParts] = line.split("\x1f")
          return {
            hash,
            shortHash: hash.slice(0, 12),
            author,
            email,
            committer,
            committerEmail,
            subject: subjectParts.join("\x1f"),
          }
        })
    : []
  if (all.length === 0) throw new Error("No commits found in repository history")

  const skippedHeadCi = []
  let index = 0
  while (index < all.length && isCiCommit(all[index])) {
    skippedHeadCi.push(all[index])
    index++
  }
  const commits = []
  for (; index < all.length && commits.length < limit; index++) {
    if (isCiCommit(all[index])) break
    commits.push(all[index])
  }
  if (commits.length === 0) {
    throw new Error("No non-CI commits found in recent history; pass an explicit task/scope instead")
  }

  const newest = commits[0].hash
  const oldest = commits[commits.length - 1].hash
  let range = null
  try {
    await git(repo, ["rev-parse", "--verify", `${oldest}^`])
    range = `${oldest}^..${newest}`
  } catch {
    range = null
  }
  return { mode: "commits", commits, skippedHeadCi, range, headInfo, repo }
}

function formatScope(scope) {
  const lines = []
  lines.push(`- Repository root: \`${scope.repo}\``)
  lines.push(`- Branch: \`${scope.headInfo.branch}\` @ \`${scope.headInfo.head}\``)

  if (scope.mode === "uncommitted") {
    lines.push("- Mode: **UNCOMMITTED WORK** — staged and unstaged changes relative to HEAD, plus untracked files.")
    lines.push(
      "- Use read-only git commands (`git status`, `git diff HEAD`, `git diff --cached`, `git diff`) to inspect the scoped work. Exclude `docs/audit/findings/**` from scope and never read/list/grep it.",
    )
    if (scope.statusLines.length) {
      lines.push("", "### Working tree status (scoped)", "```text", ...scope.statusLines.slice(0, 300), "```")
    }
    if (scope.untracked.length) {
      lines.push("", "### Untracked files in scope", ...scope.untracked.slice(0, 300).map((file) => `- ${file}`))
    }
    if (scope.diffStat) {
      lines.push("", "### Diff stat", "```text", ...scope.diffStat.split("\n").slice(0, 300), "```")
    }
    if (scope.nameStatus) {
      lines.push("", "### Changed files", "```text", ...scope.nameStatus.split("\n").slice(0, 300), "```")
    }
    return lines.join("\n")
  }

  lines.push("- Mode: **LATEST NON-CI COMMITS** — no uncommitted work found; audit the latest consecutive non-CI commit block.")
  if (scope.skippedHeadCi.length) {
    lines.push(
      `- Skipped CI/bot commit(s) at HEAD: ${scope.skippedHeadCi
        .map((commit) => `\`${commit.hash}\` (${commit.author}: ${commit.subject})`)
        .join("; ")}`,
    )
  }
  lines.push("- Commits in scope (newest first):")
  for (const commit of scope.commits) {
    lines.push(`  - \`${commit.hash}\` — ${commit.author} — ${commit.subject}`)
  }
  if (scope.range) {
    lines.push(`- Combined range diff: \`git diff ${scope.range}\` (also inspect each commit with \`git show <hash>\`).`)
  } else {
    lines.push("- Inspect each commit with `git show <hash>` (root commit has no parent range).")
  }
  lines.push(
    "- Focus on the code, content, config, workflows, and tests introduced or changed by these commits, plus directly impacted paths. Do not spend time on unrelated repo areas unless needed to understand an impacted path.",
  )
  return lines.join("\n")
}

async function resolveScope(opts, repo) {
  if (opts.scope === "none") return null
  const headInfo = await getHeadInfo(repo)
  if (opts.scope === "uncommitted") {
    const scope = await detectUncommitted(repo, headInfo)
    if (!scope) throw new Error("--scope uncommitted requested but the worktree is clean")
    return scope
  }
  if (opts.scope === "commits") {
    return detectCommits(repo, headInfo, opts.commitLimit)
  }
  // auto
  const uncommitted = await detectUncommitted(repo, headInfo)
  if (uncommitted) return uncommitted
  return detectCommits(repo, headInfo, opts.commitLimit)
}

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

function applyPlaceholders(text, vars) {
  let out = text
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{{${key}}}`, String(value))
  }
  return out
}

function buildPrompt(basePrompt, opts, scope, ctx) {
  let prompt = basePrompt.trim()
  if (opts.task !== null || opts.taskFile) {
    const taskText = ctx.taskText ?? ""
    prompt = `${prompt}\n\n## Task Brief\n\n${taskText.trim()}\n`
  }
  prompt = applyPlaceholders(prompt, ctx.placeholders)

  const accessBlock =
    opts.access === "read-only"
      ? `### Read-only enforcement
- This run is **read-only**: do not fix, edit, create, delete, move, format, commit, push, deploy, migrate, or modify any files, config, content, database, or repository state.
- **Output:** Do NOT write any files, including a report file. Return the complete report as your **final assistant message**.
- Session permissions deny file edits, nested subagents, reading \`.env\` files, and interactive question tools. Work autonomously with read-only inspection and verification commands. Never run deploy, migration, or other mutating commands.`
      : `### Write access
- You may edit and create files inside the repository as needed for this task.
- Do not commit, push, deploy to production, migrate production, or modify tracker state unless the Task Brief explicitly asks; follow \`AGENTS.md\` and repo safety rules.
- Session permissions deny nested subagents, reading \`.env\` files, and interactive question tools. Work autonomously; list any genuine gaps under Blocked / Not Verified instead of waiting.`

  const context = `
## Run Context

- Repository root: \`${ctx.repo}\`
- Mode: \`${opts.mode}\`
- Access: \`${opts.access}\`
- Worker: \`${ctx.workerIndex}/${ctx.workerCount}\`
- Model: \`${ctx.label}\`
- Harness: \`opencode\`
- Date: \`${ctx.date}\`

${accessBlock}
`.trim()

  const scopeBlock = scope
    ? `\n\n## Run Scope\n\n${formatScope(scope)}`
    : ""

  return `${prompt}\n\n${context}${scopeBlock}\n`
}

// ---------------------------------------------------------------------------
// Session execution
// ---------------------------------------------------------------------------

function activeSessionIds(payload) {
  const data = payload?.data
  if (Array.isArray(data)) {
    return new Set(
      data
        .map((entry) => (typeof entry === "string" ? entry : entry?.id))
        .filter((id) => typeof id === "string" && id),
    )
  }
  if (data && typeof data === "object") return new Set(Object.keys(data))
  return new Set()
}

function assistantTextsFromMessages(messages) {
  const texts = []
  for (const message of messages) {
    if (message?.type !== "assistant" || !Array.isArray(message.content)) continue
    const text = message.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
      .trim()
    if (text) texts.push({ id: message.id ?? null, text })
  }
  return texts
}

async function fetchSessionState(repo, sessionID) {
  const response = await api(repo, "get", `/api/session/${encodeURIComponent(sessionID)}/message?order=desc&limit=50`)
  const messages = Array.isArray(response.json?.data) ? response.json.data : []
  return { texts: assistantTextsFromMessages(messages), messages }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(`${HELP.trim()}\n`)
    return
  }

  const startCwd = opts.repo ? path.resolve(opts.repo) : process.cwd()
  const repo = await getRepoRoot(startCwd)

  if (opts.listModels) {
    const contract = await loadPriceContract()
    const catalog = await fetchCatalog(repo)
    const ranked = await mostUsedModels(repo)
    const cheap = cheapCandidates(catalog, contract)
    process.stdout.write(`Most used (opencode stats --all --models --cost, by total tokens then steps):\n`)
    for (const [index, item] of ranked.slice(0, 10).entries()) {
      process.stdout.write(
        `  ${index + 1}. ${item.providerID}/${item.id}${item.variant ? `#${item.variant}` : ""} tokens=${item.tokens} steps=${item.steps}\n`,
      )
    }
    if (ranked.length === 0) process.stdout.write("  (no usage stats yet)\n")
    try {
      const auto = await resolveMostUsed(repo, catalog)
      process.stdout.write(`Auto default: ${modelLabel(auto)} (${auto.name})\n`)
    } catch (error) {
      process.stdout.write(`Auto default: unavailable (${error.message})\n`)
    }
    process.stdout.write(
      `Cheap candidates (${contract.providerID} ${contract.type}, input<=${formatUSD(contract.maxInputPerMillionTokensUSD)}/M, output<=${formatUSD(contract.maxOutputPerMillionTokensUSD)}/M, cacheRead<=${formatUSD(contract.maxCacheReadPerMillionTokensUSD)}/M, max ${contract.maxModels}):\n`,
    )
    for (const m of cheap) {
      process.stdout.write(
        `  - ${m.raw} (${m.name}) in=${formatUSD(m.cost.input)}/M out=${formatUSD(m.cost.output)}/M cacheRead=${formatUSD(m.cost.cacheRead)}/M\n`,
      )
    }
    if (cheap.length === 0) process.stdout.write("  (none satisfy the Price Contract)\n")
    process.stdout.write(
      "Budget: Price Contract ceilings are enforced for all auto/cheap/swarm selections and explicit models.\n" +
        "swarm-multi --count N auto-selects up to N budget-qualifying models (never falls back to expensive ones);\n" +
        "use --allow-over-budget only to override deliberately.\n",
    )
    return
  }

  const catalog = await fetchCatalog(repo)
  const { models, contract, selection } = await selectModels(opts, repo, catalog)
  const scope = await resolveScope(opts, repo)
  const date = localDate()

  let taskText = null
  if (opts.task !== null) taskText = opts.task
  else if (opts.taskFile) {
    const taskPath = path.resolve(repo, opts.taskFile)
    if (!existsSync(taskPath)) throw new Error(`Task file not found: ${taskPath}`)
    taskText = await readFile(taskPath, "utf8")
  }

  // Build one job per session. For resumed sessions, model discovery is skipped.
  const jobs = []
  if (opts.session) {
    jobs.push({ model: null, label: `session ${opts.session}`, workerIndex: 1, workerCount: 1 })
  } else if (opts.mode === "swarm-one") {
    const sessionCount = opts.count ?? 3
    for (let index = 0; index < sessionCount; index++) {
      const model = models[0]
      jobs.push({
        model,
        label: `${modelLabel(model)} [worker ${index + 1}/${sessionCount}]`,
        workerIndex: index + 1,
        workerCount: sessionCount,
      })
    }
  } else if (opts.mode === "swarm-multi") {
    models.forEach((model, index) => {
      jobs.push({
        model,
        label: `${modelLabel(model)} [worker ${index + 1}/${models.length}]`,
        workerIndex: index + 1,
        workerCount: models.length,
      })
    })
  } else {
    const model = models[0]
    jobs.push({ model, label: modelLabel(model), workerIndex: 1, workerCount: 1 })
  }

  // Read raw base prompt once.
  let basePrompt
  if (opts.prompt !== null) basePrompt = opts.prompt
  else if (opts.promptFile) {
    const promptPath = path.resolve(repo, opts.promptFile)
    if (!existsSync(promptPath)) throw new Error(`Prompt file not found: ${promptPath}`)
    basePrompt = await readFile(promptPath, "utf8")
  } else {
    const templatePath = path.resolve(repo, opts.template)
    if (!existsSync(templatePath)) throw new Error(`Template not found: ${templatePath}`)
    basePrompt = await readFile(templatePath, "utf8")
  }

  for (const job of jobs) {
    const label = job.label
    job.prompt = buildPrompt(basePrompt, opts, scope, {
      repo,
      label,
      date,
      workerIndex: job.workerIndex,
      workerCount: job.workerCount,
      taskText,
      placeholders: {
        worker_index: job.workerIndex,
        worker_count: job.workerCount,
        model: label,
        label,
      },
    })
  }

  // Plan output.
  process.stdout.write(`OPC run plan\n`)
  process.stdout.write(`Repo: ${repo}\n`)
  process.stdout.write(`Mode: ${opts.mode}; access: ${opts.access}\n`)
  process.stdout.write(`Scope: ${scope ? `${scope.mode}${scope.mode === "commits" ? ` (${scope.commits.length} commits)` : ` (${scope.statusLines.length} status entries)`}` : "none"}\n`)
  process.stdout.write(`Model selection: ${selection}\n`)
  process.stdout.write(`Price contract: ${contract.providerID} ${contract.type}\n`)
  for (const job of jobs) {
    const costText = job.model?.cost
      ? `in ${formatUSD(job.model.cost.input)}/M, out ${formatUSD(job.model.cost.output)}/M, cacheRead ${formatUSD(job.model.cost.cacheRead)}/M`
      : "existing session model"
    const violation = job.model ? contractViolation(job.model, contract) : null
    const budgetFlag = violation ? ` [OVER BUDGET ALLOWED: ${violation}]` : ""
    process.stdout.write(`  - ${job.label} (${costText})${budgetFlag} -> report printed to stdout\n`)
  }
  process.stdout.write(`Sessions: ${jobs.length}; prompt length: ${jobs[0]?.prompt.length ?? 0} chars\n`)

  if (opts.dryRun) {
    if (opts.printPrompt) {
      const promptText = jobs[0].prompt
      const note = jobs.length > 1 ? ` (showing worker 1/${jobs.length})` : ""
      process.stdout.write(
        `\n----- PROMPT${note} (${promptText.length} chars) -----\n${promptText}\n----- END PROMPT -----\n`,
      )
    }
    process.stdout.write("\nDry run only: no sessions created or prompted.\n")
    return
  }

  const permissions =
    opts.access === "read-only"
      ? [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "question", resource: "*", effect: "deny" },
          { action: "read", resource: "*.env", effect: "deny" },
          { action: "read", resource: "*.env.*", effect: "deny" },
        ]
      : [
          { action: "edit", resource: `${repo}/**`, effect: "allow" },
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "question", resource: "*", effect: "deny" },
          { action: "read", resource: "*.env", effect: "deny" },
          { action: "read", resource: "*.env.*", effect: "deny" },
        ]

  // Phase 1: create sessions (unless resuming).
  const created = await Promise.all(
    jobs.map(async (job) => {
      if (opts.session) return { ...job, sessionID: opts.session }
      try {
        const modelRef = {
          providerID: job.model.providerID,
          id: job.model.id,
          ...(job.model.variant ? { variant: job.model.variant } : {}),
        }
        const title = opts.title
          ? `${opts.title} (${job.label})`
          : `[opc:${opts.mode}] ${job.label} ${scope?.mode === "commits" ? `commits ${scope.commits.length}` : scope?.mode ?? "task"}`
        const response = await api(repo, "post", "/api/session", {
          title,
          location: { directory: repo },
          agent: opts.agent,
          model: modelRef,
          metadata: {
            source: "opc-skill",
            mode: opts.mode,
            access: opts.access,
            model: job.model.raw,
            variant: job.model.variant ?? null,
            workerIndex: job.workerIndex,
            workerCount: job.workerCount,
          },
          permissions,
        })
        const sessionID = response.json?.data?.id
        if (!sessionID) {
          throw new Error(`Session create returned no data.id: ${response.raw.slice(0, 500)}`)
        }
        process.stdout.write(`[create] ${job.label} -> ${sessionID}\n`)
        return { ...job, sessionID, baselineLatestId: null, status: "pending" }
      } catch (error) {
        return { ...job, sessionID: null, error: error.message, status: "failed" }
      }
    }),
  )

  // Baseline for resumed sessions so the previous report is never mistaken for the new one.
  for (const item of created) {
    if (!item.sessionID) continue
    if (opts.session) {
      try {
        const before = await fetchSessionState(repo, item.sessionID)
        item.baselineLatestId = before.texts[0]?.id ?? null
      } catch {
        item.baselineLatestId = null
      }
    }
  }

  // Phase 2: prompt all sessions in parallel.
  const prompted = await Promise.all(
    created.map(async (item) => {
      if (!item.sessionID) return item
      try {
        await api(repo, "post", `/api/session/${encodeURIComponent(item.sessionID)}/prompt`, {
          text: item.prompt,
          resume: true,
        })
        process.stdout.write(`[prompt] ${item.label} (${item.sessionID})\n`)
        return item
      } catch (error) {
        return { ...item, status: "failed", error: `prompt failed: ${error.message}` }
      }
    }),
  )

  const results = prompted.map((item) =>
    !item.sessionID || item.status === "failed" ? item : { ...item, status: "pending", seenActive: false },
  )
  const pending = results.filter((item) => item.status === "pending")
  const deadline = opts.timeoutMinutes > 0 ? Date.now() + opts.timeoutMinutes * 60_000 : Infinity
  let polled = false

  while (pending.length > 0) {
    if (Date.now() > deadline) {
      for (const item of pending) {
        item.status = "timeout"
        item.error = `timed out after ${opts.timeoutMinutes}m; still running server-side`
        process.stderr.write(`[timeout] ${item.sessionID} still running after ${opts.timeoutMinutes}m; left running server-side.\n`)
      }
      pending.length = 0
      break
    }

    let activeIDs
    try {
      const activeResponse = await api(repo, "get", "/api/session/active")
      activeIDs = activeSessionIds(activeResponse.json)
    } catch (error) {
      process.stdout.write(`[poll] session active check failed: ${error.message}\n`)
      await sleep(3000)
      continue
    }

    for (let index = pending.length - 1; index >= 0; index--) {
      const item = pending[index]
      if (activeIDs.has(item.sessionID)) {
        item.seenActive = true
        continue
      }
      try {
        const state = await fetchSessionState(repo, item.sessionID)
        const latest = state.texts[0]
        if (latest && latest.id !== item.baselineLatestId) {
          item.reportText = latest.text
          item.status = "succeeded"
          process.stdout.write(`[report] collected ${item.label} (${latest.text.length} chars)\n`)
          pending.splice(index, 1)
          continue
        }
        const hasIdle = state.messages.some((entry) => entry?.type === "idle")
        const errorEntry = state.messages.find((entry) => entry?.error)
        const newSessionFinished = item.baselineLatestId === null && (hasIdle || Boolean(errorEntry))
        if (item.seenActive || newSessionFinished) {
          item.status = "failed"
          item.error = errorEntry?.error
            ? `session error: ${JSON.stringify(errorEntry.error).slice(0, 500)}`
            : "finished without a new final assistant report"
          process.stderr.write(
            `[failed] ${item.label} (${item.sessionID}): ${item.error} — continuing other workers\n`,
          )
          pending.splice(index, 1)
          continue
        }
        // Startup race: not active yet and no assistant text yet; re-poll.
      } catch (error) {
        process.stdout.write(`[poll] ${item.label}: ${error.message}\n`)
      }
    }

    if (pending.length > 0) {
      if (!polled) {
        polled = true
        process.stdout.write(
          `[wait] ${pending.length}/${results.length} session(s) still running; polling GET /api/session/active\n`,
        )
      }
      await sleep(3000)
    }
  }

  let statusLines = ""
  try {
    statusLines = await git(repo, ["status", "--porcelain=v1", "--untracked-files=normal"])
  } catch {
    statusLines = ""
  }

  const succeeded = results.filter((item) => item.status === "succeeded")
  const failed = results.filter((item) => item.status === "failed")
  const timedOut = results.filter((item) => item.status === "timeout")

  process.stdout.write(`\nOPC summary\n`)
  process.stdout.write(`Succeeded: ${succeeded.length}/${results.length}; Failed: ${failed.length}; Timed out: ${timedOut.length}\n`)
  for (const item of results) {
    const status = item.status === "succeeded" ? "ok" : item.status.toUpperCase()
    process.stdout.write(
      `- ${status} | ${item.label} | ${item.sessionID ?? "no-session"}${item.error ? ` | ${item.error}` : ""}\n`,
    )
  }
  if (opts.access === "write") {
    process.stdout.write(`\n[git status after workers]\n${statusLines || "clean"}\n`)
  }

  for (const item of results) {
    if (item.status !== "succeeded" || !item.reportText) continue
    process.stdout.write(`\n===== OPC REPORT: ${item.label} (${item.sessionID}) =====\n`)
    process.stdout.write(`${item.reportText}\n`)
    process.stdout.write(`===== END OPC REPORT: ${item.label} =====\n`)
  }

  if (succeeded.length === 0) {
    if (timedOut.length > 0) process.exitCode = 2
    else process.exitCode = 1
  } else if (failed.length > 0 || timedOut.length > 0) {
    process.stderr.write(
      `[partial] ${succeeded.length}/${results.length} worker(s) succeeded; ${failed.length} failed, ` +
        `${timedOut.length} timed out. Successful reports are still printed; continuing.\n`,
    )
  }
}

main().catch((error) => {
  process.stderr.write(`opc: ${error.message}\n`)
  process.exitCode = 1
})
