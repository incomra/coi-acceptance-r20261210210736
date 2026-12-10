// The source graph writer (C12, B27, B30, ADR 0008): accepted claims become the kit's own source graph, written
// within the kit as it is. Each relationship is a kit IRI the master-list entry lists, or a local definition named
// exactly as the entry, and the source commit carries the coverage, evidence and refresh records the kit requires.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { DECLARATION_FILE, buildDeclaration, relationshipTerm } from "../lib/division-relationships.mjs";

/** The import's own file under the graph root. It holds the nodes, evidence, assertions, local relationship definitions, coverage and refresh records. */
export const CLAIMS_FILE = "import-claims.ttl";

/** The coverage the import adds (ADR 0008): every exported file is covered source. */
export const CONTENT_COVERAGE = { subject: ":coverage-import-content", selector: "content/**", priority: 100 };

/** @typedef {{subject: string, type: string, pairs: {predicate: string, object: string|number, objectType: "iri"|"string"|"integer"}[]}} GraphBlock A block in the kit's parsed form. */

const KIT_CONFIG = "ontology.config.json";
const SCHEMA_FILE = "graph-schema.ttl";
const MANIFEST_TYPE = "kit:SourceKnowledgeGraph";
/** The manifest predicates whose objects the import owns, replaced on every publish. */
const MANAGED_PREDICATES = ["kit:coverage", "kit:refreshRecord", "kit:declaresRelationship"];

const iri = (predicate, object) => ({ predicate, object, objectType: "iri" });
const text = (predicate, object) => ({ predicate, object, objectType: "string" });
const integer = (predicate, object) => ({ predicate, object, objectType: "integer" });
const claimNumber = (claim) => Number(String(claim.id).split("-")[1]);

/**
 * The node IRI for a vocabulary term: ":node-" followed by the term's name in kebab case.
 * @param {string} term A vocabulary term name, such as "ServiceRegion".
 * @returns {string} The prefixed IRI, such as ":node-service-region".
 */
export function nodeIri(term) {
  const kebab = term
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `:node-${kebab}`;
}

/** The kit:GraphNode block for a vocabulary term. */
const nodeBlock = (term) => ({
  subject: nodeIri(term), type: "kit:GraphNode",
  pairs: [iri("kit:kind", "kit:concept"), iri("kit:denotes", `:${term}`), text("rdfs:label", term)],
});

/**
 * The graph blocks for one accepted claim:
 * - a kit:GraphNode for each term: kit:kind kit:concept, kit:denotes ":<Term>", rdfs:label "<Term>";
 * - one kit:GraphEvidence per citation, ":evidence-<claim id>-<n>": kit:path, kit:startLine, kit:endLine, kit:blobId and kit:role kit:role-selected-document;
 * - one kit:GraphAssertion ":assertion-<claim id>": kit:subject, kit:object, kit:relationship (the term's iri), kit:basis kit:direct, and kit:evidence for each evidence block.
 * @param {{claim: import("./claims.mjs").GraphClaimData, relationship: import("../lib/division-relationships.mjs").RelationshipTerm, blobIds: Map<string, string>}} input An accepted claim, its relationship term, and each content path's blob ID at the source commit.
 * @returns {{nodes: GraphBlock[], blocks: GraphBlock[]}} The node blocks, and the evidence and assertion blocks.
 * @throws {Error} "<id> has conditions, which the source graph cannot carry; it must be held (ADR 0008)" when the claim has conditions; "<path> has no blob ID at the source commit" for a cited path without one.
 */
