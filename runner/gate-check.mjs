#!/usr/bin/env node
/*
 * icm-gated-starter -- the code read that decides whether stage 04 is offered
 * ----------------------------------------------------------------------------
 * Plain Node (18 or later), no dependencies. Reads stage 03's files itself; it does not take an
 * agent's word for any of them. Added 2026-12-01 (verifier build increment V18).
 *
 *   node runner/gate-check.mjs status   may the draft change now? (exit 3: the one repair is used)
 *   node runner/gate-check.mjs begin    open a stage 03 round: record the draft's sha256 and the time
 *   node runner/gate-check.mjs check    close the round: read gate.json, verdict.md, the draft hash
 *   node runner/gate-check.mjs reset --note "<why>"   the person starts a new cycle
 *
 * Options: --root <kit folder> (default: the folder above runner/).
 * Output: one JSON object on stdout; one plain sentence on stderr.
 *
 * Exit status (every command):
 *   0  cleared (check), or allowed (status, begin, reset)
 *   1  not passed: the gate did not pass, it halted, or verdict.md does not say PASS
 *   2  UNKNOWN: a result could not be read, or a check could not run. UNKNOWN never clears.
 *   3  refused by the round record: no round was opened, the draft changed during stage 03, a
 *      result is from another round or was edited after its check, a version that already failed
 *      is sent again, or the one repair of this cycle is used (the person decides)
 *   64 usage error
 *
 * check clears only when all of these hold:
 *   - a round was opened with `begin`, and the draft's sha256 now equals the one recorded then;
 *   - stages/03-verify/output/gate.json was written during this round and reads as JSON with
 *     `passed` exactly true and `halted` exactly false, no `verdict` other than "PASS", no
 *     `lens_errors`, and no `blocking_stages` beside passed true;
 *   - stages/03-verify/output/verdict.md was written during this round and has exactly one
 *     `Verdict:` line, which says PASS, and a `Gate:` line that says PASS.
 *
 * A lens finding that is advice: lens-kit (from its V23, 2026-12-01) lists every finding in
 * `violations`, but only the lenses in the profile's gate.blocking_lenses can block. A finding of
 * any other lens leaves `passed` true and its lens out of `blocking_stages`; its `per_lens` entry
 * may be false. check counts those findings as `advice_findings` and does not refuse on them.
 * `passed` is the kit's own verdict field: check never re-decides which lens blocks.
 *
 * One cycle: rounds from the first stage 03 run of a version until a round clears or the person
 * runs `reset`. In one cycle, one repair: the first version plus one changed version. A third
 * version is refused; so is a version that already failed. After UNKNOWN the same version may run
 * stage 03 again. The record is stages/03-verify/output/rounds.jsonl, append-only.
 */

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_REPAIRS = 1
export const EXIT = { OK: 0, FAIL: 1, UNKNOWN: 2, REFUSED: 3, USAGE: 64 }
export const PATHS = {
  draft: 'stages/02-draft/output/draft.md',
  gate: 'stages/03-verify/output/gate.json',
  verdict: 'stages/03-verify/output/verdict.md',
  rounds: 'stages/03-verify/output/rounds.jsonl',
}
// File times are coarser than the clock (a file written 1 ms after `begin` can carry an earlier
// time), so "written during this round" allows this much. A result from an earlier round is
// minutes old: a gate run takes about a minute (receipts/2026-08-26-draft-run1-verdict.md: 76 s).
const MTIME_SLACK_MS = 2000
const OUTCOME_EXIT = { CLEARED: EXIT.OK, FAIL: EXIT.FAIL, UNKNOWN: EXIT.UNKNOWN, REFUSED: EXIT.REFUSED }

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function fileSha(path) {
  try { return sha256(readFileSync(path)) } catch { return null }
}

/** The round record, as rows. Throws on an unreadable line: a record nobody can read clears nothing. */
export function readRounds(root) {
  const path = join(root, PATHS.rounds)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').map((line, i) => [line, i + 1]).filter(([l]) => l.trim())
    .map(([line, n]) => {
      try { return JSON.parse(line) } catch {
        throw new Error(`${PATHS.rounds} line ${n} is not readable JSON; a person reads the file and moves it aside`)
      }
    })
}

function appendRow(root, row) {
  appendFileSync(join(root, PATHS.rounds), JSON.stringify(row) + '\n')
}

/** The rounds of the current cycle: begins after the last reset or the last cleared round. */
export function currentCycle(rows) {
  let start = 0
  rows.forEach((r, i) => {
    if (r.type === 'reset' || (r.type === 'end' && r.outcome === 'CLEARED')) start = i + 1
  })
  const rounds = []
  for (const r of rows.slice(start)) {
    if (r.type === 'begin') rounds.push({ ...r, end: null })
    if (r.type === 'end') {
      const b = rounds.find((x) => x.round === r.round)
      if (b) b.end = r
    }
  }
  return rounds
}

