// V18 review fixes (2026-12-01): findings of the independent Opus review of f88d6b8, each reproduced
// by a verifier. Each test below fails against f88d6b8 unless it is marked "guard".

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  makeRoot, writeDraft, writeGate, writeVerdict, passingGate, gateCheck, round, runWorkflow,
  fakeDraft, fakeVerify, VERDICT,
} from './helpers.mjs'

const failing = passingGate({ passed: false, blocking_stages: ['truth'] })

function verdictLines({ gate = 'PASS', grep = '0 hits', mutant = 'caught', facts = 'all sourced', verdict = 'PASS' } = {}) {
  return `Gate: ${gate} id none\nGrep: ${grep}\nMutant: ${mutant}\nFacts: ${facts}\nVerdict: ${verdict}\n`
}

test('a definite gate FAIL marks the version failed even when the round also had an UNKNOWN reason', () => {
  const root = makeRoot('Version A.\n')
  gateCheck(root, 'begin')
  writeGate(root, failing)
  writeFileSync(join(root, VERDICT), 'Gate: FAIL\n') // no five-line block: an UNKNOWN reason too
  assert.notEqual(gateCheck(root, 'check').code, 0)
  const again = gateCheck(root, 'begin')
  assert.equal(again.code, 3, 'the same text that the gate failed may not run stage 03 again')
})

test('a definite gate FAIL marks the version failed even when the draft was touched during the round', () => {
  const root = makeRoot('Version A.\n')
  gateCheck(root, 'begin')
  writeGate(root, failing)
  writeVerdict(root, 'FAIL')
  writeDraft(root, 'Version A, touched.\n')
  assert.equal(gateCheck(root, 'check').code, 3)
  writeDraft(root, 'Version A.\n')
  assert.equal(gateCheck(root, 'begin').code, 3, 'reverting to the failed text is not a new round')
})

test('a lens_errors entry on an advice stage (relevance, consciousScan) is not UNKNOWN: lens-kit passes it', () => {
  for (const stage of ['relevance', 'consciousScan']) {
    const root = makeRoot()
    const { check } = round(root, { gate: passingGate({ lens_errors: [stage] }) })
    assert.equal(check.code, 0, `${stage}: ${check.json.reasons.join('; ')}`)
  }
})

test('a halted gate that lens-kit reports as UNKNOWN (PII pre-pass, Rights as advice) is UNKNOWN, not FAIL', () => {
  const root = makeRoot()
  const { check } = round(root, {
    gate: { passed: false, halted: true, halt_reason: 'invented secret', blocking_stages: ['pii_prepass'], lens_errors: ['pii_prepass'] },
    verdict: 'BLOCKED',
  })
  assert.equal(check.code, 2, check.json.reasons.join('; '))
  assert.equal(check.json.outcome, 'UNKNOWN')
})

test('a halted gate with Rights blocking stays a definite FAIL (guard)', () => {
  const root = makeRoot()
  const { check } = round(root, {
    gate: { passed: false, halted: true, halt_reason: 'x', blocking_stages: ['rights', 'truth'], lens_errors: ['truth'] },
    verdict: 'FAIL',
  })
  assert.equal(check.code, 1)
  assert.equal(check.json.outcome, 'FAIL')
})

test('BLOCKED goes to the person: no repair is offered, begin and status refuse until reset', () => {
  const root = makeRoot('Version A.\n')
  const { check } = round(root, { verdict: 'BLOCKED', gateWord: 'PASS' })
  assert.notEqual(check.code, 0)
  assert.equal(check.json.outcome, 'BLOCKED')
  assert.equal(gateCheck(root, 'status').code, 3)
  writeDraft(root, 'Version B.\n')
  assert.equal(gateCheck(root, 'begin').code, 3)
  gateCheck(root, 'reset', '--note', 'invented: the person fixed the gate')
  assert.equal(gateCheck(root, 'begin').code, 0)
})

test('the five lines are all read: grep hits, a missed mutant or unsourced facts refuse beside Verdict: PASS', () => {
  for (const [field, value] of [['grep', '3 hits'], ['mutant', 'MISSED'], ['facts', '2 unsourced']]) {
    const root = makeRoot()
    gateCheck(root, 'begin')
    writeGate(root, passingGate())
    writeFileSync(join(root, VERDICT), verdictLines({ [field]: value }))
    const r = gateCheck(root, 'check')
    assert.notEqual(r.code, 0, `${field}: ${value}`)
    assert.equal(r.json.cleared, false)
  }
})

