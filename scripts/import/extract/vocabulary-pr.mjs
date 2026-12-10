// Publishing the reviewed vocabulary (C11, B67, B68): validated before any GitHub call, then committed on
// import/vocabulary with its decisions and progress, and proposed in the Vocabulary pull request.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson } from "../lib/canonical-json.mjs";
import { createStageReport } from "../lib/stage-report.mjs";
import { APPROVAL_SCOPE_HEADING, VOCABULARY_APPROVAL_SCOPE } from "../lib/handoff-wording.mjs";
import { fingerprintLine, prFingerprint } from "../lib/fingerprint.mjs";
import { loadPhaseIssues, phaseMarker } from "../gate/tracking.mjs";
import { PROGRESS_FILES, saveProgress } from "./progress.mjs";
import { DECISIONS_FILES, approvedExportRevision, buildVocabularyDecisions } from "./decisions.mjs";
import { affectedTerms, validateVocabulary, writeVocabulary } from "./vocabulary-writer.mjs";
import { graphPlanProblem } from "./graph-plan.mjs";
import { GROUP_CONFIG_FILE } from "../lib/group-config.mjs";
import { isDelivered, parseToolingManifest, TOOLING_MANIFEST_FILE } from "../lib/tooling-manifest.mjs";

/** The branch the Vocabulary pull request is opened from. */
export const VOCABULARY_BRANCH = "import/vocabulary";

/** A Markdown link to a cited page at a revision, with its line range when given. */
function pageLink(citation, repoUrl, revision) {
  const url = `${repoUrl}/blob/${revision}/${citation.path}`;
  if (!citation.lines) return `[${citation.path}](${url})`;
  const [a, b] = citation.lines;
  return `[${citation.path} lines ${a}–${b}](${url}#L${a}-L${b})`;
}

/**
 * The Vocabulary pull request body (B67): the phase marker, the closing line, the export revision, one line per term with its definition and its supporting pages linked at the export revision, and the approval scope.
 * @param {{decisions: import("./decisions.mjs").VocabularyDecision[], definitions: Record<string, string>, phaseIssue: number, exportRevision: string, repoUrl: string, fingerprint?: string}} input Decisions, definitions by term, the Vocabulary sub-issue, the export revision, the repository URL and, when known, the AI fingerprint for the footer.
 * @returns {string} Markdown.
 */
export function renderVocabularyPrBody({ decisions, definitions, phaseIssue, exportRevision, repoUrl, fingerprint }) {
  const terms = decisions.map((d) => `- **${d.term}**: ${definitions[d.term] ?? ""} Supporting pages: ${d.evidenceBasis.map((c) => pageLink(c, repoUrl, exportRevision)).join(", ")}`);
  const parts = [
    phaseMarker("Vocabulary"),
    `Closes #${phaseIssue}`,
    "## Reviewed vocabulary",
    `Export revision: \`${exportRevision.slice(0, 7)}\``,
    terms.join("\n"),
    `${APPROVAL_SCOPE_HEADING}\n\n${VOCABULARY_APPROVAL_SCOPE}`,
  ];
  if (fingerprint) parts.push(fingerprintLine(fingerprint));
  return `${parts.join("\n\n")}\n`;
}

/**
 * Publishes the vocabulary (B67, B68):
 * 0. When Graph is offered (import/tooling.json), refuse before writing anything until the owner team's GraphPlan is recorded (B84).
 * 1. Write the vocabulary and validate it; on failure stop with a failed report naming the checks and affected terms, leaving the working tree as a draft.
 * 2. Write the decisions.
 * 3. Commit the Turtle, the Markdown, ontology.config.json, the progress file, the decisions and, when Graph is offered, confluence-import.json on VOCABULARY_BRANCH, then push.
 * 4. Open the pull request with `gh pr create`, its body ending with the AI-Fingerprint footer.
 * @param {{cwd: string, git: import("../lib/git.mjs").Git, gh: import("../lib/gh.mjs").Gh, config: import("../lib/group-config.mjs").GroupConfig, progress: import("./progress.mjs").ExtractionProgressData, defaultBranch: string, repoUrl: string}} input Context.
 * @returns {Promise<{published: boolean, prUrl?: string, report: import("../lib/stage-report.mjs").StageReport}>} The result.
 * @throws {Error} When git or gh fails after validation passed.
 */
