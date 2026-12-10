# Repository agent instructions

These instructions apply to the entire repository and are the canonical project instructions for
coding agents. Every rule here is binding regardless of which AI tool is reading it.

`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/`, `.windsurf/rules/`
and `.clinerules/` are thin pointers back to this file. They restate no rules, deliberately: a
stale copy is worse than no copy, because an agent cannot tell which one is current. **Edit this
file, not those.**

## What this repository is

coi-baseline: Baseline group repository for the confluence-import live acceptance runs; each run copies it as its first commit.

## Git and review discipline

- `main` is protected. Every change reaches it through a pull request that has a code owner's
  approval (see `.github/CODEOWNERS`).
- Do not bypass required review or CI, and do not push directly to `main`.
- Preserve unrelated user changes. Keep commits and pull requests focused.
- Do not commit secrets.
- Do not delete remote branches unless explicitly requested.
- Inspect the staged diff before committing and before pushing.

## Detailed implementation plans

A superpowers plan (`docs/superpowers/plans/<slug>/`) is deliberately code-free — it is input for
spec-driven development, not something an execution agent can run directly. Once a superpowers plan
for a feature area exists, the next step is to generate its matching detailed implementation plan
under `docs/detailed-implementations/<slug>/`, using the same date-prefixed slug as the superpowers
plan it expands.

Use a prompt along these lines to generate it:

```
from superpowers create implementation plans in docs/detailed-implementations detailed enough to be processed by opencode + superpowers + qwen3.6 27b q6. include code fragments and domain entity detail as needed. each task must end with a commit and push.
```

- The detailed plan must be self-sufficient for a small local model (opencode + superpowers +
  qwen3.6 27b q6) to execute without re-deriving design decisions already made in the superpowers
  plan or the spec.
- Split the document into numbered tasks (`### Task N: <name>`), continuing the numbering already
  used across `docs/detailed-implementations/<slug>/`'s other files rather than restarting at 1.
  Each task is TDD-shaped and must contain, in this order:
  1. `**Files:**` — every file the task creates or touches, marked `Create:`, `Modify:`, or
     `Test:`, with full repo-relative paths.
  2. `**Interfaces:**` — what the task consumes from earlier tasks and what it produces (namespace
     plus public surface), as a code fragment in the project's language (C# for .NET) with
     member-level comments rather than prose. This is the "domain entity detail" a downstream task,
     and a smaller model, reads instead of re-deriving it from the spec.
  3. `- [ ] **Step 1: Write the failing test**` — a complete test file, not a sketch, using the
     project's real test framework and fixtures.
  4. Further numbered `- [ ]` steps implementing the production code to make that test pass, plus
     any additional tests the task needs.
  5. A final `- [ ] **Step N: Commit and push**` step with the literal shell commands:
     ```
     git add -A
     git commit -m "<type>(<scope>): <summary>"
     git push
     ```

  One commit per task — never batch multiple tasks into one commit, and never end a task without
  this step.
- Each detailed-implementation file opens with a one-line title (`# NN — <area> (Tasks X–Y)`), a
  `[← Overview](00-overview.md) · [Ontology](../../ontology.md)` link line, and a short paragraph
  giving the task range's scope and its position in the layering (domain / application /
  infrastructure / API / web) — mirror the existing files' framing rather than inventing new
  section furniture.
