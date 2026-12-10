// TermProposal validation and offering (C11, B20, B18). Every rule a proposal must meet is checked here,
// not left to the extraction agent: a PascalCase name, a definition, synonyms and cited exported pages,
// with line ranges that stay inside the page and never rest on an unconverted placeholder.
import { allocateId } from "./progress.mjs";

/**
 * @typedef {{path: string, lines?: [number, number]}} Citation
 * @typedef {object} TermProposalData
 * @property {string} id "t-<n>".
 * @property {string} canonicalName PascalCase name.
 * @property {string} definition Definition.
 * @property {string[]} synonyms Synonyms found, sorted and unique.
 * @property {Citation[]} supportingPages Supporting exported pages, sorted by path, with optional line ranges.
 * @property {{pages: {path: string, placeholders: string[], skippedAttachments: string[]}[]}|null} partialSource Gaps of supporting pages that have any (B18).
 * @property {"offered"|"accepted"} status Review status.
 * @property {string[]} unresolved Ids of open ambiguities affecting it (B55).
 * @property {{ambiguity: string, decision: string}[]} ambiguityResolutions Decisions or deferrals of closed ambiguities, applied on acceptance.
 * @property {{rationale: string, ambiguityResolutions: {ambiguity: string, decision: string}[], limitations: string[], discussion?: string}|null} decision Filled on acceptance.
 */

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
const noLimit = () => Infinity;

/**
 * Problems with a canonical name, naming the field.
 * @param {unknown} name The name.
 * @returns {string[]} Empty when it is PascalCase.
 */
export function nameProblems(name) {
  return typeof name === "string" && PASCAL_CASE.test(name) ? [] : [`canonicalName must be PascalCase, such as DepotHub (got ${JSON.stringify(name)})`];
}

/**
 * Problems with a definition, naming the field.
 * @param {unknown} definition The definition.
 * @returns {string[]} Empty when it is a non-empty string.
 */
export function definitionProblems(definition) {
  return typeof definition === "string" && definition.trim() ? [] : ["definition is empty"];
}

/**
 * Problems with a list of citations (B20, B18): each must be an exported page, with any line range inside the page and clear of placeholder lines.
 * @param {unknown} pages The citations.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count; defaults to no limit.
 * @returns {string[]} Problems, each starting "supportingPages".
 */
export function citationProblems(pages, gaps, lineCount = noLimit) {
  if (!Array.isArray(pages) || pages.length === 0) return ["supportingPages needs at least one exported page"];
  const problems = [];
  for (const citation of pages) {
    const path = citation?.path;
    if (typeof path !== "string" || !gaps.has(path)) {
      problems.push(`supportingPages: ${JSON.stringify(path)} is not an exported page`);
      continue;
    }
    if (citation.lines === undefined) continue;
    const [start, end] = Array.isArray(citation.lines) ? citation.lines : [];
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end) {
      problems.push(`supportingPages: ${path} has an invalid line range ${JSON.stringify(citation.lines)}; use [start, end] with 1 ≤ start ≤ end`);
      continue;
    }
    const last = lineCount(path);
    if (end > last) problems.push(`supportingPages: line ${end} is beyond the last line (${last}) of ${path}`);
    for (const { macro, line } of gaps.get(path).placeholders) {
      if (line >= start && line <= end) problems.push(`supportingPages: ${path} line ${line} holds an unconverted placeholder (${macro}); cite around it`);
    }
  }
  return problems;
}

/**
 * Validates proposal input (B20, B18):
 * - canonicalName matches /^[A-Z][A-Za-z0-9]*$/;
 * - definition is non-empty;
 * - synonyms is an array of strings;
 * - there is at least one supporting page, each an exported page;
 * - a line range is within 1..n with start ≤ end, and touches no placeholder line.
 * @param {{canonicalName: string, definition: string, synonyms: string[], supportingPages: Citation[]}} input Proposal fields.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count, so a range beyond the last line is refused; defaults to no limit.
 * @returns {string[]} Problems, each naming the field.
 */
