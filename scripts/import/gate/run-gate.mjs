// The ImportGate runner (C9, ADR 0003). It runs from the pull request's base commit and reads the head
// only as data, so a pull request cannot change the checks it is judged by.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GROUP_CONFIG_FILE, parseGroupConfig } from "../lib/group-config.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "../lib/tooling-manifest.mjs";
import { parseManifest, MANIFEST_PATH } from "../export/manifest.mjs";
import { loadPhaseIssues, phaseStatus } from "./tracking.mjs";
import { closingIssueNumbers, identifyPhase } from "./identify.mjs";
import { checkPhaseOrder } from "./order.mjs";
import { checkExport, exportRevision } from "./export-checks.mjs";
import { checkFixedSelection } from "./selection-check.mjs";
import { changeOverview, findReplacement, renderExportSummary } from "./summary.mjs";
import { checkVocabulary } from "./vocabulary-checks.mjs";
import { loadKit } from "../lib/ontology-kit.mjs";
import { describeMasterListSource, loadDivisionNamespace, loadMasterList } from "../lib/master-list.mjs";
import { loadGraphKit } from "../lib/graph-kit.mjs";
import { DECLARATION_FILE } from "../lib/division-relationships.mjs";
import { CLAIMS_FILE_NAME, checkGraphRelationships, graphSourceNote } from "./graph-checks.mjs";
import { isDelivered } from "../lib/tooling-manifest.mjs";
import { checkGraphDecision } from "./graph-decision.mjs";
import { checkJoin } from "./join-checks.mjs";
import { MEMBERSHIP_FILE } from "../lib/division-relationships.mjs";

/**
 * @typedef {object} PhaseCheckContext
 * @property {import("../lib/gh.mjs").Gh} gh Wrapper.
 * @property {import("../lib/git.mjs").Git} git Wrapper on the base checkout.
 * @property {string} cwd Base checkout.
 * @property {string} baseSha Base commit.
 * @property {string} headSha Head commit.
 * @property {string} repoUrl Repository web URL.
 * @property {import("../lib/group-config.mjs").GroupConfig|null} headConfig Head config, or null when unreadable.
 * @property {import("../lib/tooling-manifest.mjs").ToolingManifest} tooling Base tooling manifest.
 * @property {Partial<Record<string, import("./tracking.mjs").PhaseIssue>>} phaseIssues Phase issues.
 * @property {string[]} labels Pull request labels.
 * @property {string|null} body Pull request body.
 */

/**
 * The phase-specific checks, keyed by phase: Export, Vocabulary, Graph and Join.
 * Vocabulary loads the ontology kit from the base checkout, so the gate parses with the kit at base. When Graph is offered it also checks the Graph decision against the primary division's master list (B84).
 * Graph resolves each relationship in the head's claims file by the division's rules against the list at the division's current commit, checks the relationship-name declaration, and names the commit it read (B31, ADR 0007, ADR 0008). It runs neither the kit's source graph check nor a refresh-record check: the kit's source-graph-check workflow does both.
 * Join reads the head membership file, Turtle and kit config like the Vocabulary check, and checks them against the head group config (B42, B66).
 * @type {Record<string, (ctx: PhaseCheckContext) => Promise<{problems: string[], notes: string[], sections: string[]}>>}
 */