function versions(rounds) {
  const seen = []
  for (const r of rounds) if (!seen.includes(r.draft_sha256)) seen.push(r.draft_sha256)
  return seen
}

/** May a stage 03 round open on a draft with this hash? Returns { ok, reasons, repairs_used }. */
export function mayBegin(rounds, draftSha) {
  const seen = versions(rounds)
  const repairsUsed = Math.max(0, seen.length - 1)
  if (seen.includes(draftSha)) {
    const failed = rounds.find((r) => r.draft_sha256 === draftSha && r.end && r.end.outcome === 'FAIL')
    if (failed) {
      return {
        ok: false, repairs_used: repairsUsed,
        reasons: [`this version of the draft already failed stage 03 (round ${failed.round}); running the gate again on the same text is not a repair`],
      }
    }
    return { ok: true, repairs_used: repairsUsed, reasons: [] }
  }
  if (repairsUsed >= MAX_REPAIRS) {
    return {
      ok: false, repairs_used: repairsUsed,
      reasons: [`the one repair of this cycle is used (${seen.length} versions verified, rounds ${rounds.map((r) => r.round).join(', ')}): the person reads stages/03-verify/output/verdict.md and decides; \`gate-check.mjs reset\` is the person's, and starts a new cycle`],
    }
  }
  return { ok: true, repairs_used: repairsUsed, reasons: [] }
}

const FIVE = ['Gate', 'Grep', 'Mutant', 'Facts', 'Verdict']

/**
 * The verdict's five lines (stages/03-verify/CONTEXT.md, Process step 5): the first line that starts
 * with "Gate:" and the four lines after it, in that order. The findings below may repeat "Gate:" or
 * "Verdict:" (receipts/2026-08-26-draft-run1-verdict.md does); only the block counts. Returns
 * { Gate, Verdict } as upper-case words, or null when the block is not there.
 */
export function fiveLines(text) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => /^\s*Gate:/.test(l))
  if (start < 0) return null
  const out = {}
  for (let k = 0; k < FIVE.length; k++) {
    const m = (lines[start + k] || '').match(new RegExp(`^\\s*${FIVE[k]}:\\s*(\\S+)`))
    if (!m) return null
    out[FIVE[k]] = m[1].replace(/[^A-Za-z]/g, '').toUpperCase()
  }
  return { Gate: out.Gate, Verdict: out.Verdict }
}

function writtenDuringRound(path, begin) {
  return statSync(path).mtimeMs >= begin.at_ms - MTIME_SLACK_MS
}

/**
 * Read stage 03's results for the round opened by `begin`. Returns
 * { outcome: CLEARED|FAIL|UNKNOWN|REFUSED, reasons, gate, hashes }.
 */
