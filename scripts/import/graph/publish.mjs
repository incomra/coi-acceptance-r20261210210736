// Publishing the graph (C12, B30, ADR 0007, ADR 0008): the master list and the division's namespace are read at a
// pinned commit first, the kit's own check runs before anything is committed, and the Graph pull request carries the
// source commit first and the generated view second.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { DECISIONS_FILES } from "../lib/decision-files.mjs";
import { defaultExec } from "../lib/exec.mjs";
import { fingerprintLine, prFingerprint } from "../lib/fingerprint.mjs";
import { loadGraphKit } from "../lib/graph-kit.mjs";
import { APPROVAL_SCOPE_HEADING, GRAPH_APPROVAL_SCOPE } from "../lib/handoff-wording.mjs";
import {
  describeMasterListSource, loadDivisionNamespace as defaultLoadDivisionNamespace, loadMasterList as defaultLoadMasterList,
} from "../lib/master-list.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { MANIFEST_PATH } from "../export/manifest.mjs";
import { loadPhaseIssues, phaseMarker } from "../gate/tracking.mjs";
import { PROGRESS_FILES, saveProgress } from "../extract/progress.mjs";
import { claimStatement } from "./claims.mjs";
import { buildGraphDecisions } from "./decisions.mjs";
import { heldClaims } from "./held.mjs";
import { writeSourceGraph } from "./writer.mjs";

/** The branch the Graph pull request is opened from. */
export const GRAPH_BRANCH = "import/graph";

const SOURCE_COMMIT = "import(graph): accepted claims (source)";
const VIEW_COMMIT = "import(graph): generated source graph view";
const RETRY = "Check the primary division's relationships list, then run import-graph publish again";

/** The graph root the kit renders its view under, read from ontology.config.json; the kit's default when unreadable. */
function graphRoot(cwd) {
  try {
    return JSON.parse(readFileSync(join(cwd, "ontology.config.json"), "utf8")).sourceGraph?.root ?? "docs/source-knowledge-graph";
  } catch {
    return "docs/source-knowledge-graph";
  }
}

/**
 * The Graph pull request body: the phase marker, the closing line, the approval scope, the Export revision, the list the relationships were checked against, the accepted claims, the held claims with their reasons (B56), and the AI-Fingerprint footer.
 * @param {{phaseIssue: number|null, exportRevision: string, masterList: import("../lib/master-list.mjs").MasterListSource, accepted: import("./claims.mjs").GraphClaimData[], held: ReturnType<typeof heldClaims>, fingerprint?: string}} input Context.
 * @returns {string} Markdown.
 */
export function renderGraphPrBody({ phaseIssue, exportRevision, masterList, accepted, held, fingerprint }) {
  const claims = accepted.map((claim) => `- **${claim.id}** ${claimStatement(claim)} (${claim.decision?.confidence ?? "no"} confidence)`);
  const heldLines = held.map((claim) => `- **${claim.claim}** ${claim.subject} ${claim.relationship} ${claim.object}: ${claim.reason}`);
  const parts = [
    phaseMarker("Graph"),
    ...(phaseIssue ? [`Closes #${phaseIssue}`] : []),
    `${APPROVAL_SCOPE_HEADING}\n\n${GRAPH_APPROVAL_SCOPE}`,
    `## Export revision\n\n\`${exportRevision.slice(0, 7)}\``,
    `## Relationships checked against\n\nRelationships were checked against ${describeMasterListSource(masterList)}.`,
    `## Accepted claims\n\n${claims.length ? claims.join("\n") : "None."}`,
    `## Held claims\n\n${heldLines.length ? heldLines.join("\n") : "None."}`,
  ];
  if (fingerprint) parts.push(fingerprintLine(fingerprint));
  return `${parts.join("\n\n")}\n`;
}

/**
 * Publishes the graph as the kit requires (B30, ADR 0007, ADR 0008):
 * 1. Read the master list for config.divisions[0] (loadMasterList with tooling) and the division's namespace at the commit read. Stop with a failed report if either is unavailable, before anything is written.
 * 2. On branch import/graph, write the files (writeFiles) and stage them.
 * 3. Run `node scripts/check-source-graph.mjs --staged --base <merge-base>`; stop with a failed report if it exits non-zero.
 * 4. Commit the source: "import(graph): accepted claims (source)".
 * 5. Run `node scripts/render-source-graph.mjs`, stage, run `node scripts/render-source-graph.mjs --check --staged`, and commit the view: "import(graph): generated source graph view".
 * 6. Push, and open the pull request.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, exec?: import("../lib/exec.mjs").Exec, config: import("../lib/group-config.mjs").GroupConfig, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest|null, progress: object, defaultBranch: string, repoUrl: string, loadMasterList?: Function, loadDivisionNamespace?: Function, writeFiles?: (lists: {masterList: object, divisionNamespace: string}) => Promise<string[]>, fingerprint?: (input: {cwd: string, base: string, head: string}) => Promise<string>}} input Context. exec runs the kit scripts. The last four are injectable for tests: writeFiles defaults to writing the graph, the decisions and the progress and returns the paths to stage, and fingerprint defaults to prFingerprint from lib/fingerprint.mjs.
 * @returns {Promise<{published: boolean, prUrl?: string, report: import("../lib/stage-report.mjs").StageReport}>} The result.
 * @throws {Error} When git or gh fails outside the kit checks, or the default writer refuses (for example, the Export has not merged).
 */
