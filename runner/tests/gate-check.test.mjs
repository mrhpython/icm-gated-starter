// V18 (2026-12-01): stage 04 is offered only by code that reads stage 03's files.
// Exit statuses of runner/gate-check.mjs: 0 cleared (or allowed), 1 not passed, 2 UNKNOWN,
// 3 refused by the round record (no round, draft changed, results from another round, the one repair used).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeRoot, writeDraft, writeGate, writeVerdict, passingGate, gateCheck, round, readRounds, ageFile,
  GATE, VERDICT, verdictText,
} from './helpers.mjs'

test('a clean round clears: gate passed, not halted, verdict PASS, draft unchanged', () => {
  const root = makeRoot()
  const { begin, check } = round(root)
  assert.equal(begin.code, 0, begin.stderr)
  assert.equal(check.code, 0, check.stderr)
  assert.equal(check.json.cleared, true)
  assert.equal(check.json.outcome, 'CLEARED')
  assert.match(check.json.draft_sha256, /^[0-9a-f]{64}$/)
  assert.equal(check.json.draft_sha256, begin.json.draft_sha256)
})

test('a missing gate file refuses (UNKNOWN, exit 2)', () => {
  const root = makeRoot()
  assert.equal(gateCheck(root, 'begin').code, 0)
  writeVerdict(root, 'PASS')
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 2, r.stderr)
  assert.equal(r.json.cleared, false)
  assert.equal(r.json.outcome, 'UNKNOWN')
  assert.ok(r.json.reasons.some((x) => /gate\.json/.test(x)), r.json.reasons.join('; '))
})

test('an unreadable gate file refuses (UNKNOWN, exit 2)', () => {
  const root = makeRoot()
  gateCheck(root, 'begin')
  writeGate(root, '{"passed": tru')
  writeVerdict(root, 'PASS')
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 2)
  assert.equal(r.json.outcome, 'UNKNOWN')
})

test('a halted gate refuses, even with passed true', () => {
  const root = makeRoot()
  const { check } = round(root, { gate: passingGate({ halted: true, halt_reason: 'invented halt' }) })
  assert.notEqual(check.code, 0)
  assert.equal(check.json.cleared, false)
  assert.ok(check.json.reasons.some((x) => /halted/.test(x)), check.json.reasons.join('; '))
})

test('an UNKNOWN gate refuses: the kit refusal shape {passed:false, verdict:"UNKNOWN"}', () => {
  const root = makeRoot()
  const { check } = round(root, { gate: { passed: false, verdict: 'UNKNOWN', reason: 'invented: endpoint timed out' } })
  assert.equal(check.code, 2, check.stderr)
  assert.equal(check.json.outcome, 'UNKNOWN')
})

test('an UNKNOWN gate refuses: a missing or null "passed" is not a pass', () => {
  for (const gate of [{ halted: false }, { passed: null, halted: false }, { passed: 'true', halted: false }]) {
    const root = makeRoot()
    const { check } = round(root, { gate })
    assert.equal(check.code, 2, JSON.stringify(gate))
    assert.equal(check.json.outcome, 'UNKNOWN')
  }
})

test('an UNKNOWN gate refuses: passed true with a check that could not run (lens_errors)', () => {
  const root = makeRoot()
  const { check } = round(root, { gate: passingGate({ lens_errors: ['truth'], error_details: { truth: 'timeout' } }) })
  assert.equal(check.code, 2)
  assert.equal(check.json.outcome, 'UNKNOWN')
})

test('a gate that did not pass refuses (FAIL, exit 1), whatever verdict.md says', () => {
  const root = makeRoot()
  const { check } = round(root, {
    gate: passingGate({ passed: false, blocking_stages: ['truth'], violations: [{ lens: 'truth', severity: 'high', issue: 'x' }] }),
    verdict: 'PASS',
  })
  assert.equal(check.code, 1)
  assert.equal(check.json.outcome, 'FAIL')
})

