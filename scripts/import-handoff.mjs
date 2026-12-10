#!/usr/bin/env node
// The reader handoff command (C10, ADR 0004): `node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> [--revision <rev>] [--json]`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { parseManifest, MANIFEST_PATH } from "./import/export/manifest.mjs";
import { describeManifest, describePage, traceArtefact } from "./import/handoff/trace.mjs";
import { termTraceGaps, traceTerm } from "./import/handoff/trace-term.mjs";
import { traceClaim } from "./import/handoff/trace-claim.mjs";

/** Reads "owner/name" from env or from the origin remote URL. */
async function repositoryOf(env, git) {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const url = await git.run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/** The --term handoff (B75): prints the term's trace and returns 0 only when it is complete. */
async function termHandoff({ term, revision, json, cwd, env, gh, git, stdout }) {
  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const trace = await traceTerm({ git: gitClient, gh: gh ?? createGh({ repo }), term, revision });
    const gaps = termTraceGaps(trace);
    if (json) {
      stdout.write(`${JSON.stringify({ trace, gaps }, null, 2)}\n`);
    } else {
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: trace.decision
          ? `${term} is declared at ${trace.ttl.revision.slice(0, 7)} and was accepted for: ${trace.decision.rationale} Its evidence is ${trace.evidence.length} page${trace.evidence.length === 1 ? "" : "s"} at Export revision ${(trace.exportRevision ?? "").slice(0, 7)}.`
          : `${term} has no ReviewDecision at ${trace.ttl.revision.slice(0, 7)}.`,
        outputs: [...(trace.ttl.pullRequest ? [trace.ttl.pullRequest.url] : []), ...trace.evidence.map((e) => `${e.path}: ${e.url} (version ${e.version})`)],
        affected: [...gaps, ...trace.limitations.map((l) => `limitation: ${l}`)],
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

/** The --claim handoff (B86): prints the claim's trace as JSON; 0 when it has a decision, 1 when it has none, 2 on error. */
async function claimHandoff({ claimId, revision, cwd, env, gh, git, stdout }) {
  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const trace = await traceClaim({ git: gitClient, gh: gh ?? createGh({ repo }), claimId, revision });
    stdout.write(`${JSON.stringify({ trace }, null, 2)}\n`);
    return trace.decision ? 0 : 1;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

/**
 * CLI: `node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> [--revision <rev>] [--json]`. It prints the trace with the manifest or page description, or an accepted term's trace (B75), as a stage report or as JSON.
 * With --claim it prints a published claim's trace as JSON (B86), and exits 0 when the claim has a decision, 1 when it has none and 2 on error.
 * With --term it exits 0 only when the decision exists, both forms trace to the same approved pull request with an approval on its head, and every evidence page was found.
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, git?: object, stdout?: {write(t: string): unknown}}} options Context.
 * @returns {Promise<number>} 0 when a merged pull request, an approval on its head and the scope statement are found; 1 otherwise; 2 on error.
 */
export async function main({ argv, cwd, env, gh, git, stdout = process.stdout }) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1] ?? null;
  };
  const path = option("--path");
  const term = option("--term");
  const claimId = option("--claim");
  const revision = option("--revision") ?? "HEAD";
  const json = argv.includes("--json");
  if (!path && !term && !claimId) {
    stdout.write("Usage: node scripts/import-handoff.mjs --path <file> | --term <name> | --claim <id> [--revision <rev>] [--json]\n");
    return 2;
  }
  if (claimId) return claimHandoff({ claimId, revision, cwd, env, gh, git, stdout });
  if (term) return termHandoff({ term, revision, json, cwd, env, gh, git, stdout });

  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });
    const trace = await traceArtefact({ git: gitClient, gh: ghClient, path, revision });
    const text = (await gitClient.show(trace.revision, path)) ?? readFileSync(join(cwd, path), "utf8");
    const description = path === MANIFEST_PATH ? describeManifest(parseManifest(text))
      : path.startsWith("content/") && path.endsWith(".md") ? describePage(text) : null;

    const gaps = [];
    if (!trace.pullRequest) gaps.push(`${path} has no merged pull request for commit ${trace.commit}`);
    else {
      if (!trace.approvalCoversMergedHead) gaps.push(`pull request #${trace.pullRequest.number} has no approval on its merged head ${trace.pullRequest.headSha}`);
      if (!trace.scopeStated) gaps.push(`pull request #${trace.pullRequest.number} does not state the approval scope for its phase`);
    }

    if (json) {
      stdout.write(`${JSON.stringify({ trace, description }, null, 2)}\n`);
    } else {
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: trace.pullRequest
          ? `${path} at ${trace.revision.slice(0, 7)} was introduced by ${trace.commit.slice(0, 7)}, merged in pull request #${trace.pullRequest.number} (${trace.phase ?? "no phase marker"}).`
          : `${path} at ${trace.revision.slice(0, 7)} was last changed by ${trace.commit.slice(0, 7)}, which no merged pull request introduced.`,
        outputs: trace.pullRequest ? [trace.pullRequest.url] : [],
        affected: gaps,
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