export async function publishVocabulary({ cwd, git, gh, config, progress, defaultBranch, repoUrl }) {
  const report = (fields) => createStageReport({ stage: "Vocabulary publish", ...fields });
  if (!config.namespace) {
    return { published: false, report: report({ outcome: "failed", summary: "namespace is empty in confluence-import.json, so the vocabulary cannot be written.", nextAction: "Set the group namespace in confluence-import.json, then publish again", role: "owner team" }) };
  }
  const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
  const tooling = existsSync(toolingPath) ? parseToolingManifest(readFileSync(toolingPath, "utf8")) : null;
  const graphProblem = graphPlanProblem({ tooling, config });
  if (graphProblem) {
    return { published: false, report: report({ outcome: "failed", summary: graphProblem, nextAction: "Ask the owner team whether Graph is planned or skipped for this group, then record it and publish again", role: "owner team" }) };
  }
  const graphOffered = tooling !== null && isDelivered(tooling, "Graph");
  const accepted = Object.values(progress.accepted);
  if (accepted.length === 0) {
    return { published: false, report: report({ outcome: "failed", summary: "No term has been accepted, so there is no vocabulary to publish.", nextAction: "Accept terms with the owner team, then publish", role: "owner team" }) };
  }

  const { ttlPath } = await writeVocabulary({ cwd, accepted, namespace: config.namespace, projectName: config.group.slug });
  const validation = await validateVocabulary({ cwd });
  if (!validation.ok) {
    return {
      published: false,
      report: report({
        outcome: "failed",
        summary: "The vocabulary failed validation, so no pull request was opened. The draft is in the working tree for review.",
        affected: [...validation.failures.map((f) => f.check), ...affectedTerms(validation.failures).map((name) => `term ${name}`)],
        nextAction: "Decide with the owner team how to resolve the failing check, then publish again",
        role: "owner team",
      }),
    };
  }

  const phaseIssue = (await loadPhaseIssues(gh)).Vocabulary;
  if (!phaseIssue) {
    return { published: false, report: report({ outcome: "failed", summary: "The repository has no Vocabulary sub-issue, so the pull request would close nothing.", nextAction: "Create the tracking issues with the confluence-import bootstrap, then publish again", role: "operator" }) };
  }
  // The remote default branch is what reviewers merged; a local branch may be behind it.
  const base = await git.run("rev-parse", "--verify", "--quiet", `origin/${defaultBranch}`).then(() => `origin/${defaultBranch}`, () => defaultBranch);
  const exportRevision = await approvedExportRevision(git, base);
  const record = buildVocabularyDecisions({ accepted, exportRevision });
  const decisionsFile = join(cwd, DECISIONS_FILES.Vocabulary);
  mkdirSync(dirname(decisionsFile), { recursive: true });
  writeFileSync(decisionsFile, canonicalJson(record));
  saveProgress(cwd, progress);

  const kitConfig = "ontology.config.json";
  const configChanged = (await git.run("status", "--porcelain", "--", kitConfig)) !== "";
  await git.run("checkout", "-b", VOCABULARY_BRANCH);
  await git.run("add", ttlPath, "docs/ontology.md", PROGRESS_FILES.Vocabulary, DECISIONS_FILES.Vocabulary, ...(configChanged ? [kitConfig] : []), ...(graphOffered ? [GROUP_CONFIG_FILE] : []));
  await git.run("commit", "-m", "import(vocabulary): reviewed vocabulary for review");
  await git.run("push", "-u", "origin", VOCABULARY_BRANCH);

  const fingerprint = await prFingerprint({ cwd, base, head: "HEAD" });
  const definitions = Object.fromEntries(accepted.map((t) => [t.canonicalName, t.definition]));
  const bodyFile = join(cwd, ".git", "vocabulary-pr-body.md");
  writeFileSync(bodyFile, renderVocabularyPrBody({ decisions: record.decisions, definitions, phaseIssue: phaseIssue.number, exportRevision, repoUrl, fingerprint }));
  const prUrl = (await gh.run(["pr", "create", "--repo", gh.repo, "--base", defaultBranch, "--head", VOCABULARY_BRANCH, "--title", "Import: Vocabulary", "--body-file", bodyFile])).trim();
  return {
    published: true,
    prUrl,
    report: report({
      outcome: "succeeded",
      summary: `Published ${accepted.length} accepted term${accepted.length === 1 ? "" : "s"} on ${VOCABULARY_BRANCH} against Export revision ${exportRevision.slice(0, 7)}.`,
      outputs: [prUrl],
      nextAction: "Review the terms and their evidence, then approve the Vocabulary pull request",
      role: "owner team",
    }),
  };
}
