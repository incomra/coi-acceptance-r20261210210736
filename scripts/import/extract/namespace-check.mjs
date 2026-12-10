// The advisory namespace check (C11, B65, B85): before extraction, the owner team can see whether the proposed
// namespace overlaps a target division's published catalog. It reads with the team's own gh access and reserves
// nothing; the Vocabulary gate checks the group's own declarations regardless (B66).

/**
 * Whether two namespace IRIs overlap: equal, or one a prefix of the other.
 * @param {string} a IRI.
 * @param {string} b IRI.
 * @returns {boolean} True when they overlap.
 */
export function namespacesOverlap(a, b) {
  return a === b || a.startsWith(b) || b.startsWith(a);
}

/**
 * @typedef {{division: string, result: "clash"|"no-clash"|"unavailable", detail: string}} DivisionNamespaceResult
 */

/** The message when no target divisions are configured (B85). */
const UNCHECKED = "Division availability has not been checked: confluence-import.json names no target divisions. The namespace is still checked against the group's own declarations at the Vocabulary gate.";

/**
 * Reads a division's published catalog (dist/catalog.json on its default branch). The contents API returns base64, so content is decoded as base64 unless another encoding is named.
 * @param {import("../lib/gh.mjs").Gh} gh Wrapper; full paths are used.
 * @param {string} division "owner/repo".
 * @returns {Promise<any>} The parsed catalog.
 * @throws {Error} When the catalog cannot be read or is not JSON.
 */
export async function readDivisionCatalog(gh, division) {
  const file = await gh.api(`repos/${division}/contents/dist/catalog.json`);
  const encoding = file?.encoding && file.encoding !== "base64" ? "utf8" : "base64";
  return JSON.parse(Buffer.from(file?.content ?? "", encoding).toString("utf8"));
}

/** One division's result. */
async function checkDivision(gh, division, namespace, repo) {
  let catalog;
  try {
    catalog = await readDivisionCatalog(gh, division);
  } catch (error) {
    return { division, result: "unavailable", detail: `catalog could not be read: ${error.message}` };
  }
  const core = catalog?.core?.namespace;
  if (typeof core === "string" && core && namespacesOverlap(core, namespace)) {
    return { division, result: "clash", detail: `overlaps the division core namespace ${core}` };
  }
  for (const source of Array.isArray(catalog?.sources) ? catalog.sources : []) {
    if (source?.id === repo || typeof source?.namespace !== "string" || !source.namespace) continue;
    if (namespacesOverlap(source.namespace, namespace)) {
      return { division, result: "clash", detail: `overlaps source ${source.id} (${source.namespace})` };
    }
  }
  return { division, result: "no-clash", detail: "no overlap in the published catalog" };
}

/**
 * Checks a proposed namespace against each target division's published catalog (dist/catalog.json on its default branch), read with the owner team's own gh access (B65).
 * A clash is an overlap with the catalog's core namespace or with any source other than this repository.
 * The check is advisory: it reserves nothing.
 * @param {{namespace: string, divisions: string[], repo: string, gh: import("../lib/gh.mjs").Gh}} input Namespace, divisions ("owner/repo"), this repository and a wrapper (its repo is ignored; full paths are used).
 * @returns {Promise<{status: "unchecked", message: string} | {status: "checked", results: DivisionNamespaceResult[]}>} "unchecked" when there are no divisions (B85).
 */
export async function checkNamespaceAvailability({ namespace, divisions, repo, gh }) {
  if (!divisions.length) return { status: "unchecked", message: UNCHECKED };
  const results = [];
  for (const division of divisions) results.push(await checkDivision(gh, division, namespace, repo));
  return { status: "checked", results };
}
