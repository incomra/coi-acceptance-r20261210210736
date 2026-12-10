#!/usr/bin/env node
// The import-graph helper CLI (C12): the rules the import-graph skill must not decide for itself. It checks
// the preconditions before reading content/, offers and steers GraphClaims, records conflicts, relationship
// proposals and questions, and saves the Graph ExtractionProgress after every change so a new session resumes.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { loadGroupConfig } from "./import/lib/group-config.mjs";
import { describeMasterListSource, loadMasterList as defaultLoadMasterList } from "./import/lib/master-list.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "./import/lib/tooling-manifest.mjs";
import { loadPhaseIssues } from "./import/gate/tracking.mjs";
import { MANIFEST_PATH, parseManifest } from "./import/export/manifest.mjs";
import { checkExtractionPreconditions } from "./import/extract/preflight.mjs";
import { loadProgress, saveProgress } from "./import/extract/progress.mjs";
import { markPagesDone, nextBatch, pageGaps } from "./import/extract/batches.mjs";
import { addQuestion, closeQuestion } from "./import/extract/questions.mjs";
import { formatResume, resumeSummary } from "./import/extract/resume.mjs";
import { closeSkippedGraph } from "./import/graph/close-skipped.mjs";
import { offerClaims, vocabularyTerms } from "./import/graph/claims.mjs";
import { applyClaimSteering } from "./import/graph/steering.mjs";
import { addConflict, closeConflict } from "./import/graph/conflicts.mjs";
import { draftRelationshipProposal, updateProposal } from "./import/graph/held.mjs";
import { publishGraph } from "./import/graph/publish.mjs";
import { emitStageReport } from "./import/lib/stage-report.mjs";

const PHASE = "Graph";
const COMMANDS = ["close-skipped", "preflight", "resume", "next-batch", "offer", "steer", "done", "conflict", "close-conflict",
  "question", "close-question", "propose-relationship", "proposal-status", "publish"];
const USAGE = `Usage: node scripts/import-graph.mjs <command> [options]
Commands: preflight | resume | next-batch [--size n] | offer --file <json> | steer --file <json> | done --pages <p1,p2>
          conflict --file <json> | close-conflict --id <a-n> --kind decided|deferred --text <t> [--keep <c-1,c-2>]
          question --file <json> | close-question --id <q-n> --kind resolved|deferred --text <t>
          propose-relationship --relationship <name> --definition <text> --claims <c-1,c-2>
          proposal-status --id <r-n> --status submitted|merged|rejected|deferred [--reference <url>]
          close-skipped | publish
`;

/** Invalid input from the caller: exit 1 with the message. */
class InputError extends Error {}

