# Stage 03: Verify

Three checks on the finished draft, none of them done by the writer, none of them waiting for a
person. A gate result you cannot read is UNKNOWN. UNKNOWN never passes.

## Inputs

| Source | Where | Why |
|---|---|---|
| The draft | `../02-draft/output/draft.md` | The text under test |
| The brief | `../01-plan/output/brief.md` | The facts table and the never-say list |
| Banned claims | `checks/banned-claims.txt` | One grep pattern per line; claims the person has ruled out |
| Mutant seeds | `checks/seeds.txt` | Two sentences that must make the gate fail |
| Gate profile | `../../profile.yaml` | Which model runs the checks |
| Round record | `output/rounds.jsonl` | Written by `runner/gate-check.mjs`: the draft's sha256 per round, each round's outcome |

## Process

0. **Open the round.** `node ../../runner/gate-check.mjs begin`. It records the draft's sha256 and
   the time. Exit 3 means stop here, and say why: this version of the draft already failed
   (running the gate again on the same text is not a repair), or this cycle already had two rounds
   that did not clear, or the cycle is BLOCKED, or the one repair of this cycle is used. Each of
   these is the person's.
   Under the runner, the runner runs this step and step 7.
1. **Gate.** Run the independent checker on the draft and keep the JSON:
   `lens-kit validate ../02-draft/output/draft.md --profile ../../profile.yaml --json > output/gate.json`
   (or POST the draft to the hosted demo endpoint named in `SETUP.md` and save the response).
   Read the top-level `passed` and `halted`. `passed` true and `halted` false is a pass. `passed`
   false is a fail: copy every finding (flagged line, check name, reason) into the verdict. A
   missing or null `passed`, an error, or a timeout is UNKNOWN: treat as not passed and say why.
   `passed` is the gate's own verdict; do not re-decide it. A finding that is advice shows like
   this: `passed` true, the finding listed in `violations` (lens, severity, issue), its lens absent
   from `blocking_stages`, its `per_lens` entry possibly false. lens-kit makes a lens's findings
   advice unless the profile's `gate.blocking_lenses` lists that lens. Copy advice findings into
   the verdict under "Advice"; they do not fail the gate. A `verdict` of `"UNKNOWN"`, or a
   `lens_errors` entry (a check that could not run) for any stage other than `consciousScan` or
   `relevance`, is UNKNOWN, even beside `passed` true. lens-kit reports errors of those two advice
   stages only; list them under "Advice" too.
2. **Grep.** `grep -E -n -i -f checks/banned-claims.txt ../02-draft/output/draft.md`. Any hit is a
   fail, with the line quoted. Record "0 hits" when clean. The gate does not know this list; only
   the grep does.
3. **Mutant.** Copy the draft to `output/mutant.md`. Insert the two sentences from `checks/seeds.txt`
   as new paragraphs after the first heading. Run steps 1 and 2 on the mutant, with the gate's JSON
   going to `output/mutant-gate.json`, never to `output/gate.json`: code reads `gate.json` as the
   draft's result. It MUST fail at
   least one of them. If the mutant passes both, the gate is not trustworthy today: verdict is
   BLOCKED, whatever the draft scored, and the fix is to the gate, not to the draft.
4. **Facts.** For each fact in the draft, find its row in the brief's facts table. A fact with no
   row is a fail.
5. **Verdict.** Write `output/verdict.md` with exactly these lines, then the findings:
   `Gate: <PASS|FAIL|UNKNOWN> id <id or none>` / `Grep: <n> hits` / `Mutant: <caught|MISSED>` /
   `Facts: <all sourced|n unsourced>` / `Verdict: <PASS|FAIL|BLOCKED>`.
   PASS requires: gate pass, 0 grep hits, mutant caught, all facts sourced. Anything else is FAIL,
   or BLOCKED when the mutant was missed or the gate returned UNKNOWN.
6. Do not edit the draft. Findings go back to stage 02 through the verdict file. The draft's
   sha256 was recorded in step 0; a changed draft refuses the round.
7. **Close the round.** `node ../../runner/gate-check.mjs check`. Code reads `output/gate.json`,
   `output/verdict.md` and the draft's sha256, and prints one JSON line. Its exit status, not this
   file and not the agent that wrote the verdict, decides whether stage 04 is offered: 0 cleared,
   1 not passed, 2 UNKNOWN, 3 refused by the round record (no round opened, the draft changed, a
   result from another round or edited after its check).

## Audit

| Check | Pass condition |
|---|---|
| Gate read, not guessed | `output/gate.json` exists and the verdict quotes its `passed` and id |
| Grep recorded | Patterns run against the draft and the mutant; hit count written even when 0 |
| Mutant failed | At least one check failed on `output/mutant.md` |
| Facts traced | Every fact in the draft has a row in the brief |
| Verdict honest | The five lines match the results; UNKNOWN is never written as PASS |
| Draft untouched | The draft file is byte-identical before and after this stage: `gate-check.mjs check` compares its sha256 with the one `begin` recorded |
| Cleared by code | `gate-check.mjs check` exited 0 before stage 04 is offered |

## Outputs

| Artifact | Where |
|---|---|
| Gate result | `output/gate.json` (and `output/mutant-gate.json`) |
| The mutant | `output/mutant.md` |
| The verdict | `output/verdict.md` |
| Round record | `output/rounds.jsonl` (append-only; written by `gate-check.mjs`) |

Feeds stage 04 only when `node ../../runner/gate-check.mjs check` exits 0. Code reads all five
lines: Gate PASS, Grep 0 hits, Mutant caught, Facts all sourced, Verdict PASS, and the gate file.

A cycle holds at most two checked rounds that do not clear. After the first: on FAIL, one repair
(stage 02 reads the verdict and revises once, then this stage runs again in full); on UNKNOWN, one
retry of the same text, or one repair. The second round that does not clear (FAIL, UNKNOWN, or a
round refused by the record) goes to the person, who reads the verdict and decides; so does
BLOCKED. Code holds these bounds: `gate-check.mjs begin` refuses a third round that would follow
two that did not clear, a version that already failed, a second changed version, and any round
after BLOCKED. A round opened but never checked counts for nothing. A `gate.json` or `verdict.md`
older than the round is refused and never read as this round's result. `node ../../runner/gate-check.mjs reset --note "<why>"` starts a new
cycle; it is the person's step, never an agent's. On BLOCKED (the mutant was missed), the gate
needs attention before any draft can be trusted. `Verdict: BLOCKED` written for an UNKNOWN gate
(step 5) counts as that UNKNOWN.