export function evaluate(root, begin) {
  const found = { REFUSED: [], HALTED: [], UNKNOWN: [], FAIL: [] }
  const hashes = {
    draft_sha256: fileSha(join(root, PATHS.draft)),
    gate_sha256: fileSha(join(root, PATHS.gate)),
    verdict_sha256: fileSha(join(root, PATHS.verdict)),
  }

  // 1. The draft did not change during stage 03.
  if (!hashes.draft_sha256) found.REFUSED.push(`${PATHS.draft} is missing`)
  else if (hashes.draft_sha256 !== begin.draft_sha256) {
    found.REFUSED.push(`the draft changed during stage 03: sha256 ${begin.draft_sha256} at begin (round ${begin.round}), ${hashes.draft_sha256} now`)
  }

  // 2. gate.json, read by code.
  const gatePath = join(root, PATHS.gate)
  const gate = { passed: null, halted: null, advice_findings: 0, advice: [], blocking_stages: [] }
  let gatePassed = false
  if (!hashes.gate_sha256) found.UNKNOWN.push(`${PATHS.gate} is missing: no gate result to read`)
  else {
    let g = null
    try { g = JSON.parse(readFileSync(gatePath, 'utf8')) } catch { /* stays null */ }
    if (!g || typeof g !== 'object' || Array.isArray(g)) found.UNKNOWN.push(`${PATHS.gate} is not a readable JSON object`)
    else {
      if (!writtenDuringRound(gatePath, begin)) {
        found.REFUSED.push(`${PATHS.gate} was written before round ${begin.round} began: it is not this round's gate result`)
      }
      gate.passed = g.passed
      gate.halted = g.halted
      gate.blocking_stages = Array.isArray(g.blocking_stages) ? g.blocking_stages : []
      if ('verdict' in g && g.verdict !== 'PASS') {
        (g.verdict === 'UNKNOWN' ? found.UNKNOWN : found.FAIL)
          .push(`the gate's verdict is ${JSON.stringify(g.verdict)}${g.reason ? `: ${g.reason}` : ''}`)
      }
      if (g.halted === true) found.HALTED.push(`the gate halted${g.halt_reason ? `: ${g.halt_reason}` : ''}`)
      else if (g.halted !== false) found.UNKNOWN.push(`the gate's "halted" is ${JSON.stringify(g.halted)}, not false`)
      if (typeof g.passed !== 'boolean') found.UNKNOWN.push(`the gate's "passed" is ${JSON.stringify(g.passed)}, not true or false`)
      else if (g.passed === false) {
        found.FAIL.push(`the gate did not pass (passed false${gate.blocking_stages.length ? `; blocking stages: ${gate.blocking_stages.join(', ')}` : ''})`)
      }
      if (Array.isArray(g.lens_errors) && g.lens_errors.length) {
        found.UNKNOWN.push(`a check could not run: lens_errors ${g.lens_errors.join(', ')}`)
      }
      if (g.passed === true && gate.blocking_stages.length) {
        found.UNKNOWN.push(`gate.json disagrees with itself: passed true with blocking stages ${gate.blocking_stages.join(', ')}`)
      }
      gatePassed = g.passed === true && g.halted === false
      if (g.passed === true && Array.isArray(g.violations)) {
        gate.advice = g.violations.map((v) => ({
          lens: v && v.lens, severity: v && v.severity, issue: String((v && v.issue) || '').slice(0, 200),
        }))
        gate.advice_findings = gate.advice.length
      }
    }
  }

  // 3. verdict.md, read by code.
  const verdictPath = join(root, PATHS.verdict)
  if (!hashes.verdict_sha256) found.UNKNOWN.push(`${PATHS.verdict} is missing`)
  else {
    if (!writtenDuringRound(verdictPath, begin)) {
      found.REFUSED.push(`${PATHS.verdict} was written before round ${begin.round} began: it is not this round's verdict`)
    }
    const block = fiveLines(readFileSync(verdictPath, 'utf8'))
    if (!block) {
      found.UNKNOWN.push(`${PATHS.verdict} has no five-line block (Gate:, Grep:, Mutant:, Facts:, Verdict:, in that order, on consecutive lines)`)
    } else {
      if (block.Verdict !== 'PASS') found.FAIL.push(`${PATHS.verdict} says Verdict: ${block.Verdict}`)
      if (block.Gate !== 'PASS' && gatePassed) {
        found.FAIL.push(`${PATHS.verdict} says Gate: ${block.Gate}, but gate.json passed: the two disagree`)
      }
    }
  }

  // A halt is a definite FAIL that UNKNOWN does not soften (lens-kit cli.py, the Rights halt rule).
  const outcome = found.REFUSED.length ? 'REFUSED'
    : found.HALTED.length ? 'FAIL'
      : found.UNKNOWN.length ? 'UNKNOWN'
        : found.FAIL.length ? 'FAIL' : 'CLEARED'
  const reasons = [...found.REFUSED, ...found.HALTED, ...found.UNKNOWN, ...found.FAIL]
  return { outcome, reasons, gate, hashes }
}

const now = () => ({ at_ms: Date.now(), at: new Date().toISOString() })

export function cmdStatus(root) {
  const draftSha = fileSha(join(root, PATHS.draft))
  const rounds = currentCycle(readRounds(root))
  const seen = versions(rounds)
  const repairsUsed = Math.max(0, seen.length - 1)
  const mayChange = rounds.length === 0 || repairsUsed < MAX_REPAIRS
  const last = rounds[rounds.length - 1] || null
  const reasons = mayChange ? [] : mayBegin(rounds, '\0new version').reasons
  return {
    exit: mayChange ? EXIT.OK : EXIT.REFUSED,
    may_change_draft: mayChange,
    may_verify_current: draftSha ? mayBegin(rounds, draftSha).ok : false,
    draft_sha256: draftSha,
    repairs_used: repairsUsed,
    max_repairs: MAX_REPAIRS,
    cycle_rounds: rounds.length,
    last_outcome: last ? (last.end ? last.end.outcome : 'OPEN') : null,
    reasons,
  }
}