export function claimBlocks({ claim, relationship, blobIds }) {
  if (claim.conditions?.length) throw new Error(`${claim.id} has conditions, which the source graph cannot carry; it must be held (ADR 0008)`);
  const nodes = [nodeBlock(claim.subject)];
  if (claim.object !== claim.subject) nodes.push(nodeBlock(claim.object));
  const evidence = claim.citations.map((citation, index) => {
    const blobId = blobIds.get(citation.path);
    if (!blobId) throw new Error(`${citation.path} has no blob ID at the source commit`);
    return {
      subject: `:evidence-${claim.id}-${index + 1}`, type: "kit:GraphEvidence",
      pairs: [
        text("kit:path", citation.path), integer("kit:startLine", citation.startLine), integer("kit:endLine", citation.endLine),
        text("kit:blobId", blobId), iri("kit:role", "kit:role-selected-document"),
      ],
    };
  });
  const assertion = {
    subject: `:assertion-${claim.id}`, type: "kit:GraphAssertion",
    pairs: [
      iri("kit:subject", nodeIri(claim.subject)), iri("kit:relationship", relationship.iri), iri("kit:object", nodeIri(claim.object)),
      iri("kit:basis", "kit:direct"), ...evidence.map((block) => iri("kit:evidence", block.subject)),
    ],
  };
  return { nodes, blocks: [...evidence, assertion] };
}

/** Every .ttl file under a folder, as repo-relative paths using "/". */
function turtleFiles(cwd, relative) {
  const full = join(cwd, relative);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const child = posix.join(relative, entry.name);
    if (entry.isDirectory()) return turtleFiles(cwd, child);
    return entry.name.endsWith(".ttl") ? [child] : [];
  }).sort();
}

/**
 * Writes the import's source graph and the kit housekeeping (B27, B30, ADR 0008):
 * - <root>/import-claims.ttl, holding:
 *   - the node blocks, de-duplicated;
 *   - every claim's evidence and assertion;
 *   - a kit:GraphRelationshipDefinition for each local relationship used;
 *   - the CONTENT_COVERAGE block (kit:pathSelector, kit:priority, kit:status kit:covered);
 *   - a kit:GraphRefreshRecord for every file under content/: refreshIdFor(path), kit:path, kit:blobId, and kit:reviewOutcome, which is kit:graph-updated for a cited path and kit:no-fact-change otherwise;
 * - the manifest, the one kit:SourceKnowledgeGraph block under the root, in whichever file holds it. Its kit:coverage, kit:refreshRecord and kit:declaresRelationship pairs that pointed at the previous import-claims.ttl's subjects are replaced by pairs for the new ones. Every other pair is kept;
 * - ontology.config.json: "content/**" appended to sourceGraph.evidence["selected-document"] when absent;
 * - DECLARATION_FILE: buildDeclaration over the existing file.
 * Every graph file is written with the kit's formatGraphTurtle, in the namespace namespaceUri.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, kit: Awaited<ReturnType<typeof import("../lib/graph-kit.mjs").loadGraphKit>>, accepted: import("./claims.mjs").GraphClaimData[], relationships: Map<string, import("../lib/master-list.mjs").Relationship>, divisionNamespace: string}} input Context. relationships holds the current entries; blob IDs come from `git ls-tree -r HEAD -- content`.
 * @returns {Promise<{paths: string[], localRelationships: string[]}>} The files written, repo-relative and sorted, and the local relationship IRIs declared, sorted.
 * @throws {Error} When sourceGraph is not enabled in ontology.config.json, no kit:SourceKnowledgeGraph block exists under the root, or an accepted claim's relationship is not a current entry.
 */