export function validateTermProposal(input, gaps, lineCount = noLimit) {
  return [
    ...nameProblems(input?.canonicalName),
    ...definitionProblems(input?.definition),
    ...(Array.isArray(input?.synonyms) && input.synonyms.every((s) => typeof s === "string") ? [] : ["synonyms must be an array of strings"]),
    ...citationProblems(input?.supportingPages, gaps, lineCount),
  ];
}

/**
 * Sorts strings with the default sort and removes duplicates.
 * @param {string[]} values The strings.
 * @returns {string[]} Sorted and unique.
 */
export function sortedUnique(values) {
  return [...new Set(values)].sort();
}

/**
 * Sorts citations by path, then by line range, dropping exact duplicates.
 * @param {Citation[]} pages The citations.
 * @returns {Citation[]} Copies, sorted and unique.
 */
export function sortCitations(pages) {
  const seen = new Set();
  const out = [];
  for (const citation of pages) {
    const copy = citation.lines ? { path: citation.path, lines: [citation.lines[0], citation.lines[1]] } : { path: citation.path };
    const key = JSON.stringify(copy);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(copy);
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.lines?.[0] ?? 0) - (b.lines?.[0] ?? 0)));
}

/**
 * The partial-source marking for a set of supporting pages.
 * @param {Citation[]} supportingPages The pages.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @returns {{pages: {path: string, placeholders: string[], skippedAttachments: string[]}[]}|null} null when no supporting page has gaps.
 */
export function partialSourceFor(supportingPages, gaps) {
  const pages = sortedUnique(supportingPages.map((citation) => citation.path))
    .map((path) => ({ path, gap: gaps.get(path) }))
    .filter(({ gap }) => gap && (gap.placeholders.length || gap.skippedAttachments.length))
    .map(({ path, gap }) => ({ path, placeholders: gap.placeholders.map((p) => p.macro), skippedAttachments: [...gap.skippedAttachments] }));
  return pages.length ? { pages } : null;
}

/** A refusal when the name is already offered or accepted, so a resubmitted file adds no duplicates. */
function duplicateProblems(progress, name) {
  const accepted = Object.values(progress.accepted).find((p) => p.canonicalName === name);
  if (accepted) return [`canonicalName ${name} is already accepted as ${accepted.id}`];
  const pending = Object.values(progress.pendingProposals).find((p) => p.canonicalName === name);
  return pending ? [`canonicalName ${name} is already offered as ${pending.id}`] : [];
}

/**
 * Adds valid proposals to pendingProposals with status "offered" and refuses invalid ones, and any whose name is already offered or accepted.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place).
 * @param {object[]} inputs Proposal inputs.
 * @param {Map<string, import("./batches.mjs").PageGaps>} gaps From pageGaps.
 * @param {(path: string) => number} [lineCount] The page's line count; defaults to no limit.
 * @returns {{offered: string[], rejected: {canonicalName: string, problems: string[]}[]}} The result.
 */
export function offerProposals(progress, inputs, gaps, lineCount = noLimit) {
  const offered = [];
  const rejected = [];
  for (const input of Array.isArray(inputs) ? inputs : [inputs]) {
    const problems = validateTermProposal(input, gaps, lineCount);
    if (!problems.length) problems.push(...duplicateProblems(progress, input.canonicalName));
    if (problems.length) {
      rejected.push({ canonicalName: input?.canonicalName, problems });
      continue;
    }
    const id = allocateId(progress, "t");
    const supportingPages = sortCitations(input.supportingPages);
    progress.pendingProposals[id] = {
      id,
      canonicalName: input.canonicalName,
      definition: input.definition,
      synonyms: sortedUnique(input.synonyms),
      supportingPages,
      partialSource: partialSourceFor(supportingPages, gaps),
      status: "offered",
      unresolved: [],
      ambiguityResolutions: [],
      decision: null,
    };
    offered.push(id);
  }
  return { offered, rejected };
}
