// Test helpers for the starter's own checks (`node --test runner/tests/`).
// Invented fixtures only: a temporary copy of the folder layout, a fake gate.json, a fake verdict.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RUNNER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
export const GATE_CHECK = join(RUNNER_DIR, 'gate-check.mjs')
export const WORKFLOW = join(RUNNER_DIR, 'pipeline.workflow.js')

export const DRAFT = 'stages/02-draft/output/draft.md'
export const GATE = 'stages/03-verify/output/gate.json'
export const VERDICT = 'stages/03-verify/output/verdict.md'
export const ROUNDS = 'stages/03-verify/output/rounds.jsonl'

/** A temporary kit folder with a draft in it. */
export function makeRoot(draftText = 'An invented draft.\n') {
  const root = mkdtempSync(join(tmpdir(), 'icm-gate-'))
  mkdirSync(join(root, 'stages/02-draft/output'), { recursive: true })
  mkdirSync(join(root, 'stages/03-verify/output'), { recursive: true })
  writeFileSync(join(root, DRAFT), draftText)
  return root
}

export function writeDraft(root, text) { writeFileSync(join(root, DRAFT), text) }

/** The gate.json shape lens-kit `validate --json` writes (receipts/2026-08-26-draft-run2-gate.json). */
export function passingGate(extra = {}) {
  return {
    passed: true, halted: false, halt_reason: '', violations: [], consciousness_flags: [],
    per_lens: { rights: true, truth: true, extrapolation: true }, blocking_stages: [], ...extra,
  }
}

export function writeGate(root, gate) {
  writeFileSync(join(root, GATE), typeof gate === 'string' ? gate : JSON.stringify(gate, null, 2))
}

/** The five lines stage 03 writes (stages/03-verify/CONTEXT.md, Process step 5). */
export function verdictText(word = 'PASS', gateWord = word === 'PASS' ? 'PASS' : 'FAIL') {
  return [
    `Gate: ${gateWord} id none`, 'Grep: 0 hits', 'Mutant: caught', 'Facts: all sourced', `Verdict: ${word}`, '',
  ].join('\n')
}

export function writeVerdict(root, word = 'PASS', gateWord) {
  writeFileSync(join(root, VERDICT), verdictText(word, gateWord))
}

/** Set a file's modification time back by `seconds` (a result left over from an earlier round). */
export function ageFile(root, rel, seconds) {
  const t = new Date(Date.now() - seconds * 1000)
  utimesSync(join(root, rel), t, t)
}

/** Run the gate-check CLI. Returns { code, json, stdout, stderr }. */
export function gateCheck(root, command, ...rest) {
  const r = spawnSync(process.execPath, [GATE_CHECK, command, '--root', root, ...rest], { encoding: 'utf8' })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* stays null */ }
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr }
}

/** One full stage 03 round on the current draft: begin, write the results, check. */
export function round(root, { gate = passingGate(), verdict = 'PASS', gateWord } = {}) {
  const begin = gateCheck(root, 'begin')
  if (begin.code !== 0) return { begin, check: null }
  writeGate(root, gate)
  writeVerdict(root, verdict, gateWord)
  return { begin, check: gateCheck(root, 'check') }
}

export function readRounds(root) {
  try {
    return readFileSync(join(root, ROUNDS), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}

/**
 * Run runner/pipeline.workflow.js outside the Workflow tool, with fake agents.
 * The script body is plain JavaScript with top-level await and a top-level return; it is run as the
 * body of an async function whose parameters are the hooks the Workflow tool provides.
 * `agents` maps a label to a function (prompt, opts) => result. An agent whose prompt names a
 * gate-check.mjs command and asks for its exit status is a relay: the fake runs the real command,
 * as a faithful relay agent would, unless `agents.relay` overrides it.
 */
export async function runWorkflow(root, agents = {}) {
  const src = readFileSync(WORKFLOW, 'utf8').replace(/^export const meta/m, 'const meta')
  const AsyncFunction = (async () => {}).constructor
  const fn = new AsyncFunction('args', 'agent', 'phase', 'log', 'parallel', 'pipeline', src)
  const calls = []
  const agent = async (prompt, opts = {}) => {
    const label = opts.label || ''
    calls.push({ label, prompt, opts })
    const m = prompt.match(/gate-check\.mjs"?\s+(status|begin|check)\b/)
    if (m && opts.schema && opts.schema.properties && opts.schema.properties.exit_code) {
      if (agents.relay) return agents.relay(m[1], prompt, opts)
      const r = gateCheck(root, m[1])
      return { command: `node gate-check.mjs ${m[1]}`, exit_code: r.code, stdout: r.stdout }
    }
    const handler = agents[label]
    if (!handler) throw new Error(`no fake agent for label "${label}"`)
    return handler(prompt, opts)
  }
  const result = await fn({ root }, agent, () => {}, () => {}, null, null)
  return { result, calls }
}

export const fakeDraft = (root, text) => () => {
  if (text !== undefined) writeDraft(root, text)
  return { file: DRAFT, sections: ['One'], word_count: 3, marker_removed: true, changes_to_prewritten: [] }
}

export const fakeVerify = (root, { gate = passingGate(), verdict = 'PASS', editDraft, writeFiles = true } = {}) => () => {
  if (writeFiles) { writeGate(root, gate); writeVerdict(root, verdict) }
  if (editDraft !== undefined) writeDraft(root, editDraft)
  return {
    gate: 'PASS', gate_id: 'none', grep_hits: 0, mutant_caught: true, facts_unsourced: 0, verdict: 'PASS', findings: [],
  }
}
