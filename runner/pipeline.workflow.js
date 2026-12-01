/*
 * icm-gated-starter -- optional headless runner for Claude Code
 * ----------------------------------------------------------------------------
 * Runs stage 02 (draft) then stage 03 (verify) as one schema-checked agent each,
 * reading the stage CONTEXT.md files as the contract. Stops before stage 04:
 * publishing is the person's.
 *
 * Whether stage 04 is offered is decided by code, not by the verify agent's answer
 * (2026-12-01, V18): runner/gate-check.mjs reads stages/03-verify/output/gate.json,
 * verdict.md and the draft's sha256 itself. A workflow script cannot read files
 * (no require, process, fetch or import()), so a relay agent runs that command and
 * returns its exit status and stdout verbatim; the script then checks that the two
 * agree and that they name the round opened before the verify agent ran. Stage 04
 * step 1 runs the same command again, where the person can see its exit status.
 *
 * One repair, then the person: before the draft agent runs, `gate-check.mjs status`
 * says whether the draft may change. After a FAIL, one changed version may be
 * verified; after that the runner stops before stage 02 and names the person.
 *
 * RUN IT from a Claude Code session opened in this folder:
 *   Workflow({ scriptPath: "<this folder>/runner/pipeline.workflow.js",
 *              args: { root: "<absolute path to this folder>" } })
 *
 * The runner is a thin executor. The contract is the markdown.
 */

export const meta = {
  name: 'icm-gated-starter',
  description: 'Finish the draft (stage 02), then verify it (stage 03): gate, banned-claims grep, seeded mutant. Stops before publish.',
  phases: [
    { title: 'Draft', detail: 'stage 02: finish the draft from the brief' },
    { title: 'Verify', detail: 'stage 03: gate + grep + mutant; writes verdict.md' },
  ],
}

const ARGS = (typeof args === 'string') ? (() => { try { return JSON.parse(args) } catch (e) { return {} } })() : (args || {})
const ROOT = ARGS.root
if (!ROOT) throw new Error('args.root (absolute path to the kit folder) is required')

const DRAFT_SCHEMA = {
  type: 'object', required: ['file', 'sections', 'word_count', 'marker_removed', 'changes_to_prewritten'], additionalProperties: false,
  properties: {
    file: { type: 'string' },
    sections: { type: 'array', items: { type: 'string' } },
    word_count: { type: 'integer' },
    marker_removed: { type: 'boolean' },
    changes_to_prewritten: { type: 'array', items: { type: 'string' }, description: 'every sentence of the pre-written half you changed or removed, quoted before and after, with the brief row that made you do it; empty if you changed none' },
  },
}

const VERIFY_SCHEMA = {
  type: 'object',
  required: ['gate', 'gate_id', 'grep_hits', 'mutant_caught', 'facts_unsourced', 'verdict', 'findings'],
  additionalProperties: false,
  properties: {
    gate: { type: 'string', enum: ['PASS', 'FAIL', 'UNKNOWN'] },
    gate_id: { type: 'string', description: 'the id the gate returned, or "none"' },
    grep_hits: { type: 'integer' },
    mutant_caught: { type: 'boolean' },
    facts_unsourced: { type: 'integer' },
    verdict: { type: 'string', enum: ['PASS', 'FAIL', 'BLOCKED'] },
    findings: { type: 'array', items: { type: 'string' } },
  },
}

const GATE_CHECK = `${ROOT}/runner/gate-check.mjs`
const RELAY_SCHEMA = {
  type: 'object', required: ['command', 'exit_code', 'stdout'], additionalProperties: false,
  properties: {
    command: { type: 'string' },
    exit_code: { type: 'integer', description: 'the exit status the shell reported' },
    stdout: { type: 'string', description: 'standard output, verbatim (one JSON object)' },
  },
}

// Run one gate-check.mjs command through a relay agent. Returns { relay, out, consistent }:
// consistent only when stdout is the command's own JSON and its "exit" equals the relayed status.
async function gateCheck(cmd, phaseName) {
  const command = `node "${GATE_CHECK}" ${cmd} --root "${ROOT}"`
  const relay = await agent(
`Run exactly this one command with the Bash tool, once, and nothing else:

${command}

Return the command, its exit status as an integer, and its standard output copied verbatim (one JSON object).
Do not interpret the output, fix anything, retry, or run any other command. A non-zero exit status is a normal result: report it.`,
    { label: `gate-check ${cmd}`, phase: phaseName, schema: RELAY_SCHEMA, model: 'haiku', effort: 'low' })
  let out = null
  try { out = JSON.parse(String(relay && relay.stdout || '').trim()) } catch (e) { out = null }
  const consistent = Boolean(relay && out && typeof out === 'object' && out.command === cmd && out.exit === relay.exit_code)
  return { relay, out, consistent }
}

const reasonsOf = (r) => (r.consistent
  ? (r.out.reasons || [])
  : [`the relayed gate-check result could not be trusted (exit status ${r.relay ? r.relay.exit_code : 'none'}; stdout ${r.out ? 'disagrees with it' : 'is not its JSON'})`])

const gateRead = (r) => ({
  exit_code: r.relay ? r.relay.exit_code : null,
  consistent: r.consistent,
  outcome: r.out ? r.out.outcome || null : null,
  round: r.out ? r.out.round || null : null,
  draft_sha256: r.out ? r.out.draft_sha256 || null : null,
  advice_findings: r.out && r.out.gate ? r.out.gate.advice_findings : null,
  reasons: reasonsOf(r),
})

