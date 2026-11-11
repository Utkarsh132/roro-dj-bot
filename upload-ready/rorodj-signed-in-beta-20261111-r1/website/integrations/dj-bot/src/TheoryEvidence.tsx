import { AnswerText } from "./AnswerText";
import type { TheoryResult } from "./types";

const STATUS = {
  success: "Computed",
  unsupported: "Unsupported",
  clarification_needed: "Needs input",
} as const;

export function TheoryEvidence({ results }: { results: TheoryResult[] }) {
  if (results.length === 0) return null;
  return <details className="source-details"><summary>Verified calculations ({results.length})</summary>
    <div className="sources">{results.map(result => <div className="source-item" key={result.id}>
      <strong>{STATUS[result.status]}</strong>
      <div><AnswerText text={result.display} /></div>
      {result.assumptions.length > 0 && <div>Assumptions: <AnswerText text={result.assumptions.join("; ")} /></div>}
      {result.clarification && <div><AnswerText text={result.clarification} /></div>}
      <small><AnswerText text={result.supported_scope} /></small>
    </div>)}</div>
  </details>;
}
