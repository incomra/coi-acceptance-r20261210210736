// The Vocabulary reader handoff (C10, B75): an accepted term traced to both vocabulary forms at one approved
// revision, to its ReviewDecision, and to each supporting exported page at the Export revision.
import { traceArtefact, describePage } from "./trace.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";

const KIT_CONFIG = "ontology.config.json";
const DEFAULT_MD = "docs/ontology.md";

/** The Markdown and Turtle paths at a revision, from the kit config when it is there. */
async function vocabularyPaths(git, revision) {
  let md = DEFAULT_MD;
  const text = await git.show(revision, KIT_CONFIG);
  if (text !== null) {
    try {
      md = JSON.parse(text).ontologyPath ?? DEFAULT_MD;
    } catch {
      md = DEFAULT_MD;
    }
  }
  return { md, ttl: md.replace(/\.md$/, ".ttl") };
}

/**
 * Traces an accepted term for a reader (B75):
 * - both vocabulary forms at one approved revision;
 * - the term's ReviewDecision;
 * - each supporting exported page at the Export revision, with its source identity;
 * - the evidence limitations.
 * @param {{git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, term: string, revision?: string}} input Wrappers, term and revision (default HEAD).
 * @returns {Promise<{term: string, ttl: import("./trace.mjs").ArtefactTrace, md: import("./trace.mjs").ArtefactTrace, sameRevision: boolean, definedInTtl: boolean, listedInMd: boolean, decision: import("../extract/decisions.mjs").VocabularyDecision|null, exportRevision: string|null, evidence: {path: string, lines?: [number, number], confluencePageId: string, url: string, version: number, lastModifiedAt: string|null}[], missingEvidence: string[], limitations: string[]}>} The trace; decision is null when the term has none, and missingEvidence lists cited pages not found at the Export revision.
 * @throws {Error} When either vocabulary form has no history at the revision.
 */
export async function traceTerm({ git, gh, term, revision = "HEAD" }) {
  const resolved = await git.run("rev-parse", revision);
  const paths = await vocabularyPaths(git, resolved);
  const ttl = await traceArtefact({ git, gh, path: paths.ttl, revision: resolved });
  const md = await traceArtefact({ git, gh, path: paths.md, revision: resolved });
  const ttlText = (await git.show(resolved, paths.ttl)) ?? "";
  const mdText = (await git.show(resolved, paths.md)) ?? "";
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const recordText = await git.show(resolved, DECISIONS_FILES.Vocabulary);
  const record = recordText === null ? null : JSON.parse(recordText);
  const decision = record?.decisions?.find((d) => d.term === term) ?? null;
  const exportRevision = record?.exportRevision ?? null;

  const evidence = [];
  const missingEvidence = [];
  for (const citation of decision?.evidenceBasis ?? []) {
    const text = exportRevision ? await git.show(exportRevision, citation.path) : null;
    if (text === null) {
      missingEvidence.push(citation.path);
      continue;
    }
    const page = describePage(text);
    evidence.push({
      path: citation.path,
      ...(citation.lines ? { lines: citation.lines } : {}),
      confluencePageId: page.confluencePageId,
      url: page.url,
      version: page.version,
      lastModifiedAt: page.lastModifiedAt,
    });
  }

  return {
    term,
    ttl,
    md,
    sameRevision: ttl.commit === md.commit,
    definedInTtl: new RegExp(`^:${escaped} a `, "m").test(ttlText),
    listedInMd: mdText.includes(`| \`${term}\` |`),
    decision,
    exportRevision,
    evidence,
    missingEvidence,
    limitations: decision?.limitations ?? [],
  };
}

/**
 * Whether a term trace is complete for a reader: a decision, both forms in the same approved pull request with an approval on its head, the term in both forms, and every evidence page found.
 * @param {Awaited<ReturnType<typeof traceTerm>>} trace The trace.
 * @returns {string[]} The gaps; empty when the trace is complete.
 */
export function termTraceGaps(trace) {
  const gaps = [];
  if (!trace.decision) gaps.push(`${trace.term} has no ReviewDecision in ${DECISIONS_FILES.Vocabulary}`);
  if (!trace.definedInTtl) gaps.push(`${trace.term} is not declared in ${trace.ttl.path}`);
  if (!trace.listedInMd) gaps.push(`${trace.term} is not listed in ${trace.md.path}`);
  const ttlPr = trace.ttl.pullRequest?.number ?? null;
  const mdPr = trace.md.pullRequest?.number ?? null;
  if (ttlPr === null || ttlPr !== mdPr) gaps.push(`the two vocabulary forms do not trace to the same merged pull request (#${ttlPr ?? "none"}, #${mdPr ?? "none"})`);
  else if (!trace.ttl.approvalCoversMergedHead) gaps.push(`pull request #${ttlPr} has no approval on its merged head`);
  for (const path of trace.missingEvidence) gaps.push(`${path} was not found at Export revision ${trace.exportRevision ?? "(none)"}`);
  return gaps;
}
