// The standard approval-scope wording that phase pull requests state and the reader handoff checks (B74, U44).

/** The heading every phase template uses for the approval scope. */
export const APPROVAL_SCOPE_HEADING = "## Approval scope";
/** The standard wording of what an Export approval covers (B74, U44). */
export const EXPORT_APPROVAL_SCOPE = "Approval of this pull request covers selection accounting and sampled fidelity of the exported pages to the recorded source versions, with known gaps disclosed in content/manifest.json. It does not establish the source content's factual accuracy, authority or current applicability, which need their own evidence.";
/** The standard wording of what a Vocabulary approval covers. */
export const VOCABULARY_APPROVAL_SCOPE = "Approval of this pull request accepts each listed term and definition as supported by the cited exported pages at the named Export revision, with the limitations and ambiguity resolutions recorded in import/decisions/vocabulary.json. It does not establish the source content's authority or current applicability.";
/** The approval scope stated in every Graph pull request. */
export const GRAPH_APPROVAL_SCOPE = "Approval of this pull request accepts each listed claim as supported by its cited exported lines at the named Export revision, with the confidence and limitations recorded in import/decisions/graph.json. Held claims, including claims held because their conditions cannot be represented in the source graph, are not part of the graph.";
