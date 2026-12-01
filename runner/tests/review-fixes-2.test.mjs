// V18 second review (2026-12-01): findings of the second independent Opus review of 148155f, each
// reproduced by a verifier. Each test fails against 148155f unless it is marked "guard".

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  makeRoot, writeDraft, writeGate, writeVerdict, passingGate, gateCheck, round, runWorkflow, fakeVerify,
  ageFile, readRounds, GATE, VERDICT,
} from './helpers.mjs'

const failing = passingGate({ passed: false, blocking_stages: ['truth'] })
const unknown = { passed: false, halted: false, verdict: 'UNKNOWN', reason: 'invented timeout' }

test('a gate file left over from an earlier round does not mark the new version failed', () => {
  const root = makeRoot('Version A.\n')
  round(root, { gate: failing, verdict: 'FAIL' })
  writeDraft(root, 'Version B.\n')
  assert.equal(gateCheck(root, 'begin').code, 0)
  ageFile(root, GATE, 3600)
  ageFile(root, VERDICT, 3600) // the verify agent wrote nothing for B
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 3)
  const end = readRounds(root).filter((x) => x.type === 'end').pop()
  assert.equal(end.version_failed, false, 'B was never judged: the stale files must not mark it failed')
  // B's round is the cycle's second that did not clear, so the next step is the person's, for that reason
  const again = gateCheck(root, 'begin')
  assert.equal(again.code, 3)
  assert.ok(!again.json.reasons.some((x) => /already failed/.test(x)), again.json.reasons.join('; '))
})

test('a verdict left over from a BLOCKED round does not block the new cycle', () => {
  const root = makeRoot('Version A.\n')
  gateCheck(root, 'begin')
  writeGate(root, passingGate())
  writeFileSync(join(root, VERDICT), 'Gate: PASS id none\nGrep: 0 hits\nMutant: MISSED\nFacts: all sourced\nVerdict: BLOCKED\n')
  assert.equal(gateCheck(root, 'check').json.outcome, 'BLOCKED')
  gateCheck(root, 'reset', '--note', 'invented: the person fixed the gate')
  assert.equal(gateCheck(root, 'begin').code, 0)
  writeGate(root, passingGate())
  ageFile(root, VERDICT, 3600) // not rewritten this round
  assert.equal(gateCheck(root, 'check').code, 3)
  assert.equal(gateCheck(root, 'status').code, 0, 'the stale BLOCKED verdict must not block the new cycle')
})

test('a round opened but never checked does not spend the one repair', () => {
  const root = makeRoot('Version A.\n')
  gateCheck(root, 'begin') // the run stopped before check
  writeDraft(root, 'Version B.\n')
  assert.equal(gateCheck(root, 'begin').code, 0)
  writeGate(root, failing)
  writeVerdict(root, 'FAIL')
  const r = gateCheck(root, 'check')
  assert.equal(r.code, 1)
  assert.equal(r.json.next_allowed.repair, true, 'the first FAIL of the cycle gets its repair')
})

test('a second UNKNOWN goes to the person: status refuses and a changed draft cannot begin', () => {
  const root = makeRoot('Version A.\n')
  assert.equal(round(root, { gate: unknown, verdict: 'BLOCKED' }).check.code, 2)
  const second = round(root, { gate: unknown, verdict: 'BLOCKED' }).check
  assert.equal(second.code, 2)
  assert.deepEqual(second.json.next_allowed, { repair: false, retry: false })
  assert.equal(gateCheck(root, 'status').code, 3)
  writeDraft(root, 'Version B.\n')
  assert.equal(gateCheck(root, 'begin').code, 3)
})

test('two rounds that do not clear end the cycle, in any order (FAIL then UNKNOWN)', () => {
  const root = makeRoot('Version A.\n')
  round(root, { gate: failing, verdict: 'FAIL' })
  writeDraft(root, 'Version B.\n')
  assert.equal(round(root, { gate: unknown, verdict: 'BLOCKED' }).check.code, 2)
  assert.equal(gateCheck(root, 'begin').code, 3, 'no retry of B after the cycle\'s second round')
})

test('a cleared round whose gate.json is rewritten afterwards is refused on the re-check (exit 3) (guard)', () => {
  const root = makeRoot()
  assert.equal(round(root).check.code, 0)
  writeGate(root, passingGate({ violations: [{ lens: 'truth', severity: 'low', issue: 'rewritten' }] }))
  const again = gateCheck(root, 'check')
  assert.equal(again.code, 3, again.json.reasons.join('; '))
  assert.equal(again.json.outcome, 'REFUSED')
})

test('runner: a failed version with an UNKNOWN outcome is offered the repair that check allows', async () => {
  const root = makeRoot('Finished draft.\n')
  const { result } = await runWorkflow(root, {
    draft: () => ({ file: 'd', sections: [], word_count: 2, marker_removed: true, changes_to_prewritten: [] }),
    // the gate failed the text, but the verdict file has no five-line block: outcome UNKNOWN, version failed
    verify: () => {
      writeGate(root, failing)
      writeFileSync(join(root, VERDICT), 'Gate: FAIL\n')
      return { gate: 'FAIL', gate_id: 'none', grep_hits: 0, mutant_caught: true, facts_unsourced: 0, verdict: 'FAIL', findings: [] }
    },
  })
  assert.equal(result.stage04_offered, false)
  assert.match(result.next, /One repair is left/)
})
