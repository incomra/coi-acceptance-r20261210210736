// Batches of exported pages for an extraction session (C11, B22), each with the known gaps the manifest
// records for it, so a proposal drawn from a partial source is marked as such (B18).

/**
 * @typedef {{placeholders: {macro: string, line: number}[], skippedAttachments: string[]}} PageGaps
 */

/** The exported entries of a manifest, in item order. */
const exportedItems = (manifest) => (manifest.items ?? []).filter((item) => item.outcome === "exported" && item.path);

/**
 * The known gaps of every exported page, from the manifest.
 * @param {import("../export/manifest.mjs").ExportManifestData} manifest The approved manifest.
 * @returns {Map<string, PageGaps>} Page path → gaps, for every exported page (empty arrays when none).
 */
export function pageGaps(manifest) {
  const gaps = new Map();
  for (const item of exportedItems(manifest)) {
    gaps.set(item.path, {
      // A placeholder in the page's comments file is not a gap in the page itself (B9).
      placeholders: (item.placeholders ?? []).filter((p) => !p.file).map(({ macro, line }) => ({ macro, line })),
      skippedAttachments: (item.attachments ?? []).filter((a) => a.outcome === "attachment-skipped").map((a) => a.filename),
    });
  }
  return gaps;
}

/**
 * The next batch of exported pages not yet done, in path order (B22).
 * @param {{manifest: import("../export/manifest.mjs").ExportManifestData, progress: import("./progress.mjs").ExtractionProgressData, size: number}} input Manifest, progress and batch size.
 * @returns {{path: string, id: string, title: string, partialSource: boolean, gaps: PageGaps}[]} Up to size pages; partialSource is true when a page has any placeholder or skipped attachment (B18).
 */
export function nextBatch({ manifest, progress, size }) {
  const gaps = pageGaps(manifest);
  const done = new Set(progress.pagesDone);
  return exportedItems(manifest)
    .filter((item) => !done.has(item.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, size)
    .map((item) => {
      const pageGap = gaps.get(item.path);
      return {
        path: item.path,
        id: item.id,
        title: item.title,
        partialSource: pageGap.placeholders.length > 0 || pageGap.skippedAttachments.length > 0,
        gaps: pageGap,
      };
    });
}

/**
 * Marks pages as done, keeping pagesDone sorted and unique.
 * @param {import("./progress.mjs").ExtractionProgressData} progress The record (changed in place).
 * @param {string[]} paths Page paths.
 * @param {import("../export/manifest.mjs").ExportManifestData} manifest The manifest the paths must belong to.
 * @returns {void}
 * @throws {Error} "<path> is not an exported page" when a path is not an exported page in the manifest.
 */
export function markPagesDone(progress, paths, manifest) {
  const exported = new Set(exportedItems(manifest).map((item) => item.path));
  for (const path of paths) if (!exported.has(path)) throw new Error(`${path} is not an exported page`);
  progress.pagesDone = [...new Set([...progress.pagesDone, ...paths])].sort();
}
