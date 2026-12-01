// V18 (2026-12-01): the runner offers stage 04 only on the code read (runner/gate-check.mjs check),
// never on the verify agent's returned verdict. Every fake verify agent below returns verdict PASS.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeRoot, writeDraft, passingGate, round, runWorkflow, fakeDraft, fakeVerify,
} from './helpers.mjs'

const offers04 = (result) => result.stage04_offered === true && /04-live/.test(result.next)

test('runner: a clean run offers stage 04, on the code read', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root),
  })
  assert.equal(result.stage04_offered, true, result.next)
  assert.ok(offers04(result))
  assert.equal(result.gate_read.exit_code, 0)
})

test('runner: verify says PASS but no gate file was written: stage 04 is not offered', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root, { writeFiles: false }),
  })
  assert.equal(result.stage04_offered, false, result.next)
  assert.ok(!/04-live is yours/.test(result.next), result.next)
})

test('runner: verify says PASS but the gate halted: stage 04 is not offered', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root, { gate: passingGate({ halted: true, halt_reason: 'invented' }) }),
  })
  assert.equal(result.stage04_offered, false, result.next)
})

test('runner: verify says PASS but the gate is UNKNOWN: stage 04 is not offered', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root, { gate: { passed: false, verdict: 'UNKNOWN', reason: 'invented timeout' } }),
  })
  assert.equal(result.stage04_offered, false, result.next)
})

test('runner: the verify agent changed the draft: stage 04 is not offered', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root, { editDraft: 'Finished draft, quietly improved by the verifier.\n' }),
  })
  assert.equal(result.stage04_offered, false, result.next)
})

test('runner: a second revise refuses: the draft agent is not called and the person is named', async () => {
  const root = makeRoot('Version A.\n')
  const failing = passingGate({ passed: false, blocking_stages: ['truth'] })
  round(root, { gate: failing, verdict: 'FAIL' })
  writeDraft(root, 'Version B, the one repair.\n')
  round(root, { gate: failing, verdict: 'FAIL' })
  const { result, calls } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Version C.\n'),
    verify: fakeVerify(root),
  })
  assert.equal(result.stage04_offered, false, result.next)
  assert.ok(!calls.some((c) => c.label === 'draft'), 'the draft agent must not run a second revise')
  assert.ok(!calls.some((c) => c.label === 'verify'), 'the verify agent must not run')
  assert.match(result.next, /person/)
})

test('runner: a relay that reports exit 0 over a refusing stdout does not offer stage 04', async () => {
  const root = makeRoot('Half written.\n')
  const { result } = await runWorkflow(root, {
    draft: fakeDraft(root, 'Finished draft.\n'),
    verify: fakeVerify(root, { writeFiles: false }),
    relay: (cmd) => ({
      command: `node gate-check.mjs ${cmd}`,
      exit_code: 0,
      stdout: cmd === 'check'
        ? JSON.stringify({ command: 'check', cleared: false, outcome: 'UNKNOWN', exit: 2, reasons: ['x'] })
        : JSON.stringify({ command: cmd, ok: true, exit: 0, may_change_draft: true, round: 1, draft_sha256: 'a'.repeat(64) }),
    }),
  })
  assert.equal(result.stage04_offered, false, result.next)
})
