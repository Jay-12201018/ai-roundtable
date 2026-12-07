import { randomUUID } from 'node:crypto';
import { ContractError } from '../../shared/contracts/errors';
import { streamChatInputSchema } from '../../shared/schemas/provider';
import { buildPublicContext,countModelTokens } from './buildPublicContext';
import type { ModelTokenCounter } from './types';
import type { MemberSnapshot } from '../../shared/schemas/persistence';
import type { RunMessagesBuilder } from '../services/RunService';
import { workflowStageInstruction } from '../workflow';
import { mockModelBudget } from '../providers/mock/tokenBudget';
import { affectedVersions, effectiveInstructions, slotPositions } from '../host/versions';
import { activeSummary } from './summary';
import { groupChatDateText } from './transcript';
import type { ContextPressure } from '../../shared/schemas/summary';
import type { RunRecord } from '../database/Database';
import type { RequestPreparation } from '../services/RunService';
import type { ImageSupport } from '../../shared/serviceCatalog';
import type { Memory } from '../../shared/schemas/memory';
import type { ArtifactReference } from '../../shared/schemas/artifact';
import type { DocumentContent } from '../../shared/schemas/document';

type BuildInput={run:RunRecord;member:MemberSnapshot;turnIndex:number;preparation:RequestPreparation;budget:ModelBudget};
export type MemoryReader = (roomId: string) => readonly Memory[];
export type ArtifactReader = (runId: string) => readonly ArtifactReference[];

function hydrateDocuments<T extends { id: string }>(
  metas: readonly T[] | undefined,
  contents: ReadonlyMap<string, DocumentContent> | undefined,
): DocumentContent[] | undefined {
  if (!metas?.length) return undefined;
  return metas.map(meta => {
    const resolved = contents?.get(meta.id);
    if (!resolved) throw new ContractError('invalid_state');
    return resolved;
  });
}

/** R13B: the R05 context for one request, with the latest confirmed summary standing in for what it covers. */
function contextFor({run:frozen,member,turnIndex,preparation:{snapshot,current,workflowStep,regenerate,groupChat,documentContents},budget}:BuildInput, readMemories: MemoryReader, readArtifacts: ArtifactReader){
    // D134: a member's request reserves what that member's model can write, never more than the Run allows.
    const run={...frozen,outputTokenLimit:outputLimitOf(frozen,budget)};
    // R12: only effective versions are public history; a regenerated Turn sees only slots positioned before it.
    const versions=snapshot.versions??[];
    const affected=affectedVersions(snapshot.messages,versions);
    const positions=slotPositions(snapshot.messages,versions);
    const slotOf=new Map(versions.map(v=>[v.messageId,v.slotId]));
    const cutoff=regenerate?positions.get(current.turnId):undefined;
    if(regenerate&&(cutoff===undefined||slotOf.get(regenerate.sourceMessageId)!==current.turnId))throw new ContractError('invalid_state');
    const visible=snapshot.messages.filter(m=>cutoff===undefined||(positions.get(slotOf.get(m.id)??m.id)??Infinity)<cutoff).map(m=>m.id);
    const hostInstructions=effectiveInstructions(snapshot.instructions??[]).map(i=>({id:i.id,content:i.content!,roomId:run.roomId,runId:i.runId}));
    const summary=snapshot.summaries?.length?activeSummary(snapshot,cutoff):undefined;
    const memories = readMemories(run.roomId);
    const artifacts = readArtifacts(run.id);
    const projectDocuments = hydrateDocuments(snapshot.projectDocuments, documentContents);
    const taskDocuments = hydrateDocuments(snapshot.taskDocuments, documentContents);
    return buildPublicContext({
      run:{id:run.id,roomId:run.roomId,task:run.task,membersSnapshot:run.membersSnapshot,nextTurnIndex:run.nextTurnIndex,elapsedExecutionMs:run.elapsedExecutionMs,maxTurns:run.maxTurns,maxDurationMs:run.maxDurationMs,outputTokenLimit:run.outputTokenLimit},
      current:{agentId:current.agentId,turnId:current.turnId,requestId:current.requestId,turnIndex,...(regenerate?{mode:'regenerate' as const}:{})},
      snapshot:{messages:snapshot.messages.map(({ reasoning: _reasoning, documents, ...message }) => ({
        ...message,
        ...(documents?.length ? { documents: hydrateDocuments(documents, documentContents) } : {}),
      })),turns:snapshot.turns.map(t=>({id:t.id,runId:t.runId,agentId:t.agentId,status:t.status,requestId:t.requestId,turnIndex:t.turnIndex})),attempts:snapshot.attempts.map(a=>({requestId:a.requestId,runId:a.runId,turnId:a.turnId,messageId:a.messageId,attemptIndex:a.attemptIndex,status:a.status,...(a.finishReason?{finishReason:a.finishReason}:{})})),
        ...(versions.length?{versions:versions.map(v=>({messageId:v.messageId,slotId:v.slotId,versionNumber:v.versionNumber,active:v.active,origin:v.origin,affected:(affected.get(v.messageId)?.length??0)>0}))}:{})},
      ...(snapshot.projectBrief?{projectBrief:snapshot.projectBrief}:{}),
      ...(memories.length ? { memories: memories.map(memory => ({ ...memory })) } : {}),
      ...(artifacts.length ? { artifacts: artifacts.map(artifact => ({ ...artifact })) } : {}),
      ...(projectDocuments?.length ? { projectDocuments } : {}),
      ...(taskDocuments?.length ? { taskDocuments } : {}),
      ...(snapshot.taskAttachments?{taskImages:snapshot.taskAttachments}:{}),imagesVisible:(budget.imageSupport??'no')!=='no',...(groupChat?{groupChat}:{}),
      visibleMessageIds:visible,applicationInstructions:groupChat?[{id:'group-chat-date',content:groupChatDateText(new Date())}]:workflowStep?[{id:`workflow-${workflowStep.stageId}`,content:workflowStageInstruction(workflowStep.kind)}]:[],hostInstructions,contextWindowTokens:budget.contextWindowTokens,
      ...(summary?{summary:{messageId:summary.message.id,content:summary.message.content,firstNumber:summary.firstNumber,lastNumber:summary.lastNumber,
        coveredMessageIds:summary.coveredMessageIds,editedByHost:summary.editedByHost,affected:summary.affected,
        ...(summary.revisedMessageIds.length?{revisedMessageIds:summary.revisedMessageIds}:{})}}:{}),
    },budget.counter);
}