test('verdict.md that does not say PASS refuses, even when the gate passed', () => {
  for (const word of ['FAIL', 'BLOCKED']) {
    const root = makeRoot()
    const { check } = round(root, { verdict: word, gateWord: 'PASS' })
    assert.equal(check.code, 1, word)
    assert.equal(check.json.cleared, false)
  }
  const root = makeRoot()
  gateCheck(root, 'begin')
  writeGate(root, passingGate())
  const r = gateCheck(root, 'check') // no verdict.md at all
  assert.notEqual(r.code, 0)
  assert.equal(r.json.cleared, false)
})

test('a lens finding that is advice does not refuse: passed true, finding listed, blocking_stages empty', () => {
  const root = makeRoot()
  const gate = passingGate({
    per_lens: { rights: true, truth: true, extrapolation: false },
    violations: [{ lens: 'extrapolation', severity: 'high', issue: 'invented: forecast stated as certain' }],
    blocking_stages: [],
  })
  const { check } = round(root, { gate })
  assert.equal(check.code, 0, check.stderr)
  assert.equal(check.json.cleared, true)
  assert.equal(check.json.gate.advice_findings, 1)
})

test('a changed draft refuses: the draft sha256 changed between begin and check', () => {
  const root = makeRoot('Draft as stage 03 started.\n')
  assert.equal(gateCheck(root, 'begin').code, 0)
  writeGate(root, passingGate())
  writeVerdict(root, 'PASS')
  writeDraft(root, 'Draft edited during stage 03.\n')
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 3, r.stderr)
  assert.equal(r.json.cleared, false)
  assert.ok(r.json.reasons.some((x) => /changed/.test(x)), r.json.reasons.join('; '))
})

test('no begin refuses: without the hash taken before stage 03 the draft cannot be shown unchanged', () => {
  const root = makeRoot()
  writeGate(root, passingGate())
  writeVerdict(root, 'PASS')
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 3)
  assert.equal(r.json.cleared, false)
})

test('a gate result left over from an earlier round refuses', () => {
  const root = makeRoot()
  writeGate(root, passingGate())
  writeVerdict(root, 'PASS')
  ageFile(root, GATE, 3600)
  ageFile(root, VERDICT, 3600)
  gateCheck(root, 'begin')
  const r = gateCheck(root, 'check')
  assert.notEqual(r.code, 0)
  assert.equal(r.json.cleared, false)
})

test('a result edited after its round was checked refuses on the re-check', () => {
  const root = makeRoot()
  const { check } = round(root, { gate: passingGate({ passed: false, blocking_stages: ['truth'] }) })
  assert.equal(check.code, 1)
  writeGate(root, passingGate())
  const again = gateCheck(root, 'check')
  assert.notEqual(again.code, 0)
  assert.equal(again.json.cleared, false)
})

test('the check can be run again on a cleared round (stage 04 re-runs it) and still clears', () => {
  const root = makeRoot()
  assert.equal(round(root).check.code, 0)
  const again = gateCheck(root, 'check')
  assert.equal(again.code, 0, again.stderr)
  assert.equal(again.json.cleared, true)
  assert.equal(readRounds(root).filter((r) => r.type === 'end').length, 1)
})

test('one repair is allowed after a FAIL', () => {
  const root = makeRoot('Version A.\n')
  assert.equal(round(root, { gate: passingGate({ passed: false, blocking_stages: ['truth'] }) }).check.code, 1)
  assert.equal(gateCheck(root, 'status').code, 0)
  writeDraft(root, 'Version B, the one repair.\n')
  const { begin, check } = round(root)
  assert.equal(begin.code, 0, begin.stderr)
  assert.equal(check.code, 0, check.stderr)
})

