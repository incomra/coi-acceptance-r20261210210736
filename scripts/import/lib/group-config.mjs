// The group config (C2): the ImportGroup's facts in confluence-import.json.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./canonical-json.mjs";

/** The group config file name at the group repository root. */
export const GROUP_CONFIG_FILE = "confluence-import.json";
/** Default attachment size cap in bytes (10 MiB). */
export const DEFAULT_MAX_ATTACHMENT_BYTES = 10485760;
/** Highest attachment size cap bootstrap and the loader accept (50 MiB). */
export const MAX_ATTACHMENT_BYTES_CEILING = 52428800;

/**
 * @typedef {object} GroupConfig
 * @property {{name: string, slug: string}} group Display name and slug.
 * @property {string} ownerTeam GitHub team as "org/team-slug".
 * @property {string} signOffReference The external controller's sign-off identifier, or "".
 * @property {string} modelApprovalReference The model approval decision identifier, or "".
 * @property {string} frozenAt ISO timestamp the owner team recorded for the freeze, or "".
 * @property {string} namespace The group's ontology namespace IRI, or "".
 * @property {{site: string, cloudId: string, auth: "scoped"|"basic", syntheticTestSite: boolean, selection: {spaces: string[], rootPageIds: string[], cql: string}, include: {blogPosts: boolean, comments: boolean}, expectedPageCount: number|null, maxAttachmentBytes: number, runner: string}} confluence Export settings.
 * @property {string[]} divisions Target division repositories as "owner/repo"; the first is primary.
 * @property {unknown} graph The group's GraphPlan as written ("planned", "skipped", absent or invalid); validated by the gate, not here.
 */

/** Raised when a group config cannot be used. */
export class ConfigError extends Error {
  /** @param {string[]} problems Each problem as one sentence. */
  constructor(problems) {
    super(problems.join(" "));
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/**
 * A trimmed string, or "" for anything that is not a string.
 * @param {unknown} value The value.
 * @returns {string} The string.
 */
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Parses and validates group config text, applying defaults.
 * Defaults: auth "scoped", syntheticTestSite false, include both false, expectedPageCount null, maxAttachmentBytes DEFAULT_MAX_ATTACHMENT_BYTES, runner "ubuntu-latest", divisions [], empty strings for references, frozenAt and namespace, empty selection lists and cql "".
 * @param {string} source The file contents.
 * @returns {GroupConfig} The config with defaults applied.
 * @throws {ConfigError} When the JSON is invalid, group.slug or ownerTeam is missing, auth is not scoped or basic, auth is basic without syntheticTestSite true (basic auth is only for the dedicated synthetic test site; a real group uses a scoped service-account token), confluence.site is missing, cloudId is missing for scoped auth, or maxAttachmentBytes is not a positive integer up to MAX_ATTACHMENT_BYTES_CEILING.
 */
export function parseGroupConfig(source) {
  let raw;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    throw new ConfigError([`${GROUP_CONFIG_FILE} is not valid JSON: ${error.message}`]);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError([`${GROUP_CONFIG_FILE} must hold a JSON object.`]);
  }
  const problems = [];
  const group = raw.group ?? {};
  const confluence = raw.confluence ?? {};
  const selection = confluence.selection ?? {};
  const include = confluence.include ?? {};

  if (!text(group.slug)) problems.push("group.slug is required.");
  if (!text(raw.ownerTeam)) problems.push("ownerTeam is required, as \"org/team-slug\".");
  const auth = confluence.auth ?? "scoped";
  const syntheticTestSite = confluence.syntheticTestSite === true;
  if (auth !== "scoped" && auth !== "basic") {
    problems.push(`confluence.auth must be "scoped" or "basic" (got ${JSON.stringify(auth)}).`);
  } else if (auth === "basic" && !syntheticTestSite) {
    problems.push("confluence.auth: basic auth is only for the dedicated synthetic test site (set confluence.syntheticTestSite to true there); a real group uses a scoped service-account token.");
  }
  if (!text(confluence.site)) problems.push("confluence.site is required.");
  if (auth === "scoped" && !text(confluence.cloudId)) problems.push("confluence.cloudId is required for scoped-token auth.");
  const maxAttachmentBytes = confluence.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  if (!Number.isInteger(maxAttachmentBytes) || maxAttachmentBytes <= 0 || maxAttachmentBytes > MAX_ATTACHMENT_BYTES_CEILING) {
    problems.push(`confluence.maxAttachmentBytes must be a positive integer no larger than ${MAX_ATTACHMENT_BYTES_CEILING} (got ${JSON.stringify(maxAttachmentBytes)}).`);
  }
  if (problems.length) throw new ConfigError(problems);

  return {
    ...raw,
    group: { name: text(group.name), slug: text(group.slug) },
    ownerTeam: text(raw.ownerTeam),
    signOffReference: text(raw.signOffReference),
    modelApprovalReference: text(raw.modelApprovalReference),
    frozenAt: text(raw.frozenAt),
    namespace: text(raw.namespace),
    confluence: {
      ...confluence,
      site: text(confluence.site),
      cloudId: text(confluence.cloudId),
      auth,
      syntheticTestSite,
      selection: {
        spaces: Array.isArray(selection.spaces) ? selection.spaces : [],
        rootPageIds: Array.isArray(selection.rootPageIds) ? selection.rootPageIds.map(String) : [],
        cql: text(selection.cql),
      },
      include: { blogPosts: include.blogPosts === true, comments: include.comments === true },
      expectedPageCount: confluence.expectedPageCount ?? null,
      maxAttachmentBytes,
      runner: text(confluence.runner) || "ubuntu-latest",
    },
    divisions: Array.isArray(raw.divisions) ? raw.divisions : [],
  };
}

/**
 * Reads and parses GROUP_CONFIG_FILE from a directory.
 * @param {string} cwd The group repository root.
 * @returns {GroupConfig} The parsed config.
 * @throws {ConfigError} When the file is missing or invalid.
 */
export function loadGroupConfig(cwd) {
  const path = join(cwd, GROUP_CONFIG_FILE);
  if (!existsSync(path)) throw new ConfigError([`${GROUP_CONFIG_FILE} is missing from the repository root.`]);
  return parseGroupConfig(readFileSync(path, "utf8"));
}

/**
 * Names the export preconditions that are empty, in the order signOffReference, frozenAt (B7).
 * @param {GroupConfig} config The config.
 * @returns {string[]} Missing field names; empty when the export may start.
 */
export function missingExportPreconditions(config) {
  return ["signOffReference", "frozenAt"].filter((field) => !text(config[field]));
}

/**
 * Names the extraction preconditions held in the config that are empty: modelApprovalReference (B19, B26).
 * @param {GroupConfig} config The config.
 * @returns {string[]} Missing field names.
 */
export function missingExtractionPreconditions(config) {
  return text(config.modelApprovalReference) ? [] : ["modelApprovalReference"];
}

/**
 * The canonical text of the parts fixed after Export: confluence.selection and confluence.include (B11).
 * @param {GroupConfig} config The config.
 * @returns {string} Canonical JSON of {selection, include}.
 */
export function selectionKey(config) {
  return canonicalJson({ selection: config.confluence.selection, include: config.confluence.include });
}
