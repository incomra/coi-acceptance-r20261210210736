// Steering graph claims (C12, B54, B56): the owner team accepts, drops or corrects claims. Each operation runs
// on a copy of the record, so a refusal leaves it unchanged.
import { partialSourceFor } from "../extract/proposals.mjs";
import { validateClaim } from "./claims.mjs";
import { CONDITIONS_HELD_REASON } from "./held.mjs";

/** The confidence words a decision may use (B54). */
export const CONFIDENCE = ["high", "medium", "low"];
/** The basis of each piece of evidence (B54). */
export const EVIDENCE_BASIS = ["firsthand", "documentation", "inference"];

const filled = (value) => typeof value === "string" && value.trim() !== "";
const rangeOf = (c) => `${c.path} lines ${c.startLine}–${c.endLine}`;
const sameRange = (a, b) => a.path === b.path && a.startLine === b.startLine && a.endLine === b.endLine;

/** Thrown inside an operation to refuse it; caught by applyClaimSteering. */
class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };

/** The offered or held claim with this id, or a refusal. */
const pendingClaim = (work, id) => work.pendingProposals[id] ?? refuse(`${id} is not an offered claim`);

/** Problems with an evidence basis: one entry per citation, each with a known basis. */
function evidenceBasisProblems(claim, evidenceBasis) {
  if (!Array.isArray(evidenceBasis)) return ["evidenceBasis must be an array"];
  const problems = [];
  for (const citation of claim.citations) {
    const entry = evidenceBasis.find((e) => sameRange(e, citation));
    if (!entry) problems.push(`evidenceBasis needs one entry for each citation: ${rangeOf(citation)} has none`);
    else if (!EVIDENCE_BASIS.includes(entry.basis)) problems.push(`evidenceBasis for ${rangeOf(citation)}: basis must be firsthand, documentation or inference`);
  }
  for (const entry of evidenceBasis) {
    if (!claim.citations.some((c) => sameRange(c, entry))) problems.push(`evidenceBasis: ${rangeOf(entry)} is not one of the claim's citations`);
  }
  return problems;
}

const OPERATIONS = {
  accept(work, op) {
    const claim = pendingClaim(work, op.id);
    if (claim.status === "held") refuse(`${op.id} is held (${claim.heldFor ? `waiting for ${claim.heldFor}` : claim.heldReason ?? "held"}); it cannot be accepted`);
    if (claim.unresolved?.length) refuse(`${op.id} has unresolved conflicts: ${claim.unresolved.join(", ")}`);
    const problems = [
      ...(filled(op.rationale) ? [] : ["rationale is empty"]),
      ...(CONFIDENCE.includes(op.confidence) ? [] : ["confidence must be high, medium or low"]),
      ...(filled(op.confidenceReason) ? [] : ["confidenceReason is empty"]),
      ...evidenceBasisProblems(claim, op.evidenceBasis),
    ];
    if (problems.length) refuse(problems.join("; "));
    const decision = {
      rationale: op.rationale, confidence: op.confidence, confidenceReason: op.confidenceReason,
      evidenceBasis: op.evidenceBasis.map(({ path, startLine, endLine, basis }) => ({ path, startLine, endLine, basis })),
      ...(filled(op.expertInput) ? { expertInput: op.expertInput } : {}),
    };
    // ADR 0008: the source graph cannot carry conditions, so a conditional claim is held rather than published without them.
    if (claim.conditions?.length) {
      claim.status = "held";
      claim.heldReason = CONDITIONS_HELD_REASON;
      claim.decision = decision;
      return [op.id];
    }
    delete work.pendingProposals[op.id];
    work.accepted[op.id] = { ...claim, status: "accepted", decision };
    return [op.id];
  },
  drop(work, op) {
    const claim = pendingClaim(work, op.id);
    if (!filled(op.reason)) refuse("drop needs a reason");
    delete work.pendingProposals[op.id];
    work.dropped[op.id] = { ...claim, reason: op.reason };
    return [op.id];
  },
  "set-citations"(work, op, ctx) {
    const claim = pendingClaim(work, op.id);
    const { problems } = validateClaim({ ...claim, citations: op.citations, conditions: [] }, ctx);
    if (problems.length) refuse(problems.join("; "));
    claim.citations = op.citations.map(({ path, startLine, endLine }) => ({ path, startLine, endLine }));
    claim.partialSource = partialSourceFor(claim.citations.map((c) => ({ path: c.path, lines: [c.startLine, c.endLine] })), ctx.gaps);
    return [op.id];
  },
  "set-conditions"(work, op, ctx) {
    const claim = pendingClaim(work, op.id);
    if (!Array.isArray(op.conditions)) refuse("conditions must be an array");
    if (claim.heldReason === CONDITIONS_HELD_REASON && op.conditions.length === 0) {
      refuse(`${op.id} is held because its conditions cannot be represented in the source graph; removing them would publish it unconditionally.`);
    }
    const { problems } = validateClaim({ ...claim, conditions: op.conditions }, ctx);
    if (problems.length) refuse(problems.join("; "));
    claim.conditions = op.conditions.map((c) => ({ text: c.text, citations: c.citations.map(({ path, startLine, endLine }) => ({ path, startLine, endLine })) }));
    return [op.id];
  },
};

/**
 * Applies one steering operation to graph claims (B54, B56):
 * - {"op":"accept","id","rationale","confidence":"high"|"medium"|"low","confidenceReason","evidenceBasis":[{path,startLine,endLine,basis}],"expertInput"?}: one basis entry per citation, refused while the claim is held or unresolved; a claim with conditions is held with CONDITIONS_HELD_REASON and the decision, not accepted (ADR 0008);
 * - {"op":"drop","id","reason"};
 * - {"op":"set-citations","id","citations"}: revalidated against the vocabulary, gaps and line counts;
 * - {"op":"set-conditions","id","conditions"}: replaces the conditions; refused when it would empty the conditions of a claim held for them.
 * @param {import("../extract/progress.mjs").ExtractionProgressData} progress Graph progress; replaced in place only on success.
 * @param {{op: string}} op The operation.
 * @param {Parameters<typeof validateClaim>[1]} ctx As for validateClaim.
 * @returns {{changed: string[]} | {refused: string}} The claims changed, or why it was refused.
 */
export function applyClaimSteering(progress, op, ctx) {
  const operation = OPERATIONS[op?.op];
  if (!operation) return { refused: `unknown operation ${JSON.stringify(op?.op)}; expected one of ${Object.keys(OPERATIONS).join(", ")}` };
  const work = structuredClone(progress);
  try {
    const changed = operation(work, op, ctx);
    Object.assign(progress, work);
    return { changed };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}