export const PHASE_CHECKS = {
  async Export(ctx) {
    const text = await ctx.git.show(ctx.headSha, MANIFEST_PATH);
    if (text === null) return { problems: [`${MANIFEST_PATH} is missing at the head commit.`], notes: [], sections: [] };
    let manifest;
    try {
      manifest = parseManifest(text);
    } catch (error) {
      return { problems: [`${MANIFEST_PATH} does not parse at the head commit: ${error.message}`], notes: [], sections: [] };
    }
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    const revision = await exportRevision(ctx.git, ctx.headSha);
    const { problems, notes } = checkExport({ manifest, config: ctx.headConfig, labels: ctx.labels, body: ctx.body, exportRevision: revision });
    const sections = [renderExportSummary(manifest)];
    const replacement = await findReplacement(ctx.git, ctx.baseSha, ctx.headSha);
    if (replacement) sections.push(await changeOverview({ git: ctx.git, ...replacement, repoUrl: ctx.repoUrl }));
    return { problems, notes, sections };
  },
  async Vocabulary(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    try {
      kit = await loadKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so the Vocabulary cannot be checked.`], notes: [], sections: [] };
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    const ttlPath = kit.ttlPathFor(kitConfig?.ontologyPath ?? "docs/ontology.md");
    const ttlText = await ctx.git.show(ctx.headSha, ttlPath);
    const { problems, notes } = checkVocabulary({ config: ctx.headConfig, ttlText, kitConfig, parseTurtle: kit.parseTurtle, tooling: ctx.tooling, ttlPath });
    const graphDelivered = isDelivered(ctx.tooling, "Graph");
    if (graphDelivered) {
      const masterList = ctx.headConfig.graph === "planned" ? await loadMasterList({ gh: ctx.gh, division: ctx.headConfig.divisions[0], tooling: ctx.tooling }) : { available: false };
      problems.push(...checkGraphDecision({ graphDelivered, graph: ctx.headConfig.graph, masterList }));
      if (masterList.available) notes.push(`Read the RelationshipMasterList from ${describeMasterListSource(masterList.source)}.`);
    }
    return { problems, notes, sections: [] };
  },
  async Graph(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    let graphKit;
    try {
      kit = await loadKit(ctx.cwd);
      graphKit = await loadGraphKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so the Graph cannot be checked.`], notes: [], sections: [] };
    }
    const notes = [];
    const division = ctx.headConfig.divisions[0];
    const masterList = await loadMasterList({ gh: ctx.gh, division, tooling: ctx.tooling });
    let divisionNamespace = { unavailable: "the RelationshipMasterList could not be read" };
    if (masterList.available) {
      divisionNamespace = await loadDivisionNamespace({ gh: ctx.gh, division, commit: masterList.source.commit });
      notes.push(graphSourceNote(masterList.source));
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    const root = kitConfig?.sourceGraph?.root ?? "docs/source-knowledge-graph";
    const claimsTtl = await ctx.git.show(ctx.headSha, `${root}/${CLAIMS_FILE_NAME}`);
    const declarationText = await ctx.git.show(ctx.headSha, DECLARATION_FILE);
    const ttlText = await ctx.git.show(ctx.headSha, kit.ttlPathFor(kitConfig?.ontologyPath ?? "docs/ontology.md"));
    const vocabularyNames = ttlText === null ? [] : [...new Set(kit.parseTurtle(ttlText)
      .filter((triple) => triple.predicate === "a" && triple.object === "owl:Class" && triple.subject.startsWith(":"))
      .map((triple) => triple.subject.slice(1)))];
    let problems;
    try {
      problems = checkGraphRelationships({
        claimsTtl, declarationText, vocabularyNames, namespace: kitConfig?.namespaceUri ?? "", masterList, divisionNamespace,
        parseGraphTurtle: graphKit.parseGraphTurtle,
      });
    } catch (error) {
      problems = [`The import's claims file does not parse at the head commit: ${error.message}`];
    }
    return { problems, notes, sections: [] };
  },
  async Join(ctx) {
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    let kit;
    try {
      kit = await loadKit(ctx.cwd);
    } catch (error) {
      return { problems: [`${error.message} on the base branch, so Join cannot be checked.`], notes: [], sections: [] };
    }
    const kitText = await ctx.git.show(ctx.headSha, "ontology.config.json");
    let kitConfig = null;
    try {
      kitConfig = kitText === null ? null : JSON.parse(kitText);
    } catch {
      kitConfig = null;
    }
    if (!kitConfig) return { problems: ["ontology.config.json is missing or invalid at the head commit."], notes: [], sections: [] };
    const ttlPath = kit.ttlPathFor(kitConfig.ontologyPath ?? "docs/ontology.md");
    const problems = checkJoin({
      membershipText: await ctx.git.show(ctx.headSha, MEMBERSHIP_FILE), config: ctx.headConfig, ttlPath,
      ttlText: await ctx.git.show(ctx.headSha, ttlPath), kitNamespace: kitConfig.namespaceUri, parseTurtle: kit.parseTurtle,
    });
    return { problems, notes: [], sections: [] };
  },
};

