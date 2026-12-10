// The ImportGate's Vocabulary checks (C9, B66, B77): every term the group declares is in its namespace, the
// kit config agrees with the group config, and the Turtle source is present. Division availability is
// advisory (B65) and is not consulted here.

/**
 * The @prefix declarations in Turtle text.
 * @param {string} ttlText Turtle.
 * @returns {Map<string, string>} Prefix ("" for the default) → IRI.
 */
export function parsePrefixes(ttlText) {
  const prefixes = new Map();
  for (const match of ttlText.matchAll(/^@prefix\s+([A-Za-z][\w-]*)?:\s*<([^>]*)>\s*\.\s*$/gm)) prefixes.set(match[1] ?? "", match[2]);
  return prefixes;
}

/** Expands ":X", "p:X" or "<iri>" with the prefixes; null when a prefix is undeclared. */
function expand(term, prefixes) {
  if (term.startsWith("<") && term.endsWith(">")) return term.slice(1, -1);
  const colon = term.indexOf(":");
  if (colon === -1) return null;
  const base = prefixes.get(term.slice(0, colon));
  return base === undefined ? null : base + term.slice(colon + 1);
}

/** The name of an IRI: the part after the namespace, or after its last "#" or "/". */
function nameOf(iri, namespace) {
  if (iri.startsWith(namespace)) return iri.slice(namespace.length);
  return iri.slice(Math.max(iri.lastIndexOf("#"), iri.lastIndexOf("/")) + 1);
}

/**
 * Checks that every term the group declares (a subject with an "a" triple, other than ":") is in the group namespace, and that the kit config agrees (B66).
 * References to other ontologies' terms (objects) are allowed.
 * @param {{ttlText: string, namespace: string, kitNamespace: string, parseTurtle: (text: string) => {subject: string, predicate: string, object: string}[]}} input Turtle, group namespace, ontology.config.json namespaceUri and the kit parser.
 * @returns {string[]} Problems.
 */
export function checkDeclaredNamespace({ ttlText, namespace, kitNamespace, parseTurtle }) {
  const problems = [];
  if (kitNamespace !== namespace) {
    problems.push(`ontology.config.json namespaceUri (${kitNamespace}) differs from confluence-import.json namespace (${namespace}).`);
  }
  const prefixes = parsePrefixes(ttlText);
  const seen = new Set();
  for (const triple of parseTurtle(ttlText)) {
    if (triple.predicate !== "a" || triple.subject === ":" || seen.has(triple.subject)) continue;
    seen.add(triple.subject);
    const iri = expand(triple.subject, prefixes);
    if (iri === null) {
      problems.push(`Term ${triple.subject} uses a prefix that docs/ontology.ttl does not declare.`);
      continue;
    }
    if (!iri.startsWith(namespace)) {
      problems.push(`Term ${nameOf(iri, namespace)} is declared as ${iri}, outside the group namespace ${namespace}.`);
    }
  }
  return problems;
}

/**
 * The Vocabulary phase checks (B77, B66). A deferred Graph needs no GraphPlan; Task 56 adds the delivered-Graph rule. Division availability is not consulted.
 * @param {{config: import("../lib/group-config.mjs").GroupConfig, ttlText: string|null, kitConfig: {namespaceUri: string}|null, parseTurtle: Function, tooling: import("../lib/tooling-manifest.mjs").ToolingManifest, ttlPath?: string}} input Head config, Turtle and kit config, the kit parser, the base tooling manifest and the Turtle path for messages (default docs/ontology.ttl).
 * @returns {{problems: string[], notes: string[]}} The result.
 */
export function checkVocabulary({ config, ttlText, kitConfig, parseTurtle, ttlPath = "docs/ontology.ttl" }) {
  if (!config.namespace) return { problems: ["namespace is empty in confluence-import.json."], notes: [] };
  if (ttlText === null) return { problems: [`${ttlPath} is missing at the head commit.`], notes: [] };
  if (!kitConfig) return { problems: ["ontology.config.json is missing or invalid at the head commit."], notes: [] };
  return { problems: checkDeclaredNamespace({ ttlText, namespace: config.namespace, kitNamespace: kitConfig.namespaceUri, parseTurtle }), notes: [] };
}
