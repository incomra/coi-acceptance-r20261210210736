---
name: import-vocabulary
description: Use when the owner team extracts the reviewed vocabulary from the exported Confluence pages in content/, working through them in batches, proposing terms with their evidence, applying the team's steering and recording ambiguities and follow-up questions.
---

# Import vocabulary

You read the exported pages and draft term proposals. The helper `scripts/import-vocabulary.mjs` enforces every rule, and the owner team decides. Run each command from the repository root. Each prints JSON. Exit code 1 means the helper refused the input; read its message, fix the input and try again. Exit code 2 means stop and tell the team.

Never edit `import/vocabulary-progress.json` by hand. Every change goes through the helper, which saves it after each command.

## 1. Check that extraction may start

```
node scripts/import-vocabulary.mjs preflight
```

If `ready` is false, show the team each `missing` item and stop. Do not open any file in `content/` until preflight passes.

Before the first session, check the group's namespace against the target divisions' published catalogs:

```
node scripts/import-vocabulary.mjs namespace-check
```

The check is advisory and reserves nothing. If it reports a clash, show it to the team. They choose another namespace in `confluence-import.json`, or agree it with the division stewards. If it says availability is unchecked, tell the team that no target divisions are configured.

## 2. Pick up where the last session left off

```
node scripts/import-vocabulary.mjs resume
```

Show the `markdown` to the team. Go through the open questions and open ambiguities first, then the proposals awaiting review.

## 3. Work through the pages in batches

Repeat until `next-batch` returns an empty list:

1. Take the next batch:

   ```
   node scripts/import-vocabulary.mjs next-batch --size 10
   ```

2. Read each page in the batch. Draft proposals only from what the pages say. Each proposal needs:
   - `canonicalName` in PascalCase;
   - a `definition`;
   - the `synonyms` the pages use;
   - its `supportingPages`, each `{ "path": "content/…", "lines": [start, end] }`. A line range is optional, except when explaining an ambiguity.

   Never cite a line that holds [unconverted: …] text. That content was not converted, so it is not evidence. When a page in the batch has `partialSource: true`, tell the team which gaps it has, as listed in its `gaps`.

3. Write the proposals to a JSON file as an array, then offer them. The valid ones are saved even when others are rejected, and a name that is already offered or accepted is rejected. So after exit code 1, fix and resubmit only the rejected proposals.

   ```
   node scripts/import-vocabulary.mjs offer --file proposals.json
   ```

4. Show each offered proposal to the team: its definition, synonyms, supporting pages and any partial-source gaps. Apply only the steering the team asks for. Write one operation to a JSON file and run `steer` for each:

   ```
   node scripts/import-vocabulary.mjs steer --file op.json
   ```

   The operations are:
   - `{"op":"merge","ids":[…],"into":{"canonicalName","definition"}}`;
   - `{"op":"split","id","into":[{"canonicalName","definition","supportingPages":[paths]}]}`;
   - `{"op":"rename","id","canonicalName"}`;
   - `{"op":"drop","id","reason"}`;
   - `{"op":"set-pages","id","supportingPages":[…]}`;
   - `{"op":"accept","id","rationale"}`.

   Only accept when the team says so, with their rationale.

5. When pages give a term different meanings, or it is unclear whether two terms mean the same thing, record an ambiguity. Give at least two interpretations, each citing passages with line ranges. A proposal it affects cannot be accepted until the team decides or defers it.

   ```
   node scripts/import-vocabulary.mjs ambiguity --file ambiguity.json
   node scripts/import-vocabulary.mjs close-ambiguity --id a-3 --kind decided --text "…"
   ```

6. When the team wants to follow something up, record a question. Include:
   - the `question`;
   - the `prompt` that raised it;
   - the `evidence` passages;
   - `why` the answer is needed;
   - the proposals it `affects`;
   - optionally, an `expertRequest` link.

   ```
   node scripts/import-vocabulary.mjs question --file question.json
   node scripts/import-vocabulary.mjs close-question --id q-4 --kind resolved --text "…"
   ```

7. Mark the batch's pages done:

   ```
   node scripts/import-vocabulary.mjs done --pages content/S/1-a.md,content/S/2-b.md
   ```

## 4. Publish the vocabulary

When Graph is offered for this group, `publish` refuses until the owner team's Graph decision is recorded. Ask the team whether Graph is planned or skipped for the group, then run the command with their answer. Never choose for them.

```
node scripts/import-vocabulary.mjs graph-plan --value planned|skipped
```

If the helper says Graph is deferred, no decision is needed. If the team skips Graph, run this once the Vocabulary pull request has merged, to close the Graph sub-issue as not planned:

```
node scripts/import-graph.mjs close-skipped
```

When the owner team says the accepted terms are ready, run:

```
node scripts/import-vocabulary.mjs publish
```

Publishing does the following:
1. Writes the accepted terms to `docs/ontology.ttl`.
2. Regenerates `docs/ontology.md` with the ontology kit, and runs the kit's term check.
3. Only when everything passes, records a decision for each term in `import/decisions/vocabulary.json`, commits on `import/vocabulary` and opens the Vocabulary pull request.

If validation fails, nothing is opened, and the draft stays in the working tree. Show the team the failing checks and the affected terms, and decide with them how to resolve each one before publishing again. When accepting a term, pass `"discussion"` in the accept operation, linking the pull request comment the team used as part of the decision.
