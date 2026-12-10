#!/usr/bin/env node
// The import-vocabulary helper CLI (C11): the rules the Copilot skill must not decide for itself. It checks
// the preconditions before reading content/, offers and steers TermProposals, records ambiguities and
// questions, and saves the ExtractionProgress after every change so a new session resumes from disk.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { loadGroupConfig } from "./import/lib/group-config.mjs";
import { MANIFEST_PATH, parseManifest } from "./import/export/manifest.mjs";
import { checkExtractionPreconditions } from "./import/extract/preflight.mjs";
import { loadProgress, saveProgress } from "./import/extract/progress.mjs";
import { markPagesDone, nextBatch, pageGaps } from "./import/extract/batches.mjs";
import { offerProposals } from "./import/extract/proposals.mjs";
import { applySteering } from "./import/extract/steering.mjs";
import { addAmbiguity, addQuestion, closeAmbiguity, closeQuestion } from "./import/extract/questions.mjs";
import { formatResume, resumeSummary } from "./import/extract/resume.mjs";
import { checkNamespaceAvailability } from "./import/extract/namespace-check.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { publishVocabulary } from "./import/extract/vocabulary-pr.mjs";
import { loadKit } from "./import/extract/vocabulary-writer.mjs";
import { checkDeclaredNamespace } from "./import/gate/vocabulary-checks.mjs";
import { setGraphPlan } from "./import/extract/graph-plan.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "./import/lib/tooling-manifest.mjs";