export async function publishGraph({
  cwd, git, gh, exec = defaultExec, config, tooling, progress, defaultBranch,
  loadMasterList = defaultLoadMasterList, loadDivisionNamespace = defaultLoadDivisionNamespace, writeFiles, fingerprint = prFingerprint,
}) {
  const report = (fields) => createStageReport({ stage: "Graph publish", ...fields });
  const division = config.divisions?.[0];
  const masterList = await loadMasterList({ gh, division, tooling });
  if (!masterList.available) {
    return { published: false, report: report({ outcome: "failed", summary: `The RelationshipMasterList is unavailable: ${masterList.reason}`, nextAction: RETRY, role: "owner team" }) };
  }
  const namespace = await loadDivisionNamespace({ gh, division, commit: masterList.source.commit });
  if (!("namespace" in namespace)) {
    return { published: false, report: report({ outcome: "failed", summary: `The primary division's namespace is unavailable: ${namespace.unavailable}`, nextAction: RETRY, role: "owner team" }) };
  }
  const divisionNamespace = namespace.namespace;

  // The remote default branch is what reviewers merged; a local branch may be behind it.
  const base = await git.run("rev-parse", "--verify", "--quiet", `origin/${defaultBranch}`).then(() => `origin/${defaultBranch}`, () => defaultBranch);
  const exportRevision = await git.run("log", "-1", "--format=%H", base, "--", MANIFEST_PATH);
  const accepted = Object.values(progress?.accepted ?? {});
  const held = progress ? heldClaims(progress) : [];

  const write = writeFiles ?? (async () => {
    if (!exportRevision) throw new Error(`${MANIFEST_PATH} has no history on ${base}: the Export pull request has not merged`);
    const kit = await loadGraphKit(cwd);
    const { paths } = await writeSourceGraph({ cwd, git, kit, accepted, relationships: masterList.relationships, divisionNamespace });
    const record = buildGraphDecisions({ accepted, held, exportRevision, masterList: masterList.source, divisionNamespace, relationships: masterList.relationships });
    const decisionsFile = join(cwd, DECISIONS_FILES.Graph);
    mkdirSync(dirname(decisionsFile), { recursive: true });
    writeFileSync(decisionsFile, canonicalJson(record));
    saveProgress(cwd, progress);
    return [...paths, DECISIONS_FILES.Graph, PROGRESS_FILES.Graph];
  });

  await git.run("checkout", "-b", GRAPH_BRANCH);
  const paths = await write({ masterList, divisionNamespace });
  if (paths.length) await git.run("add", "--", ...paths);
  const mergeBase = await git.run("merge-base", "HEAD", base);

  const kitStep = async (args) => {
    const result = await exec("node", args, { cwd });
    return result.code === 0 ? null : report({
      outcome: "failed",
      summary: `The kit's check failed, so nothing was committed: node ${args.join(" ")} exited ${result.code}.`,
      affected: [`node ${args.join(" ")}`, ...result.stderr.split("\n").map((line) => line.trim()).filter(Boolean)],
      nextAction: "Correct the claims or the graph with the owner team, then run import-graph publish again",
      role: "owner team",
    });
  };
  const checkFailed = await kitStep(["scripts/check-source-graph.mjs", "--staged", "--base", mergeBase]);
  if (checkFailed) return { published: false, report: checkFailed };
  await git.run("commit", "-m", SOURCE_COMMIT);

  const renderFailed = await kitStep(["scripts/render-source-graph.mjs"]);
  if (renderFailed) return { published: false, report: renderFailed };
  await git.run("add", "-A", "--", graphRoot(cwd));
  const viewFailed = await kitStep(["scripts/render-source-graph.mjs", "--check", "--staged"]);
  if (viewFailed) return { published: false, report: viewFailed };
  await git.run("commit", "-m", VIEW_COMMIT);
  await git.run("push", "-u", "origin", GRAPH_BRANCH);

  const phaseIssue = (await loadPhaseIssues(gh)).Graph?.number ?? null;
  const footer = await fingerprint({ cwd, base, head: "HEAD" });
  const bodyFile = join(mkdtempSync(join(tmpdir(), "graph-pr-")), "body.md");
  writeFileSync(bodyFile, renderGraphPrBody({ phaseIssue, exportRevision, masterList: masterList.source, accepted, held, fingerprint: footer }));
  const prUrl = (await gh.run(["pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", GRAPH_BRANCH, "--title", "Import: Graph", "--body-file", bodyFile])).trim();
  return {
    published: true,
    prUrl,
    report: report({
      outcome: "succeeded",
      summary: `Published ${accepted.length} accepted claim${accepted.length === 1 ? "" : "s"} on ${GRAPH_BRANCH}, checked against ${describeMasterListSource(masterList.source)}. ${held.length} claim${held.length === 1 ? " is" : "s are"} held.`,
      outputs: [prUrl],
      affected: held.map((claim) => `${claim.claim} held: ${claim.reason}`),
      nextAction: "Review the claims and their evidence, then approve the Graph pull request",
      role: "owner team",
    }),
  };
}
