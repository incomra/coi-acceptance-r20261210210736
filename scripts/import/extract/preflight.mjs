// Extraction preconditions (C11, B19): the approved extraction model is recorded and the Export phase has merged.
// It reads only the group config and GitHub, never content/, so a failed preflight reads no exported page.
import { missingExtractionPreconditions } from "../lib/group-config.mjs";
import { loadPhaseIssues, phaseStatus } from "../gate/tracking.mjs";
import { loadMasterList as defaultLoadMasterList } from "../lib/master-list.mjs";

/**
 * Names the missing preconditions for an extraction phase, reading only the config and GitHub, never content/ (B19, and B26 from Task 57).
 * For Vocabulary:
 * - modelApprovalReference must be set;
 * - the Export sub-issue must be done.
 * For Graph (B26), in order:
 * - modelApprovalReference must be set;
 * - graph must be "planned";
 * - the Vocabulary sub-issue must be done;
 * - the primary division's RelationshipMasterList must be available.
 * @param {{config: import("../lib/group-config.mjs").GroupConfig, gh: import("../lib/gh.mjs").Gh, phase: "Vocabulary"|"Graph", tooling?: import("../lib/tooling-manifest.mjs").ToolingManifest|null, loadMasterList?: typeof defaultLoadMasterList}} input Config, wrapper, phase, the installed manifest (default null), which selects the list file, and, for tests, the master-list reader (default the lib/master-list.mjs adapter).
 * @returns {Promise<string[]>} Each missing precondition as a sentence; empty when extraction may start.
 */
export async function checkExtractionPreconditions({ config, gh, phase, tooling = null, loadMasterList = defaultLoadMasterList }) {
  const missing = missingExtractionPreconditions(config).map(
    (field) => `${field} is empty in confluence-import.json: record the approved extraction model's decision reference first.`,
  );
  if (phase === "Vocabulary") {
    const issues = await loadPhaseIssues(gh);
    const exportIssue = issues.Export;
    if (phaseStatus(exportIssue) !== "done") {
      missing.push(exportIssue
        ? `The Export pull request has not merged (Export sub-issue #${exportIssue.number} is ${exportIssue.state}).`
        : "The Export pull request has not merged (Export has no sub-issue).");
    }
  }
  if (phase === "Graph") {
    if (config.graph !== "planned") missing.push('graph is not "planned" in confluence-import.json.');
    const vocabulary = (await loadPhaseIssues(gh)).Vocabulary;
    if (phaseStatus(vocabulary) !== "done") {
      missing.push(vocabulary
        ? `The Vocabulary pull request has not merged (Vocabulary sub-issue #${vocabulary.number} is ${vocabulary.state}).`
        : "The Vocabulary pull request has not merged (Vocabulary has no sub-issue).");
    }
    const list = await loadMasterList({ gh, division: config.divisions[0], tooling });
    if (!list.available) missing.push(`The RelationshipMasterList is unavailable: ${list.reason}`);
  }
  return missing;
}