/**
 * R13B: how full a new request for this member would be now, so the host can decide when to summarize. This builds
 * the same context a real request would, but sends nothing and records nothing.
 */
export function measureContext(run:RunRecord,member:MemberSnapshot,snapshot:RequestPreparation['snapshot'],budget:ModelBudget|undefined, readMemories: MemoryReader = () => [], readArtifacts: ArtifactReader = () => [], documentContents?: ReadonlyMap<string, DocumentContent>):ContextPressure|undefined{
  if(!budget||run.nextTurnIndex===null)return;
  const current={turnId:randomUUID(),requestId:randomUUID(),messageId:randomUUID(),agentId:member.agentId,turnIndex:run.nextTurnIndex};
  const result=contextFor({run,member,turnIndex:run.nextTurnIndex,preparation:{snapshot,current,...(documentContents?{documentContents}:{})},budget}, readMemories, readArtifacts);
  if(!result.report)return;
  const used=result.report.budget.inputTokens??0;const limit=result.report.budget.inputBudgetTokens;
  const omitted=result.report.history.filter(h=>h.reason==='input_budget').length;
  const summarized=new Set(result.report.history.filter(h=>h.reason==='summarized').map(h=>h.messageId)).size;
  const level=!result.ok||omitted>0?'over':used>=limit*0.7?'near':'ok';
  return {agentId:member.agentId,usedTokens:used,inputBudgetTokens:limit,omittedMessages:omitted,summarizedMessages:summarized,level};
}

const outputLimitOf=(run:{outputTokenLimit:number},budget:ModelBudget)=>Math.min(run.outputTokenLimit,budget.maxOutputTokens??run.outputTokenLimit);
export type ModelBudget={contextWindowTokens:number;maxOutputTokens?:number;counter:ModelTokenCounter;imageSupport?:ImageSupport};
export function createPublicMessagesBuilder(resolve:(modelId:string|null,member:MemberSnapshot)=>ModelBudget|undefined=id=>id==='mock'?mockModelBudget:undefined,
  readMemories: MemoryReader = () => [], readArtifacts: ArtifactReader = () => []):RunMessagesBuilder{
  return (run,member,turnIndex,{snapshot,current,repeat,workflowStep,regenerate,groupChat,documentContents})=>{
    const budget=resolve(member.modelId,member);
    if(!budget||!Number.isSafeInteger(budget.contextWindowTokens)||budget.contextWindowTokens<=0)throw new ContractError('unsupported');
    if(snapshot.run.id!==run.id||snapshot.run.roomId!==run.roomId||current.agentId!==member.agentId||current.turnIndex!==turnIndex
      ||snapshot.messages.some(m=>m.id===current.messageId)||snapshot.attempts.some(a=>a.requestId===current.requestId))throw new ContractError('invalid_state');
    if(repeat){
      const turn=snapshot.turns.find(t=>t.id===current.turnId);
      const latest=snapshot.attempts.filter(a=>a.turnId===current.turnId).at(-1);
      if(!turn||turn.agentId!==member.agentId||turn.turnIndex!==turnIndex||latest?.requestId!==repeat.sourceRequestId||!latest.inputSnapshot
        ||latest.inputSnapshot.modelId!==member.modelId)throw new ContractError('invalid_state');
      const original=latest.inputSnapshot.messages;
      const oldMessage=snapshot.messages.find(m=>m.id===latest.messageId);
      const expected=repeat.kind==='retry'?original:[...original,{role:'assistant',content:oldMessage?.content},{role:'user',content:'Continue the previous response from where it stopped.'}];
      if(JSON.stringify(repeat.messages)!==JSON.stringify(expected))throw new ContractError('invalid_state');
      const messages=streamChatInputSchema.shape.messages.parse(repeat.messages);
      const count=countModelTokens(messages,member.modelId,budget.counter);
      const previous=countModelTokens(original,member.modelId,budget.counter);
      if(count===undefined||previous===undefined)throw new ContractError('unsupported');
      if(count<previous||count+outputLimitOf(run,budget)>budget.contextWindowTokens)throw new ContractError('invalid_input');
      return messages;
    }
    const result=contextFor({run,member,turnIndex,preparation:{snapshot,current,workflowStep,regenerate,groupChat,documentContents},budget}, readMemories, readArtifacts);
    if(!result.ok)throw new ContractError(result.reason==='token_count_unavailable'?'unsupported':'invalid_input');
    return result.messages;
  };
}
