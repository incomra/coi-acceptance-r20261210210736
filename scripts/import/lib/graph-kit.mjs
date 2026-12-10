// Loads the group repository's own kit source graph modules at run time (ADR 0008). It lives in lib/ because every
// delivery scope installs lib/, and both the Graph tooling and the gate need it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const TURTLE_MODULE = "scripts/source-graph-turtle.mjs";
const MODEL_MODULE = "scripts/source-graph-model.mjs";

/**
 * Loads the group repository's own kit source graph modules at run time. The kit installs scripts/source-graph-turtle.mjs and scripts/source-graph-model.mjs with --with-source-graph.
 * @param {string} cwd Repository root.
 * @returns {Promise<{parseGraphTurtle: (text: string, file?: string) => {namespace: string, blocks: import("../graph/writer.mjs").GraphBlock[]}, formatGraphTurtle: (graph: {namespace: string, blocks: import("../graph/writer.mjs").GraphBlock[]}) => string, coreRelationships: string[], refreshIdFor: (path: string) => string}>} The kit's parser and formatter, its CORE.relationships ("kit:<name>" values) and its refresh record IRI function.
 * @throws {Error} "The ontology kit's source graph is not installed: scripts/<file> is missing" when either module is absent.
 */
export async function loadGraphKit(cwd) {
  for (const module of [TURTLE_MODULE, MODEL_MODULE]) {
    if (!existsSync(join(cwd, module))) throw new Error(`The ontology kit's source graph is not installed: ${module} is missing`);
  }
  const turtle = await import(pathToFileURL(join(cwd, TURTLE_MODULE)).href);
  const model = await import(pathToFileURL(join(cwd, MODEL_MODULE)).href);
  return {
    parseGraphTurtle: turtle.parseGraphTurtle,
    formatGraphTurtle: turtle.formatGraphTurtle,
    coreRelationships: [...model.CORE.relationships],
    refreshIdFor: model.refreshIdFor,
  };
}