export function cmdBegin(root) {
  const draftSha = fileSha(join(root, PATHS.draft))
  if (!draftSha) return { exit: EXIT.UNKNOWN, ok: false, reasons: [`${PATHS.draft} is missing`] }
  const rows = readRounds(root)
  let rounds = currentCycle(rows)
  const last = rounds[rounds.length - 1]
  if (last && !last.end) {
    if (last.draft_sha256 === draftSha) {
      // An open round on the same text is the same round (begin may be run twice).
      return { exit: EXIT.OK, ok: true, round: last.round, draft_sha256: draftSha, at: last.at, reopened: true, reasons: [] }
    }
    appendRow(root, {
      type: 'end', round: last.round, outcome: 'REFUSED', draft_sha256: draftSha,
      reasons: ['the draft changed while the round was open; the round was never checked'], ...now(),
    })
    rounds = currentCycle(readRounds(root))
  }
  const allowed = mayBegin(rounds, draftSha)
  if (!allowed.ok) return { exit: EXIT.REFUSED, ok: false, draft_sha256: draftSha, repairs_used: allowed.repairs_used, reasons: allowed.reasons }
  const round = rows.filter((r) => r.type === 'begin').length + 1
  const row = { type: 'begin', round, draft_sha256: draftSha, ...now() }
  appendRow(root, row)
  return {
    exit: EXIT.OK, ok: true, round, draft_sha256: draftSha, at: row.at,
    repairs_used: versions([...rounds, row]).length - 1, max_repairs: MAX_REPAIRS, reasons: [],
  }
}

export function cmdCheck(root) {
  const rows = readRounds(root)
  const begin = [...rows].reverse().find((r) => r.type === 'begin')
  if (!begin) {
    return {
      exit: EXIT.REFUSED, cleared: false, outcome: 'REFUSED',
      reasons: ['no stage 03 round was opened (gate-check.mjs begin): the draft\'s sha256 before stage 03 is not known, so it cannot be shown unchanged'],
    }
  }
  const result = evaluate(root, begin)
  const ended = rows.find((r) => r.type === 'end' && r.round === begin.round)
  if (ended) {
    // A re-check (stage 04 runs it again). The files must be the ones the round was checked on.
    const changed = ['draft_sha256', 'gate_sha256', 'verdict_sha256'].filter((k) => ended[k] !== result.hashes[k])
    if (changed.length) {
      result.reasons.unshift(`round ${begin.round} was checked on ${ended.at} with outcome ${ended.outcome}; since then ${changed.map((k) => k.replace('_sha256', '')).join(', ')} changed`)
      result.outcome = 'REFUSED'
    } else if (ended.outcome !== 'CLEARED' && result.outcome === 'CLEARED') {
      result.reasons.unshift(`round ${begin.round} was checked with outcome ${ended.outcome}`)
      result.outcome = ended.outcome
    }
  } else {
    appendRow(root, {
      type: 'end', round: begin.round, outcome: result.outcome, ...result.hashes, reasons: result.reasons, ...now(),
    })
  }
  return {
    exit: OUTCOME_EXIT[result.outcome],
    cleared: result.outcome === 'CLEARED',
    outcome: result.outcome,
    round: begin.round,
    recheck: Boolean(ended),
    draft_sha256: result.hashes.draft_sha256,
    begin_draft_sha256: begin.draft_sha256,
    gate: result.gate,
    reasons: result.reasons,
  }
}

export function cmdReset(root, note) {
  const row = { type: 'reset', by: 'person', note: note || '', ...now() }
  appendRow(root, row)
  return { exit: EXIT.OK, ok: true, at: row.at, reasons: [] }
}

const SAY = {
  status: (o) => (o.may_change_draft ? `The draft may change (repairs used ${o.repairs_used} of ${o.max_repairs}).` : `Stop: ${o.reasons[0]}`),
  begin: (o) => (o.ok ? `Round ${o.round} open on draft sha256 ${o.draft_sha256}.` : `Refused: ${o.reasons.join('; ')}`),
  check: (o) => (o.cleared ? `Cleared: round ${o.round}. Stage 04 may be offered; the person decides.` : `Not cleared (${o.outcome}): ${o.reasons.join('; ')}`),
  reset: () => 'Reset recorded: a new cycle starts. This is the person\'s step.',
}

export function main(argv) {
  const [command, ...rest] = argv
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let note = ''
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--root' && rest[i + 1]) root = resolve(rest[++i])
    else if (rest[i] === '--note' && rest[i + 1] !== undefined) note = rest[++i]
    else return { command: command || '', exit: EXIT.USAGE, reasons: [`unknown option ${rest[i]}`] }
  }
  const run = { status: cmdStatus, begin: cmdBegin, check: cmdCheck, reset: (r) => cmdReset(r, note) }[command]
  if (!run) return { command: command || '', exit: EXIT.USAGE, reasons: ['usage: gate-check.mjs <status|begin|check|reset> [--root DIR] [--note TEXT]'] }
  try {
    return { command, root, ...run(root) }
  } catch (e) {
    // A record or file that cannot be read clears nothing.
    return { command, root, exit: EXIT.REFUSED, cleared: false, ok: false, outcome: 'REFUSED', reasons: [String(e.message || e)] }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = main(process.argv.slice(2))
  process.stdout.write(JSON.stringify(out) + '\n')
  process.stderr.write(((SAY[out.command] && out.exit !== EXIT.USAGE) ? SAY[out.command](out) : out.reasons.join('; ')) + '\n')
  process.exitCode = out.exit
}