/** Reads "owner/name" from the origin remote URL. */
async function ghRepoFromGit(cwd) {
  const url = await createGit({ cwd }).run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/** The number of lines in a page file, or 0 when it is missing. */
function lineCounter(cwd) {
  return (path) => {
    const file = join(cwd, path);
    if (!existsSync(file)) return 0;
    const text = readFileSync(file, "utf8");
    if (text === "") return 0;
    return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  };
}

/** The group's vocabulary Turtle: the kit's ontologyPath with .ttl in place of .md. */
function readVocabularyTtl(cwd) {
  const kitConfigPath = join(cwd, "ontology.config.json");
  const ontologyPath = existsSync(kitConfigPath) ? JSON.parse(readFileSync(kitConfigPath, "utf8")).ontologyPath ?? "docs/ontology.md" : "docs/ontology.md";
  const ttl = join(cwd, ontologyPath.replace(/\.md$/, ".ttl"));
  return existsSync(ttl) ? readFileSync(ttl, "utf8") : "";
}

/**
 * CLI used by the import-graph skill; the same contract as import-vocabulary's main, on the Graph progress file (B29, Q5).
 * Commands:
 * - preflight: the Graph preconditions (B26)
 * - resume, next-batch [--size n], done --pages <paths>
 * - offer --file <json array of claims>: listed relationships are offered, unlisted ones held (B27, B28)
 * - steer --file <json op>: accept, drop, set-citations or set-conditions (B54, B56)
 * - conflict --file <{claims, summary}>, close-conflict --id --kind decided|deferred --text [--keep ids] (B56)
 * - question --file <json>, close-question --id --kind resolved|deferred --text
 * - propose-relationship --relationship --definition --claims <ids>: drafts import/relationship-proposals/<name>.md (B28)
 * - proposal-status --id --status submitted|merged|rejected|deferred [--reference url]
 * - close-skipped: closes the Graph sub-issue as not planned when graph is "skipped" (B25); it needs no preflight
 * - publish: writes the source graph, the decisions and the progress, runs the kit's check, commits the source and then the generated view, and opens the Graph pull request (B30); exit 0 when published, 2 otherwise
 *
 * Every command except close-skipped and preflight first runs the preflight and stops with exit 2 before reading content/ when it fails (B26). Each state-changing command saves progress before printing its JSON result (Q5).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, loadMasterList?: Function, stdout?: {write(t: string): unknown}}} options Context; loadMasterList is injectable for tests.
 * @returns {Promise<number>} 0 done, 1 refused or invalid input, 2 preconditions failed or an error.
 */
export async function main({ argv, cwd, env, gh, loadMasterList = defaultLoadMasterList, stdout = process.stdout }) {
  const [command, ...rest] = argv;
  const option = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return null;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) throw new InputError(`${name} needs a value`);
    return value;
  };
  const required = (name) => option(name) ?? (() => { throw new InputError(`${command} needs ${name}`); })();
  const list = (name) => required(name).split(",").map((v) => v.trim()).filter(Boolean);
  const readJson = (name) => {
    const path = required(name);
    try {
      return JSON.parse(readFileSync(join(cwd, path), "utf8"));
    } catch (error) {
      throw new InputError(`${path} is not readable JSON: ${error.message}`);
    }
  };
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  if (!COMMANDS.includes(command)) {
    stdout.write(USAGE);
    return 2;
  }

  try {
    const config = loadGroupConfig(cwd);
    const repo = gh ? null : env.GITHUB_REPOSITORY ?? (await ghRepoFromGit(cwd));
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });

    if (command === "close-skipped") {
      const result = await closeSkippedGraph({ gh: ghClient, config, phaseIssues: await loadPhaseIssues(ghClient) });
      print(result);
      return "closed" in result ? 0 : 1;
    }

    const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
    const tooling = existsSync(toolingPath) ? parseToolingManifest(readFileSync(toolingPath, "utf8")) : null;
    const missing = await checkExtractionPreconditions({ config, gh: ghClient, phase: PHASE, tooling, loadMasterList });
    if (command === "preflight") {
      if (!missing.length) {
        const list = await loadMasterList({ gh: ghClient, division: config.divisions[0], tooling });
        if (list.source) stdout.write(`Read the RelationshipMasterList from ${describeMasterListSource(list.source)}.\n`);
      }
      print({ ready: missing.length === 0, missing });
      return missing.length ? 2 : 0;
    }
    if (missing.length) {
      stdout.write(`import-graph: extraction cannot start; nothing in content/ was read.\n${missing.map((m) => `- ${m}`).join("\n")}\n`);
      return 2;
    }

    const manifest = parseManifest(readFileSync(join(cwd, MANIFEST_PATH), "utf8"));
    const gaps = pageGaps(manifest);
    const progress = loadProgress(cwd, PHASE);
    const masterList = await loadMasterList({ gh: ghClient, division: config.divisions[0], tooling });
    const ctx = {
      terms: vocabularyTerms(readVocabularyTtl(cwd)), relationships: masterList.relationships ?? new Map(), retired: masterList.retired ?? new Map(),
      gaps, lineCount: lineCounter(cwd),
    };
    const outcome = (result) => {
      const refused = "refused" in result || (result.rejected?.length ?? 0) > 0;
      if (!("refused" in result)) saveProgress(cwd, progress);
      print(result);
      return refused ? 1 : 0;
    };

    switch (command) {
      case "resume": {
        const summary = resumeSummary(progress, gaps.size);
        print({ ...summary, markdown: formatResume(summary) });
        return 0;
      }
      case "next-batch": {
        const size = Number(option("--size") ?? 10);
        if (!Number.isInteger(size) || size < 1) throw new InputError("--size must be a whole number of at least 1");
        print(nextBatch({ manifest, progress, size }));
        return 0;
      }
      case "offer":
        return outcome(offerClaims(progress, readJson("--file"), ctx));
      case "steer":
        return outcome(applyClaimSteering(progress, readJson("--file"), ctx));
      case "done": {
        try {
          markPagesDone(progress, list("--pages"), manifest);
        } catch (error) {
          throw new InputError(error.message);
        }
        saveProgress(cwd, progress);
        print({ pagesDone: progress.pagesDone.length, totalPages: gaps.size });
        return 0;
      }
      case "conflict":
        return outcome(addConflict(progress, readJson("--file")));
      case "close-conflict": {
        const keep = option("--keep");
        return outcome(closeConflict(progress, required("--id"), { kind: required("--kind"), text: required("--text"), ...(keep ? { keep: keep.split(",").map((v) => v.trim()) } : {}) }));
      }
      case "question":
        return outcome(addQuestion(progress, readJson("--file")));
      case "close-question":
        return outcome(closeQuestion(progress, required("--id"), { kind: required("--kind"), text: required("--text") }));
      case "propose-relationship": {
        if (!config.divisions[0]) throw new InputError("confluence-import.json names no target divisions, so there is no division to propose to");
        let result;
        try {
          result = draftRelationshipProposal({ cwd, progress, relationship: required("--relationship"), definition: required("--definition"), claims: list("--claims"), primaryDivision: config.divisions[0] });
        } catch (error) {
          throw error instanceof InputError ? error : new InputError(error.message);
        }
        return outcome(result);
      }
      case "proposal-status": {
        let result;
        try {
          const reference = option("--reference");
          result = updateProposal(progress, required("--id"), { status: required("--status"), ...(reference ? { reference } : {}) });
        } catch (error) {
          throw error instanceof InputError ? error : new InputError(error.message);
        }
        return outcome(result);
      }
      case "publish": {
        const repoName = repo ?? ghClient.repo;
        const info = await ghClient.api(ghClient.repoPath("")).catch(() => null);
        const defaultBranch = env.DEFAULT_BRANCH ?? info?.default_branch ?? "main";
        await createGit({ cwd }).run("fetch", "origin", defaultBranch).catch(() => {});
        const result = await publishGraph({
          cwd, git: createGit({ cwd }), gh: ghClient, config, tooling, progress, defaultBranch,
          repoUrl: `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repoName}`, loadMasterList,
        });
        emitStageReport(result.report, { stdout, env });
        return result.published ? 0 : 2;
      }
      default:
        return 2;
    }
  } catch (error) {
    stdout.write(`import-graph: ${error.message}\n`);
    return error instanceof InputError ? 1 : 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