test('a verdict whose Gate line says UNKNOWN beside a passing gate.json refuses (guard)', () => {
  const root = makeRoot()
  gateCheck(root, 'begin')
  writeGate(root, passingGate())
  writeFileSync(join(root, VERDICT), verdictLines({ gate: 'UNKNOWN' }))
  assert.notEqual(gateCheck(root, 'check').code, 0)
})

test('an UNKNOWN may be retried once on the same text; a second UNKNOWN goes to the person', () => {
  const root = makeRoot()
  const unknown = { passed: false, halted: false, verdict: 'UNKNOWN', reason: 'invented timeout' }
  assert.equal(round(root, { gate: unknown, verdict: 'BLOCKED' }).check.code, 2)
  assert.equal(round(root, { gate: unknown, verdict: 'BLOCKED' }).check.code, 2)
  const third = gateCheck(root, 'begin')
  assert.equal(third.code, 3, 'a third round on the same text is refused')
})

test('the gate\'s verdict field alone makes UNKNOWN: passed true, halted false, verdict "UNKNOWN" (guard)', () => {
  const root = makeRoot()
  const { check } = round(root, { gate: passingGate({ verdict: 'UNKNOWN', reason: 'x' }) })
  assert.equal(check.code, 2)
})

test('check says what is allowed next: a repair after the first FAIL, none after the second', () => {
  const root = makeRoot('Version A.\n')
  const first = round(root, { gate: failing, verdict: 'FAIL' }).check
  assert.equal(first.json.next_allowed.repair, true)
  writeDraft(root, 'Version B.\n')
  const second = round(root, { gate: failing, verdict: 'FAIL' }).check
  assert.equal(second.json.next_allowed.repair, false)
})

test('a reopened begin reports repairs_used and max_repairs like a new one', () => {
  const root = makeRoot()
  gateCheck(root, 'begin')
  const again = gateCheck(root, 'begin')
  assert.equal(again.json.reopened, true)
  assert.equal(again.json.repairs_used, 0)
  assert.equal(again.json.max_repairs, 1)
})

test('runner: after a FAIL on a reopened round, next offers the one repair, not the person', async () => {
  const root = makeRoot('Half written.\n')
  writeDraft(root, 'Finished draft.\n')
  gateCheck(root, 'begin') // an earlier run stopped after begin
  const { result } = await runWorkflow(root, {
    draft: () => ({ file: 'd', sections: [], word_count: 2, marker_removed: true, changes_to_prewritten: [] }),
    verify: fakeVerify(root, { gate: failing, verdict: 'FAIL' }),
  })
  assert.equal(result.stage04_offered, false)
  assert.match(result.next, /One repair is left/)
})

const relayFrom = (root, edit) => (cmd) => {
  const r = gateCheck(root, cmd)
  const out = edit(cmd, r.json)
  return { command: `node gate-check.mjs ${cmd}`, exit_code: out.exit, stdout: JSON.stringify(out) }
}

test('runner guard: a consistent relay whose check names another round does not open stage 04', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root),
    relay: relayFrom(root, (cmd, o) => (cmd === 'check' ? { ...o, round: o.round + 1 } : o)),
  })
  assert.equal(result.stage04_offered, false, result.next)
})

test('runner guard: a consistent relay whose check names another draft sha256 does not open stage 04', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root),
    relay: relayFrom(root, (cmd, o) => (cmd === 'check' ? { ...o, draft_sha256: 'f'.repeat(64) } : o)),
  })
  assert.equal(result.stage04_offered, false, result.next)
})

test('runner guard: a relay whose exit status disagrees with a clearing stdout does not open stage 04', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root),
    relay: (cmd) => {
      const r = gateCheck(root, cmd)
      return { command: `node gate-check.mjs ${cmd}`, exit_code: cmd === 'check' ? 2 : r.code, stdout: r.stdout }
    },
  })
  assert.equal(result.stage04_offered, false, result.next)
})