- Domain terminology must still follow the [Ontology protocol](#ontology-protocol) below — detailed
  plans are exactly the kind of plan doc that protocol covers.

## Feature lifecycle

Features in this repository follow the persona workflow: product owner, analyst, architect, developer (plan, then build) and user. Each role is a phase with its own artefact under `docs/features/<slug>/`, its own GitHub sub-issue and its own reviewed pull request. Start, check or resume a feature with the `feature` skill. Each role has its own `feature-<role>` skill.

- **The order of the phases is enforced.** Each persona skill checks the gate before doing any work, and the required `feature-gate` check fails a phase pull request whose earlier phases are not done.
- **The only bypass is the `gate-override` label** on the pull request, with the reason given in its Narrative sections. The admin override for merging is separate, and it does not open a gate.
- **Every handoff is a checkpoint.** The skill stops and suggests a break. Do not start the next phase in the same session without one.
- **Park side issues** with the `feature-park` skill rather than working on them.
- **Artefacts are generated.** Review feedback and pushback are applied by re-running the role's skill, never by changing files directly.

## Project Narrative

This repository uses [Project Narrative](https://github.com/jamiemitchellconsultants/Narrative) to
maintain a deterministic, review-first decision history.

- `Narrative.md` is **generated and never hand-edited**. To change its wording, edit the fragment
  under `narrative/entries/` and run `narrative compile`.
- A decision-bearing pull request needs **both** the `narrative-required` label **and** three body
  headings, spelled exactly as `.github/pull_request_template.md` spells them:
  - `## Narrative Context`
  - `## Narrative Decision`
  - `## Narrative Consequences`
- The maintenance workflow fires on the **merge event only**. A missing label makes it exit
  silently; missing sections with the label present make it fail visibly. **Neither is repairable
  after merge** — labelling a merged pull request does nothing, and a missed entry has to be
  written by hand as a fragment.
- **Supplying a pull-request body replaces the repository template wholesale.** If you pass a body
  to `gh pr create`, carry the three sections in it yourself. This is the single most common way an
  installation decays: the template documents the rule, and the agent never reads it because the
  supplied body replaced it.
- A narrative-only pull request — one that fixes or maintains the narrative itself — carries no
  label, or it would recursively generate an entry about maintaining the narrative.
- An accepted entry is never rewritten to read as though a later, better framing had been there all
  along. A reversal is a new entry of kind `correction` citing the original by slug; otherwise the
  record loses the evidence that the framing ever needed correcting.

Apply the label when a pull request makes a meaningful product, architecture, governance,
operational, correction, or experimental decision. Leave it off for mechanical changes that do not
alter project intent.

## AI fingerprint protocol

Every pull request body must carry an `AI-Fingerprint:` footer line proving it was produced by
following this protocol rather than typed by hand — it isn't cryptographically secure and isn't
meant to resist a determined forger; it only has to be tedious enough that nobody bothers computing
it manually.

- Before running `gh pr create` (or updating an open PR's body after pushing new commits), compute:
  ```
  MERGE_BASE=$(git merge-base origin/main HEAD)
  git diff "$MERGE_BASE" HEAD | sha256sum | cut -c1-12
  ```
  and add this exact footer line to the PR body:
  ```
  AI-Fingerprint: sha256:<the 12 hex characters from above>
  ```
- The hash is stable while `origin/main` advances (the merge-base doesn't move unless this branch
  is itself rebased), but changes with every commit pushed to the branch — recompute and update the
  PR body's footer line after any push that changes `HEAD`, or the `ai-fingerprint` check will fail
  on the stale hash. On macOS without `sha256sum`, use `shasum -a 256` in its place.
- `.github/workflows/ai-fingerprint.yml` recomputes the same hash from
  `merge-base(base, head)..head` on every `pull_request` event and compares it against the body's
  `AI-Fingerprint:` line. A missing or mismatched fingerprint is a **failing** check.
- There is no author exemption. A human committing directly is expected to run the same two
  commands. An administrator can bypass a red check, since `enforce_admins` is off.
- Supplying a pull-request body replaces the repository template wholesale (same rule as the
  Narrative sections above) — if you pass a body, carry the `AI-Fingerprint:` footer in it yourself.
- A narrative proposal pull request (branch `automation/narrative-pr-<number>`, opened by
  `github-actions[bot]`) is exempt: the Narrative action writes its body, and the check skips it.

<!-- ontology-protocol:start -->
## Ontology protocol

The application ontology's source is `docs/ontology.ttl`. [`docs/ontology.md`](docs/ontology.md)
is generated from it and must never be hand-edited — read it for reference, but make every change
in `docs/ontology.ttl` and run `node scripts/build-ontology.mjs` to regenerate
`docs/ontology.md`. It is the canonical source for all domain terminology. Code, specs and plan
documents must match the ontology — not the other way around.

### Before writing anything that touches domain concepts

1. Read `docs/ontology.md` in full.
2. Use the exact names defined there. Do not invent synonyms, abbreviations, or alternative
   spellings.
3. If a concept you need is not in the ontology, define it in `docs/ontology.ttl` first, run
   `node scripts/build-ontology.mjs`, then write the code.

### Before local validation and commit

1. Stage only the files intended for the proposed commit.
2. Review the staged file list and cached diff with `git diff --cached --name-only` and
   `git diff --cached` before validation.
3. Run `node scripts/build-ontology.mjs` after editing `docs/ontology.ttl`, so
   `docs/ontology.md` reflects it before you stage either file.
4. Run `node scripts/check-ontology-terms.mjs` after the intended files are staged and reviewed,
   but before creating the commit.
5. Stage newly created Markdown intended for the commit — the checker discovers Git-tracked
   Markdown with `git ls-files "*.md"` and does not see an untracked file.
6. Staging is not committing: files can still be corrected or unstaged before the commit is made.
7. Do not stage unrelated untracked or working files merely to expose them to validation.
8. CI remains the independent validation of the committed state.

### Checking text that is not a tracked file

A drafted pull-request body is Markdown that no tracked file contains, so the checker cannot see
it — and a bare backticked term sitting only in a PR description passes silently. Save the drafted
body to a scratch file and lint it explicitly:

```bash
node scripts/check-ontology-terms.mjs --also /path/to/drafted-body.md
```

### After completing any task that touches domain objects

1. Update `docs/ontology.ttl` — add, rename, or remove entities, value objects, events, enums,
   relationships, or invariants as needed.
2. Run `node scripts/build-ontology.mjs` to regenerate `docs/ontology.md` from it.
3. Include both files in the same commit as the code change.

### Enforcement

`scripts/build-ontology.mjs --check` and `scripts/check-ontology-terms.mjs` both run on every pull
request and every push to the default branch, via `.github/workflows/ontology-lint.yml`. The first
fails the build if `docs/ontology.md` does not match what `docs/ontology.ttl` would generate —
catching a forgotten `node scripts/build-ontology.mjs` before the second check even runs. The
second fails the build if any Markdown file uses a backticked PascalCase term not defined in the
ontology, or — where the ontology names External Systems — paraphrases one instead of naming it.

If the term check flags your term, there are exactly three correct responses:

1. Use the canonical name.
2. Add the concept to `docs/ontology.ttl` first, regenerate, then use it.
3. Only for a genuinely non-domain term — a framework type, an interface name, a config key — add
   it to `allowlist` in `ontology.config.json` **with a written reason**. An entry without a reason
   is rejected by the checker.

Reaching for option 3 by default is how this control decays. Prefer 1 and 2.
<!-- ontology-protocol:end -->

<!-- source-graph-protocol:start -->
## Source graph protocol

Before a task, read the ontology and the generated current-state Markdown at `sourceGraph.markdownPath` (default `docs/source-knowledge-graph/README.md`), then run `node scripts/query-source-graph.mjs search <term>`; use `neighbors` and `path` as needed. The graph lives under `docs/source-knowledge-graph`. Follow a readable claim's evidence link to assess its accuracy; use its Turtle source link for exact graph detail. Structural checks do not judge the claim's truth.

When citing a relationship, name its assertion, direct or inferred basis, source path, lines and revision from the reader. A graph-only citation is not grounded. Call an inferred relationship tentative and say it is an inference. When the reader finds nothing, report the coverage it prints; never say the relationship does not exist. When it prints `STALE`, check current source before presenting the relationship as current, or say it is unverified.

When a graph assertion or selected document conflicts with the ontology, name the conflict and use the ontology term; do not rewrite the evidence.

### Naming code

Before you name a new function, class, component or file for a concept, read the ontology and run `node scripts/query-source-graph.mjs concept <Term>` for that concept, or `search` when you do not yet know the term. Use the ontology's exact name as the name or as its distinguishing part, for example the term followed by a role such as Service or Repository. Where the graph already holds a `kit:source-symbol` or `kit:component` node that implements the same concept, follow its naming and say in your reply which node you matched. If the concept is in neither the ontology nor the graph, add it to the ontology first, as the ontology protocol requires, and only then name the code; never link new code to an approximate existing concept. If a graph label or an existing name conflicts with the ontology, use the ontology term for the new code, name the conflict in your reply and in the pull request body, and rename existing code or graph entries only when the task asks for it.

### Recording what you build

When you implement a type, function or component that realises an ontology concept, record it in the graph in the same change: a node for the source element, a `kit:concept` node with `kit:denotes` to the ontology IRI (create it if absent), a `kit:implements` assertion from the source element to the concept node, and evidence citing the source lines, as well as the refresh records described below. When one named type or function realises the concept, record a `kit:source-symbol` node labelled with the symbol's exact name, evidence it with its declaration, and assert `kit:contains` from its file's node where that node exists. Use a file-level `kit:implements` only when the concept is spread across several functions in the file. Members that do not realise a concept on their own get no node. Leave existing file-level entries that the change does not touch as they are. Record only source that exists at the pull request's revision; never record a planned or designed component.

If the new code lies in unknown scope, propose widening coverage in the same change: a `kit:covered` coverage entry with the narrowest selector that holds the new code (the new files, or their own directory when the change creates it), a matching selector under the right role in `sourceGraph.evidence` where no existing selector matches, a refresh record for every existing file the new selector covers, and the entries above. Never widen excluded scope: record nothing there, and say in the pull request body that the code is in excluded scope, quoting the exclusion's reason. If a maintainer declines a widening, remove the selector, its records and the entries that depended on it, and list the code as unrecorded.

Write graph changes in Turtle only, in the files under `docs/source-knowledge-graph` and in `ontology.config.json`. Run `node scripts/check-source-graph.mjs --staged --base <merge-base>` until it passes, and only then regenerate the Markdown as described below. Never write or edit the generated Markdown by hand, and never propose a Markdown change with no Turtle change behind it.

In the pull request body, add a "Graph changes" section listing each added or changed concept link (source element, relationship, concept), each widened selector with the number of files it newly covers and why, and any code that realises a concept but stays unrecorded, with the reason.

Before any request to add or refine a graph entry, read "Authoring graph entries" in `docs/source-knowledge-graph.md` and follow it.

### Linking design documents

When a change adds, rewords or retires a behaviour in a feature document, or adds an ADR or changes its status, record it in the graph in the same change: a `kit:behaviour` node `:behaviour-<slug>-B<n>` labelled `<slug>#B<n>` and the title as written, or a `kit:decision` node `:decision-<NNNN>` labelled `ADR <NNNN>` and its title, each with `kit:designStatus` and one `kit:evidence` item on the declaration, or on the ADR's title through Status lines. Keep the IRI when a title is reworded and relabel the node; when a behaviour moves to Retired behaviours or an ADR is superseded, change its status, move its evidence and add `kit:replaced-by` or `kit:superseded-by` to the replacement the document names. The check reads a replacement from `replaced by B<n>` in the retired entry (`replaced by <slug>#B<n>` for another feature's behaviour) and a successor from `superseded by ADR <NNNN>` in the ADR's Status line, and records an ADR only when its Status word is proposed, accepted, superseded or deprecated. When a component's code is first added, assert `kit:contains` from the component to the node of each file and symbol it contains, and assert `kit:implements` from it to each behaviour its feature's traceability table gives it, citing the table row and the code; assert `kit:documented-by` from a component or symbol to an ADR that names it; assert `kit:implements` from a symbol only when that one symbol carries out the behaviour; and assert `kit:tested-by` from a behaviour to a test written to prove it. Record nothing for code that does not exist yet. Cover only the files that hold this evidence (the behaviours file, `03-architecture.md` and `docs/adr/**`), never all of `docs/features/**`. Raise the manifest's `kit:schemaVersion` to 2 in the change that records the first behaviour or decision. List these nodes and links in the pull request body, with any retired design links the check reports, and in an amendment's handoff. Run `node scripts/query-source-graph.mjs behaviour <slug>#B<n>` to see what a behaviour touches and `code <node>` to see why code exists.

### Graph naming results

Where the graph naming review is installed, it may post results on the pull request. Never accept, reject or defer a graph naming result, under any identity, including a maintainer's own token; only a person with write access settles results. You may reply on the pull request with a proposed correction. When a result has been accepted, apply its correction to the graph or the code, in Turtle and source, then check and regenerate as above.

### Before a pull request

Review each changed file in declared coverage. Update affected assertions and evidence or record that review found no fact change, then replace its refresh record. Use `git rev-parse :<path>` for the staged blob ID. Update evidence blob IDs and line ranges for changed files. New covered files and deletions need records too. Never publish a relationship without supporting source observations.

After staging and before committing, run `node scripts/check-source-graph.mjs --staged --base <merge-base>` with the merge base with the default branch. A pass means the graph is structurally valid and covered changes have review records; it does not mean the claims are true. Do not edit `docs/source-knowledge-graph/graph-schema.ttl` or generate the graph in CI.

Keep the generated Markdown in the same pull request as its canonical inputs. Configure `sourceGraph.repositoryUrl` with this repository's HTTPS browser URL before the source commit; the renderer requires it for immutable source links. Commit the configuration, ontologies, graph and covered source first, then run `node scripts/render-source-graph.mjs`. Review the whole current state and its evidence, stage the output, and run `node scripts/render-source-graph.mjs --check --staged` and the ontology term check before the generated-document commit. Never edit the generated Markdown manually. See `docs/source-knowledge-graph.md` for source-snapshot recovery and the `source-graph-markdown` CI check.
<!-- source-graph-protocol:end -->
