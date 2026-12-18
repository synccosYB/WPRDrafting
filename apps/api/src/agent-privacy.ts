import type { Detection } from '../../../src/domain/ai-drafting.ts';
import type { CoordinationAdvice } from './coordination-advisor.ts';

// Redact only display text. Historical pins, billing, evidence, IDs and validation decisions stay immutable.
// Known model names may also appear in provider-generated descriptions or historic cross-check questions.
export function privateAgentText(value:string,model:string|null|undefined) {
  let safe=value;
  const names=(model??'').split(/\s*\+\s*/).filter(Boolean).sort((a,b)=>b.length-a.length);
  for(const name of names) safe=safe.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'gi'),'SyncCOS Agent');
  return safe.replace(/\b(?:OpenAI|ChatGPT|Anthropic|Claude(?:[-\s]+[\w.-]+)?|Gemini(?:[-\s]+[\w.-]+)?|GPT[-\s]*\d[\w.-]*|o[134]-(?:mini|pro|preview)[\w.-]*)\b/gi,'SyncCOS Agent');
}
export function publicDetection(result:Detection|null,model:string):Detection|null {
  if(!result)return null;
  const clean=(s:string)=>privateAgentText(s,model);
  return {...result,questions:result.questions.map(clean),fixtures:result.fixtures.map(f=>({...f,
    room:f.room===null?null:clean(f.room),evidence:clean(f.evidence),uncertainty:f.uncertainty===null?null:clean(f.uncertainty),
    ...(f.referenceEvidence?{referenceEvidence:f.referenceEvidence.map(r=>({...r,evidence:clean(r.evidence)}))}:{})}))};
}
export function publicAdvice(advice:CoordinationAdvice|null,model:string):CoordinationAdvice|null {
  return advice?{summary:privateAgentText(advice.summary,model),
    recommendations:advice.recommendations.map(r=>({...r,explanation:privateAgentText(r.explanation,model)}))}:null;
}