export async function writeSourceGraph({ cwd, git, kit, accepted, relationships, divisionNamespace }) {
  const config = JSON.parse(readFileSync(join(cwd, KIT_CONFIG), "utf8"));
  if (config.sourceGraph?.enabled !== true) throw new Error(`sourceGraph is not enabled in ${KIT_CONFIG}: install the kit with --with-source-graph`);
  const root = config.sourceGraph.root;
  const namespace = config.namespaceUri;

  const blobIds = new Map();
  for (const line of (await git.run("ls-tree", "-r", "HEAD", "--", "content")).split("\n")) {
    const match = /^\S+ blob (\S+)\t(.+)$/.exec(line);
    if (match) blobIds.set(match[2], match[1]);
  }

  const nodes = new Map();
  const claimBlockList = [];
  const definitions = new Map();
  const cited = new Set();
  for (const claim of [...accepted].sort((a, b) => claimNumber(a) - claimNumber(b))) {
    const entry = relationships.get(claim.relationship);
    if (!entry) throw new Error(`${claim.id} uses ${claim.relationship}, which is not a current RelationshipMasterList entry`);
    const term = relationshipTerm({ entry, coreRelationships: kit.coreRelationships });
    const built = claimBlocks({ claim, relationship: term, blobIds });
    for (const node of built.nodes) if (!nodes.has(node.subject)) nodes.set(node.subject, node);
    claimBlockList.push(...built.blocks);
    if (term.definition) definitions.set(term.iri, term.definition);
    for (const citation of claim.citations) cited.add(citation.path);
  }
  const coverage = {
    subject: CONTENT_COVERAGE.subject, type: "kit:GraphCoverage",
    pairs: [text("kit:pathSelector", CONTENT_COVERAGE.selector), integer("kit:priority", CONTENT_COVERAGE.priority), iri("kit:status", "kit:covered")],
  };
  const refreshRecords = [...blobIds.keys()].sort().map((path) => ({
    subject: kit.refreshIdFor(path), type: "kit:GraphRefreshRecord",
    pairs: [text("kit:path", path), text("kit:blobId", blobIds.get(path)), iri("kit:reviewOutcome", cited.has(path) ? "kit:graph-updated" : "kit:no-fact-change")],
  }));
  const localRelationships = [...definitions.keys()].sort();

  const claimsPath = `${root}/${CLAIMS_FILE}`;
  const previousSubjects = existsSync(join(cwd, claimsPath))
    ? new Set(kit.parseGraphTurtle(readFileSync(join(cwd, claimsPath), "utf8"), claimsPath).blocks.map((block) => block.subject))
    : new Set();
  const importBlocks = [...nodes.values(), ...claimBlockList, ...definitions.values(), coverage, ...refreshRecords];
  writeFileSync(join(cwd, claimsPath), kit.formatGraphTurtle({ namespace, blocks: importBlocks }));

  let manifestPath = null;
  let manifestGraph = null;
  for (const file of turtleFiles(cwd, root)) {
    if (file === `${root}/${SCHEMA_FILE}` || file === claimsPath) continue;
    const graph = kit.parseGraphTurtle(readFileSync(join(cwd, file), "utf8"), file);
    if (graph.blocks.some((block) => block.type === MANIFEST_TYPE)) {
      manifestPath = file;
      manifestGraph = graph;
      break;
    }
  }
  if (!manifestGraph) throw new Error(`No ${MANIFEST_TYPE} block exists under ${root}: install the kit's source graph first`);
  const manifest = manifestGraph.blocks.find((block) => block.type === MANIFEST_TYPE);
  manifest.pairs = [
    ...manifest.pairs.filter((pair) => !(MANAGED_PREDICATES.includes(pair.predicate) && previousSubjects.has(pair.object))),
    iri("kit:coverage", CONTENT_COVERAGE.subject),
    ...refreshRecords.map((record) => iri("kit:refreshRecord", record.subject)),
    ...localRelationships.map((local) => iri("kit:declaresRelationship", local)),
  ];
  writeFileSync(join(cwd, manifestPath), kit.formatGraphTurtle({ namespace: manifestGraph.namespace, blocks: manifestGraph.blocks }));

  const evidence = config.sourceGraph.evidence ?? (config.sourceGraph.evidence = {});
  const selected = evidence["selected-document"] ?? (evidence["selected-document"] = []);
  if (!selected.includes(CONTENT_COVERAGE.selector)) selected.push(CONTENT_COVERAGE.selector);
  writeFileSync(join(cwd, KIT_CONFIG), `${JSON.stringify(config, null, 2)}\n`);

  let existing = null;
  if (existsSync(join(cwd, DECLARATION_FILE))) {
    try {
      existing = JSON.parse(readFileSync(join(cwd, DECLARATION_FILE), "utf8"));
    } catch {
      existing = null;
    }
  }
  writeFileSync(join(cwd, DECLARATION_FILE), canonicalJson(buildDeclaration({ existing, divisionNamespace, namespace })));

  return { paths: [DECLARATION_FILE, claimsPath, manifestPath, KIT_CONFIG].sort(), localRelationships };
}