const PHASE = "Vocabulary";
const USAGE = `Usage: node scripts/import-vocabulary.mjs <command> [options]
Commands: namespace-check | preflight | resume | next-batch [--size n] | offer --file <json> | steer --file <json> | done --pages <p1,p2>
          ambiguity --file <json> | close-ambiguity --id <a-n> --kind decided|deferred --text <t>
          question --file <json> | close-question --id <q-n> --kind resolved|deferred --text <t>
          graph-plan --value planned|skipped | publish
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

/**
 * The namespace-check command (B65, B85): reports each target division's result, and any of the group's own declarations outside its namespace, through a stage report.
 * @returns {Promise<number>} 1 on a clash or an own-declaration problem, 2 when the namespace is empty, 0 otherwise.
 */
async function namespaceCheck({ config, gh, repo, cwd, stdout, env }) {
  const emit = (fields) => emitStageReport(createStageReport({ stage: "Namespace check", ...fields }), { stdout, env });
  if (!config.namespace) {
    emit({ outcome: "failed", summary: "namespace is empty in confluence-import.json, so there is nothing to check.", nextAction: "Set the group namespace in confluence-import.json", role: "owner team" });
    return 2;
  }
  const own = await ownDeclarationProblems(cwd, config.namespace);
  const result = await checkNamespaceAvailability({ namespace: config.namespace, divisions: config.divisions, repo, gh });
  const results = result.status === "checked" ? result.results : [];
  const clash = results.some((r) => r.result === "clash");
  const unavailable = results.some((r) => r.result === "unavailable");
  const failed = clash || own.length > 0;
  const summary = result.status === "unchecked"
    ? result.message
    : `Checked ${config.namespace} against ${results.length} target division catalog${results.length === 1 ? "" : "s"}. The check is advisory and reserves nothing.`;
  emit({
    outcome: failed ? "failed" : unavailable ? "pending" : "succeeded",
    summary,
    affected: [...results.map((r) => `${r.division}: ${r.result} — ${r.detail}`), ...own],
    ...(failed ? { nextAction: "Choose another namespace in confluence-import.json, or agree it with the division stewards", role: "owner team" }
      : unavailable ? { nextAction: "Retry when the catalog can be read", role: "owner team" } : {}),
  });
  return failed ? 1 : 0;
}

/** The group's own declarations checked against its namespace (B85, B66), when the ontology kit and its Turtle are present. */
async function ownDeclarationProblems(cwd, namespace) {
  const configPath = join(cwd, "ontology.config.json");
  if (!existsSync(configPath) || !existsSync(join(cwd, "scripts/owl-ontology.mjs"))) return [];
  const kit = await loadKit(cwd);
  const kitConfig = JSON.parse(readFileSync(configPath, "utf8"));
  const ttlFile = join(cwd, kit.ttlPathFor(kitConfig.ontologyPath));
  if (!existsSync(ttlFile)) return [];
  return checkDeclaredNamespace({ ttlText: readFileSync(ttlFile, "utf8"), namespace, kitNamespace: kitConfig.namespaceUri, parseTurtle: kit.parseTurtle });
}

/**
 * CLI used by the import-vocabulary skill: `node scripts/import-vocabulary.mjs <command> [options]`.
 * Commands:
 * - namespace-check: the advisory check of the namespace against the target divisions' catalogs (B65, B85); it needs no preflight
 * - preflight
 * - resume
 * - next-batch [--size n] (default 10)
 * - offer --file <json array>
 * - steer --file <json op>
 * - done --pages <comma-separated paths>
 * - ambiguity --file <json>
 * - close-ambiguity --id <a-n> --kind decided|deferred --text <t>
 * - question --file <json>
 * - close-question --id <q-n> --kind resolved|deferred --text <t>
 * - graph-plan --value planned|skipped: records the owner team's Graph decision in confluence-import.json when Graph is offered (B84); it needs no preflight
 * - publish: writes and validates the vocabulary, then opens the Vocabulary pull request (B67, B68)
 *
 * Every command except namespace-check, graph-plan and preflight first runs the preflight and stops with exit 2 before reading content/ when it fails (B19). Each state-changing command saves progress before printing its JSON result (Q5).
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: import("./import/lib/gh.mjs").Gh, stdout?: {write(t: string): unknown}}} options Context.
 * @returns {Promise<number>} 0 done, 1 refused or invalid input, 2 preconditions failed or an error.
 */
export async function main({ argv, cwd, env, gh, stdout = process.stdout }) {
  const [command, ...rest] = argv;
  const option = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return null;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) throw new InputError(`${name} needs a value`);
    return value;
  };
  const required = (name) => option(name) ?? (() => { throw new InputError(`${command} needs ${name}`); })();
  const readJson = (name) => {
    const path = required(name);
    try {
      return JSON.parse(readFileSync(join(cwd, path), "utf8"));
    } catch (error) {
      throw new InputError(`${path} is not readable JSON: ${error.message}`);
    }
  };
  const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  const COMMANDS = ["namespace-check", "preflight", "resume", "next-batch", "offer", "steer", "done", "ambiguity", "close-ambiguity", "question", "close-question", "graph-plan", "publish"];
  if (!COMMANDS.includes(command)) {
    stdout.write(USAGE);
    return 2;
  }

  try {
    const config = loadGroupConfig(cwd);
    const repo = gh ? null : env.GITHUB_REPOSITORY ?? (await ghRepoFromGit(cwd));
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });

    if (command === "namespace-check") return await namespaceCheck({ config, gh: ghClient, repo: repo ?? ghClient.repo, cwd, stdout, env });
    if (command === "graph-plan") {
      const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
      if (!existsSync(toolingPath)) throw new InputError(`${TOOLING_MANIFEST_FILE} is missing, so this repository was not bootstrapped`);
      const result = setGraphPlan({ cwd, value: required("--value"), tooling: parseToolingManifest(readFileSync(toolingPath, "utf8")) });
      print(result);
      return "refused" in result ? 1 : 0;
    }

    const missing = await checkExtractionPreconditions({ config, gh: ghClient, phase: PHASE });
    if (command === "preflight") {
      print({ ready: missing.length === 0, missing });
      return missing.length ? 2 : 0;
    }
    if (missing.length) {
      stdout.write(`import-vocabulary: extraction cannot start; nothing in content/ was read.\n${missing.map((m) => `- ${m}`).join("\n")}\n`);
      return 2;
    }

    const manifest = parseManifest(readFileSync(join(cwd, MANIFEST_PATH), "utf8"));
    const gaps = pageGaps(manifest);
    const lineCount = lineCounter(cwd);
    const progress = loadProgress(cwd, PHASE);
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
        return outcome(offerProposals(progress, readJson("--file"), gaps, lineCount));
      case "steer":
        return outcome(applySteering(progress, readJson("--file"), gaps, lineCount));
      case "done": {
        const paths = required("--pages").split(",").map((p) => p.trim()).filter(Boolean);
        try {
          markPagesDone(progress, paths, manifest);
        } catch (error) {
          throw new InputError(error.message);
        }
        saveProgress(cwd, progress);
        print({ pagesDone: progress.pagesDone.length, totalPages: gaps.size });
        return 0;
      }
      case "ambiguity":
        return outcome(addAmbiguity(progress, readJson("--file")));
      case "close-ambiguity":
        return outcome(closeAmbiguity(progress, required("--id"), { kind: required("--kind"), text: required("--text") }));
      case "question":
        return outcome(addQuestion(progress, readJson("--file")));
      case "close-question":
        return outcome(closeQuestion(progress, required("--id"), { kind: required("--kind"), text: required("--text") }));
      case "publish": {
        const repoName = repo ?? ghClient.repo;
        const info = await ghClient.api(ghClient.repoPath("")).catch(() => null);
        const defaultBranch = env.DEFAULT_BRANCH ?? info?.default_branch ?? "main";
        await createGit({ cwd }).run("fetch", "origin", defaultBranch).catch(() => {});
        const result = await publishVocabulary({
          cwd, git: createGit({ cwd }), gh: ghClient, config, progress, defaultBranch,
          repoUrl: `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repoName}`,
        });
        emitStageReport(result.report, { stdout, env });
        return result.published ? 0 : 1;
      }
      default:
        return 2;
    }
  } catch (error) {
    stdout.write(`import-vocabulary: ${error.message}\n`);
    return error instanceof InputError ? 1 : 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