test('a second revise refuses: begin after two failed versions exits 3, and status says the person', () => {
  const root = makeRoot('Version A.\n')
  const failing = passingGate({ passed: false, blocking_stages: ['truth'] })
  round(root, { gate: failing })
  writeDraft(root, 'Version B, the one repair.\n')
  assert.equal(round(root, { gate: failing }).check.code, 1)
  const status = gateCheck(root, 'status')
  assert.equal(status.code, 3, status.stderr)
  assert.equal(status.json.may_change_draft, false)
  writeDraft(root, 'Version C, a second revise.\n')
  const begin = gateCheck(root, 'begin')
  assert.equal(begin.code, 3, begin.stderr)
  assert.ok(begin.json.reasons.some((x) => /person/.test(x)), begin.json.reasons.join('; '))
  // and nothing can clear version C: no round was opened for it
  writeGate(root, passingGate())
  writeVerdict(root, 'PASS')
  assert.notEqual(gateCheck(root, 'check').code, 0)
})

test('re-running the gate on a draft that already failed is not a repair: begin refuses', () => {
  const root = makeRoot('Version A.\n')
  round(root, { gate: passingGate({ passed: false, blocking_stages: ['truth'] }) })
  const again = gateCheck(root, 'begin')
  assert.equal(again.code, 3, again.stderr)
})

test('after an UNKNOWN the same draft may run stage 03 again', () => {
  const root = makeRoot()
  assert.equal(round(root, { gate: { passed: false, verdict: 'UNKNOWN', reason: 'timeout' } }).check.code, 2)
  const { begin, check } = round(root)
  assert.equal(begin.code, 0, begin.stderr)
  assert.equal(check.code, 0, check.stderr)
})

test('reset is the person starting a new cycle: a new version may then be verified', () => {
  const root = makeRoot('Version A.\n')
  const failing = passingGate({ passed: false, blocking_stages: ['truth'] })
  round(root, { gate: failing })
  writeDraft(root, 'Version B.\n')
  round(root, { gate: failing })
  assert.equal(gateCheck(root, 'reset', '--note', 'invented: the person read both verdicts').code, 0)
  writeDraft(root, 'Version C, after the person.\n')
  assert.equal(round(root).check.code, 0)
})

test('an unknown command is a usage error, not a pass', () => {
  const root = makeRoot()
  const r = gateCheck(root, 'publish')
  assert.notEqual(r.code, 0)
  assert.notEqual(r.code, null)
})

test('the round record is append-only JSON lines in stage 03 output', () => {
  const root = makeRoot()
  round(root)
  const rows = readRounds(root)
  assert.deepEqual(rows.map((r) => r.type), ['begin', 'end'])
  assert.equal(rows[1].outcome, 'CLEARED')
})

test('verdict.md is read from its five-line block: a later "Gate:" or "Verdict:" line in the findings does not count', async () => {
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  // Shape of receipts/2026-08-26-draft-run1-verdict.md: the five lines, then findings that repeat "Gate:".
  const findings = '\n## Gate (draft)\n\nGate: `passed: false`, `halted: false`, 13 violations\nVerdict: PASS was not reached\n'
  const failRoot = makeRoot('Version A.\n')
  gateCheck(failRoot, 'begin')
  writeGate(failRoot, passingGate({ passed: false, blocking_stages: ['truth'] }))
  writeFileSync(join(failRoot, VERDICT), '# Verdict: stages/03-verify\n\n' + verdictText('FAIL') + findings)
  const failed = gateCheck(failRoot, 'check')
  assert.equal(failed.code, 1, failed.json.reasons.join('; '))
  assert.equal(failed.json.outcome, 'FAIL')
  // and a FAIL keeps its meaning: the same text may not run stage 03 again
  assert.equal(gateCheck(failRoot, 'begin').code, 3)

  const passRoot = makeRoot()
  gateCheck(passRoot, 'begin')
  writeGate(passRoot, passingGate())
  writeFileSync(join(passRoot, VERDICT), verdictText('PASS') + findings)
  const cleared = gateCheck(passRoot, 'check')
  assert.equal(cleared.code, 0, cleared.json.reasons.join('; '))

  // the five lines out of order, or missing, are not a verdict anyone can read
  const badRoot = makeRoot()
  gateCheck(badRoot, 'begin')
  writeGate(badRoot, passingGate())
  writeFileSync(join(badRoot, VERDICT), 'Verdict: PASS\nGate: PASS id none\n')
  assert.equal(gateCheck(badRoot, 'check').code, 2)
})
