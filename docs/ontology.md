# coi-baseline — Application Ontology

<!-- GENERATED FROM ontology.ttl. Edit that file, not this one. -->

> **AI instructions:** Read this file in full before starting any task that touches domain
> concepts. To change it, edit `ontology.ttl` and run `node scripts/build-ontology.mjs`. This
> file must never lag behind the code. See the Ontology protocol section in this repository's
> agent-instruction file.

Every domain concept is named here exactly once, as a backticked PascalCase term. Code, specs,
plans and prose use those names; `ontology.ttl` is the source, this file and they are the
consumers. A term that appears in Markdown but not here fails the deterministic check in
`scripts/check-ontology-terms.mjs`.

**Delete the sections that do not apply to this repository from `ontology.ttl`**, and remove the
matching names from `sections` in `ontology.config.json`. An empty section is worse than an
absent one — the optional semantic reviewer treats an empty required section as a configuration
error.
---

## External Systems

| Name | What it is | Description |
| --- | --- | --- |
| `ConfluenceSite` | The source of the imported pages | The Confluence Cloud site a group's content is imported from. Which site is undecided until a run names it. |

---

## Entities

| Name | Properties | Description |
| --- | --- | --- |
| `Depot` |  | A place where vehicles are kept overnight. |
| `Dispatch` |  | Sending a vehicle from its depot to a job. |
| `GroupRepository` | `name` | The repository a group's knowledge lives in once imported. Its structure beyond the baseline is undecided. |
| `Hub` |  | A large depot that serves a region. |
| `ImportedPage` | `title` | One page brought in from the ConfluenceSite. How it is stored is decided by the import tooling, not by this baseline. |
| `Region` |  | An area of the network to which each depot belongs. |

---

## Relationships

| From | Relationship | To | Cardinality |
| --- | --- | --- | --- |
| `GroupRepository` | holds | `ImportedPage` | 1 → many |