/** Renders the gate's job summary. */
function renderSummary({ phase, problems, notes, sections }) {
  const parts = [`## Import gate: ${problems.length ? "failed" : "passed"}`, `Phase: ${phase ?? "none (ordinary pull request)"}`];
  if (problems.length) parts.push(`### Problems\n\n${problems.map((p) => `- ${p}`).join("\n")}`);
  if (notes.length) parts.push(`### Notes\n\n${notes.map((n) => `- ${n}`).join("\n")}`);
  parts.push(...sections);
  return `${parts.join("\n\n")}\n`;
}

/**
 * Runs the gate for one pull request from a base checkout.
 * 1. If import/tooling.json is absent at base, pass with a note.
 * 2. The fixed-selection check runs for every pull request.
 * 3. For a phase pull request: the order check, then the phase's checks.
 * @param {{prNumber: number, gh: import("../lib/gh.mjs").Gh, git: import("../lib/git.mjs").Git, cwd: string, baseSha: string, headSha: string, repoUrl: string}} options Context.
 * @returns {Promise<{phase: string|null, problems: string[], notes: string[], summary: string}>} The result; summary is Markdown starting "## Import gate: passed" or "## Import gate: failed".
 */
export async function runGate({ prNumber, gh, git, cwd, baseSha, headSha, repoUrl }) {
  const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
  if (!existsSync(toolingPath)) {
    const notes = [`The import tooling is not installed on the base branch (${TOOLING_MANIFEST_FILE} is absent), so there is nothing to check.`];
    return { phase: null, problems: [], notes, summary: renderSummary({ phase: null, problems: [], notes, sections: [] }) };
  }
  const tooling = parseToolingManifest(readFileSync(toolingPath, "utf8"));
  const basePath = join(cwd, GROUP_CONFIG_FILE);
  const baseConfigText = existsSync(basePath) ? readFileSync(basePath, "utf8") : null;
  const headConfigText = await git.show(headSha, GROUP_CONFIG_FILE);
  let headConfig = null;
  try {
    headConfig = headConfigText === null ? null : parseGroupConfig(headConfigText);
  } catch {
    headConfig = null;
  }

  const pr = (await gh.api(gh.repoPath(`/pulls/${prNumber}`))) ?? {};
  const body = pr.body ?? null;
  const labels = (pr.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
  const phaseIssues = await loadPhaseIssues(gh);
  const closing = await closingIssueNumbers(gh, prNumber);

  const problems = checkFixedSelection({ exportDone: phaseStatus(phaseIssues.Export) === "done", baseConfigText, headConfigText });
  const notes = [];
  const sections = [];
  const phase = identifyPhase({ body, closing, phaseIssues });
  if (phase) {
    const order = checkPhaseOrder({ phase, tooling, phaseIssues, graph: headConfig?.graph, labels });
    problems.push(...order.problems);
    notes.push(...order.notes);
    const check = PHASE_CHECKS[phase];
    if (check) {
      const result = await check({ gh, git, cwd, baseSha, headSha, repoUrl, headConfig, tooling, phaseIssues, labels, body });
      problems.push(...result.problems);
      notes.push(...result.notes);
      sections.push(...result.sections);
    }
  }
  return { phase, problems, notes, summary: renderSummary({ phase, problems, notes, sections }) };
}
