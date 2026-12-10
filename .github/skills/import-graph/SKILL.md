---
name: import-graph
description: Use when the owner team extracts a knowledge graph from the exported Confluence pages in content/, proposing claims between the group's vocabulary terms with relationships from the primary division's master list, citing exact exported lines, and recording conflicts, relationship proposals and the team's decisions.
---

# Import graph

You read the exported pages and draft claims. The helper `scripts/import-graph.mjs` enforces every rule, and the owner team decides. Run each command from the repository root. Each prints JSON. Exit code 1 means the helper refused the input; read its message, fix the input and try again. Exit code 2 means stop and tell the team.

Never edit `import/graph-progress.json` by hand. Every change goes through the helper, which saves it after each command.

## 1. Check that extraction may start

```
node scripts/import-graph.mjs preflight
```

If `ready` is false, show the team each `missing` item and stop. Do not open any file in `content/` until preflight passes.

## 2. Pick up where the last session left off

```
node scripts/import-graph.mjs resume
```

Show the `markdown` to the team. Go through the open questions and open conflicts first, then the claims awaiting review.

## 3. Work through the pages in batches

Repeat until `next-batch` returns an empty list:

1. Take the next batch:

   ```
   node scripts/import-graph.mjs next-batch --size 10
   ```

2. Read each page in the batch. Draft claims only from what the pages say, and only between terms the group's vocabulary already declares. Use a relationship from the primary division's master list. Each claim needs:
   - `subject` and `object`, each a vocabulary term name;
   - `relationship`, a master-list relationship name;
   - `citations`, each `{ "path": "content/…", "startLine": n, "endLine": m }` giving the exact exported lines;
   - `conditions` when the evidence says the claim holds only in some context, each `{ "text", "citations" }`.

   Never cite a line that holds [unconverted: …] text. That content was not converted, so it is not evidence. When a page has `partialSource: true`, tell the team which gaps it has.

3. Write the claims to a JSON file as an array, then offer them. A claim whose relationship is not on the master list is held, not offered.

   ```
   node scripts/import-graph.mjs offer --file claims.json
   ```

4. Show each offered claim to the team with its citations, conditions and any partial-source gaps. Apply only the steering the team asks for. Write one operation to a JSON file and run `steer` for each:

   ```
   node scripts/import-graph.mjs steer --file op.json
   ```

   The operations are:
   - `{"op":"accept","id","rationale","confidence","confidenceReason","evidenceBasis":[{"path","startLine","endLine","basis"}]}`, where `confidence` is `high`, `medium` or `low`, and `evidenceBasis` has one entry per citation with `basis` set to `firsthand`, `documentation` or `inference`. Add `"expertInput"` with a link when the team consulted an expert;
   - `{"op":"drop","id","reason"}`;
   - `{"op":"set-citations","id","citations":[…]}`;
   - `{"op":"set-conditions","id","conditions":[…]}`.

   Only accept when the team says so, with their rationale, confidence and the basis of each piece of evidence.

5. When claims disagree, or hold only in different contexts, give each its conditions with citations, then record the conflict. A claim it affects cannot be accepted until the team decides or defers it.

   ```
   node scripts/import-graph.mjs conflict --file conflict.json
   node scripts/import-graph.mjs close-conflict --id a-3 --kind decided --text "…" --keep c-1,c-2
   ```

6. When a claim holds only under conditions, keep the conditions. Tell the owner team that accepting it records their decision, but holds the claim with the reason "conditions cannot be represented in the source graph". Never restate the claim without its conditions to get it published.

7. When a claim needs a relationship the master list does not have, draft a proposal to the primary division. Tell the team to submit the drafted file by fork and pull request, then record what happens to it:

   ```
   node scripts/import-graph.mjs propose-relationship --relationship feeds --definition "…" --claims c-4
   node scripts/import-graph.mjs proposal-status --id r-5 --status submitted --reference https://github.com/…/pull/…
   ```

   When the proposal merges, its claims return to review and are checked against the master list again.

8. When the team wants to follow something up, record a question, as for the vocabulary:

   ```
   node scripts/import-graph.mjs question --file question.json
   node scripts/import-graph.mjs close-question --id q-4 --kind resolved --text "…"
   ```

9. Mark the batch's pages done:

   ```
   node scripts/import-graph.mjs done --pages content/S/1-a.md,content/S/2-b.md
   ```

## 4. Publish the graph

When the owner team says the accepted claims are ready, run:

```
node scripts/import-graph.mjs publish
```

Publishing writes the accepted claims to the source graph, records the decisions and the held claims, and opens the Graph pull request. It:
- writes `.division-relationships.json`, a covered `content/**` coverage and a refresh record for every exported file, alongside the claims;
- runs the kit's source graph check before anything is committed, then commits the source and the generated view as two commits;
- reports the held claims, including any held because their conditions cannot be represented in the source graph.

If a check fails, nothing is committed or opened. Show the team the failing check and decide with them how to resolve it.

After the Graph pull request merges, changing any file under `content/` needs a new refresh record in the same pull request. The kit's `source-graph-check` workflow enforces this.
