// The Graph reader handoff (C10, B86): a published claim traced to the graph source and its generated view at one
// approved revision, to its ReviewDecision and the list it was checked against, and to its cited exported lines.
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { describePage, traceArtefact } from "./trace.mjs";

const KIT_CONFIG = "ontology.config.json";
const DEFAULT_ROOT = "docs/source-knowledge-graph";
const CLAIMS_FILE = "import-claims.ttl";

/** The graph root at a revision, from the kit config when it is there. */
async function graphRoot(git, revision) {
  const text = await git.show(revision, KIT_CONFIG);
  if (text === null) return DEFAULT_ROOT;
  try {
    return JSON.parse(text).sourceGraph?.root ?? DEFAULT_ROOT;
  } catch {
    return DEFAULT_ROOT;
  }
}

/**
 * Traces a published claim (B86): the graph source and its generated view at one approved revision; the claim's decision; and each cited range's exported lines at the Export revision, with the page's source identity.
 * - source traces <root>/import-claims.ttl, where root is sourceGraph.root in ontology.config.json at the revision (default "docs/source-knowledge-graph").
 * - view traces the most recently changed file under the root that is not a .ttl file.
 * - masterList is the masterList field of import/decisions/graph.json at the revision, or null when that field is absent.
 * @param {{git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, claimId: string, revision?: string}} input Context; revision defaults to HEAD.
 * @returns {Promise<{claim: string, source: import("./trace.mjs").ArtefactTrace, view: import("./trace.mjs").ArtefactTrace|null, sameRevision: boolean, decision: object|null, masterList: {division: string, path: string, commit: string}|null, citations: {path: string, startLine: number, endLine: number, lines: string[], confluencePageId: string, url: string, version: number}[]}>} The trace. view is null and sameRevision false when the root holds no view; decision is null when the record has no entry for the claim.
 * @throws {Error} "import/decisions/graph.json is missing at <revision>" when the record is absent; traceArtefact's error when the claims file has no history.
 */
export async function traceClaim({ git, gh, claimId, revision = "HEAD" }) {
  const resolved = await git.run("rev-parse", revision);
  const recordText = await git.show(resolved, DECISIONS_FILES.Graph);
  if (recordText === null) throw new Error(`${DECISIONS_FILES.Graph} is missing at ${revision}`);
  const record = JSON.parse(recordText);
  const root = await graphRoot(git, resolved);

  const source = await traceArtefact({ git, gh, path: `${root}/${CLAIMS_FILE}`, revision: resolved });
  const candidates = (await git.run("ls-tree", "-r", "--name-only", resolved, "--", root)).split("\n").filter((path) => path && !path.endsWith(".ttl")).sort();
  let viewPath = null;
  let latest = -Infinity;
  for (const path of candidates) {
    const time = Number(await git.run("log", "-1", "--format=%ct", resolved, "--", path));
    if (time > latest) {
      latest = time;
      viewPath = path;
    }
  }
  const view = viewPath === null ? null : await traceArtefact({ git, gh, path: viewPath, revision: resolved });

  const decision = (record.decisions ?? []).find((entry) => entry.claim === claimId) ?? null;
  const citations = [];
  for (const entry of decision?.evidenceBasis ?? []) {
    const text = record.exportRevision ? await git.show(record.exportRevision, entry.path) : null;
    if (text === null) continue;
    const page = describePage(text);
    citations.push({
      path: entry.path, startLine: entry.startLine, endLine: entry.endLine,
      lines: text.split("\n").slice(entry.startLine - 1, entry.endLine),
      confluencePageId: page.confluencePageId, url: page.url, version: page.version,
    });
  }
  return {
    claim: claimId,
    source,
    view,
    sameRevision: view !== null && source.commit === view.commit,
    decision,
    masterList: record.masterList ?? null,
    citations,
  };
}