const PERSON = 'The person reads stages/03-verify/output/verdict.md and decides; `node runner/gate-check.mjs reset --note "<why>"` is the person\'s, and starts a new cycle.'

phase('Draft')
const status = await gateCheck('status', 'Draft')
if (!status.consistent || status.relay.exit_code !== 0 || status.out.may_change_draft !== true) {
  log(`Stopped before stage 02: ${reasonsOf(status).join('; ')}`)
  return { draft: null, verify: null, gate_read: gateRead(status), stage04_offered: false,
    next: `stopped before stage 02, no draft written: ${reasonsOf(status).join('; ')}. ${PERSON}` }
}

const draft = await agent(
`You are Stage 02 (Draft) of the icm-gated-starter pipeline.
Read ${ROOT}/CLAUDE.md, then ${ROOT}/CONTEXT.md, then ${ROOT}/stages/02-draft/CONTEXT.md, and follow its Process and Audit exactly.
Write the finished draft to ${ROOT}/stages/02-draft/output/draft.md. Touch no other file. Do not run the gate. Do not run gate-check.mjs; the runner does.
If you change or remove any sentence in the half that was already written, say so: quote it before and after and name the brief row. A fix nobody can see is a fix nobody can check.
Return file, sections (headings in order), word_count, marker_removed, changes_to_prewritten.`,
  { label: 'draft', phase: 'Draft', schema: DRAFT_SCHEMA })
if (!draft) throw new Error('draft stage returned nothing')
log(`Draft: ${draft.sections.length} sections, ${draft.word_count} words, ${(draft.changes_to_prewritten || []).length} change(s) to the pre-written half`)

phase('Verify')
const begin = await gateCheck('begin', 'Verify')
if (!begin.consistent || begin.relay.exit_code !== 0 || begin.out.ok !== true) {
  log(`Stage 03 round refused: ${reasonsOf(begin).join('; ')}`)
  return { draft, verify: null, gate_read: gateRead(begin), stage04_offered: false,
    next: `stage 03 did not run: ${reasonsOf(begin).join('; ')}. ${PERSON}` }
}

const verify = await agent(
`You are Stage 03 (Verify) of the icm-gated-starter pipeline. You did not write the draft; find what is wrong with it.
Read ${ROOT}/stages/03-verify/CONTEXT.md and run its Process and Audit exactly: gate (save the JSON), grep (record the count even when 0),
mutant (it MUST fail; if it passes, verdict is BLOCKED), facts (every fact traced to the brief), then write ${ROOT}/stages/03-verify/output/verdict.md
with the five lines. Do not edit the draft: the runner recorded its sha256 (round ${begin.out.round}), and a changed draft refuses the round.
The runner opened this round with gate-check.mjs begin and closes it with gate-check.mjs check after you; do not run gate-check.mjs.
A gate result you cannot read is UNKNOWN, never PASS.
Return gate, gate_id, grep_hits, mutant_caught, facts_unsourced, verdict, findings.`,
  { label: 'verify', phase: 'Verify', schema: VERIFY_SCHEMA })
if (!verify) throw new Error('verify stage returned nothing')
log(`Verify agent says: ${verify.verdict} (gate ${verify.gate} ${verify.gate_id}, grep ${verify.grep_hits}, mutant ${verify.mutant_caught ? 'caught' : 'MISSED'}). The code read decides.`)

// The one rule for offering stage 04 (V18): the code read cleared this round, on this draft.
const check = await gateCheck('check', 'Verify')
const refusals = [...reasonsOf(check)]
if (check.consistent) {
  if (check.relay.exit_code !== 0) refusals.push(`gate-check.mjs check exited ${check.relay.exit_code}`)
  if (check.out.cleared !== true || check.out.outcome !== 'CLEARED') refusals.push(`outcome ${check.out.outcome}`)
  if (check.out.round !== begin.out.round) refusals.push(`the check read round ${check.out.round}, not round ${begin.out.round} opened before the verify agent`)
  if (check.out.draft_sha256 !== begin.out.draft_sha256) refusals.push('the draft sha256 at check is not the one recorded at begin')
}
const offered = check.consistent && check.relay.exit_code === 0 && check.out.cleared === true &&
  check.out.outcome === 'CLEARED' && check.out.round === begin.out.round && check.out.draft_sha256 === begin.out.draft_sha256
if (!offered && verify.verdict === 'PASS') log(`The verify agent returned PASS; the code read did not clear it: ${refusals.join('; ')}`)

const allowed = (check.consistent && check.out.next_allowed) || {}
const after = check.consistent && check.out.outcome === 'FAIL' && allowed.repair === true
  ? 'One repair is left: run the runner again and stage 02 revises the lines the verdict names.'
  : check.consistent && check.out.outcome === 'UNKNOWN' && allowed.retry === true
    ? 'The same text may run stage 03 once more (UNKNOWN is a result nobody could read, not a FAIL): run stages/03-verify again. A rerun of this runner also runs stage 02, and any change to the draft uses the one repair.'
    : PERSON
return {
  draft, verify, gate_read: gateRead(check), stage04_offered: offered,
  next: offered
    ? `stages/04-live is yours: gate-check.mjs check exited 0 for round ${check.out.round} (draft sha256 ${check.out.draft_sha256}${check.out.gate && check.out.gate.advice_findings ? `; ${check.out.gate.advice_findings} advice finding(s), listed in the verdict` : ''}). Stage 04 step 1 runs the same check again; read its CONTEXT.md and decide`
    : `not publishable, stage 04 not offered: ${refusals.join('; ')}. Read stages/03-verify/output/verdict.md. ${after}`,
}
