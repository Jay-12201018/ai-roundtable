import { UsageService } from '../../../src/main/usage/UsageService';
import type { Database } from '../../../src/main/database/Database';
import { RoomService } from '../../../src/main/room/RoomService';
import { ProviderSettingsService } from '../../../src/main/settings/ProviderSettingsService';
import { KeyService, createMemoryKeyBackend } from '../../../src/main/security/KeyService';
import { MockProvider } from '../../../src/main/providers/mock/MockProvider';
import type { NormalizedChunk,StreamChatInput } from '../../../src/main/providers/types';
import type { RoundtableApiContract, RunSessionApiContract } from '../../../src/shared/contracts/app';
import type { RunService } from '../../../src/main/services/RunService';
import { HostService } from '../../../src/main/host/HostService';
import { publicError } from '../../../src/shared/schemas/error';
import { MemoryService } from '../../../src/main/memory/MemoryService';

export class PublicProvider extends MockProvider {
  inputs:Omit<StreamChatInput,'signal'>[]=[];
  signals:(AbortSignal|undefined)[]=[];
  private releases=new Map<number,()=>void>();
  private released=new Set<number>();
  constructor(readonly config:{gated?:boolean;failFirst?:boolean;finish?:'stop'|'length'|'content_filter';answers?:string[];reasoning?:string}={}){super();}
  release(index:number){this.released.add(index);this.releases.get(index)?.();}
  releaseAll(){for(let i=0;i<20;i++)this.release(i);}
  override async *streamChat({signal,...input}:StreamChatInput):AsyncIterable<NormalizedChunk>{
    const index=this.inputs.length;this.inputs.push(structuredClone(input));this.signals.push(signal);
    yield {type:'start',requestId:input.requestId};
    if(this.config.reasoning)yield {type:'reasoning_summary_delta',requestId:input.requestId,text:this.config.reasoning};
    yield {type:'text_delta',requestId:input.requestId,text:this.config.answers?.[index]??['alpha','beta','gamma'][index]??'suffix'};
    if(this.config.gated && !this.released.has(index))await new Promise<void>(resolve=>this.releases.set(index,resolve));
    if(signal?.aborted)yield {type:'error',requestId:input.requestId,error:publicError('cancelled')};
    else if(this.config.failFirst&&index===0)yield {type:'error',requestId:input.requestId,error:publicError('internal_error')};
    else yield {type:'finish',requestId:input.requestId,reason:this.config.finish??'stop'};
  }
}
export function apiFor(service:RunService):RunSessionApiContract {
  return {room:{createDemo:async objective=>({roomId:service.createDemoRoom(objective)}),getMessages:async id=>service.getMessages(id)},run:{
    previewWorkflow: async input => service.previewWorkflow(input), start:input=>service.start(input),getSnapshot:async id=>service.getSnapshot(id),subscribe:async(id,cursor)=>service.subscribe(id,cursor),onEvent:listener=>service.onEvent(listener),
    pause:async id=>service.pause(id),stop:id=>service.stop(id),step:id=>service.step(id),resumeRun:id=>service.resumeRun(id),retryTurn:(id,turn)=>service.retryTurn(id,turn),continueMessage:(id,message)=>service.continueMessage(id,message),recoverInterruptedRun:(id,decision)=>service.recoverInterruptedRun(id,decision),
    previewContinuation:async input=>service.previewContinuation(input),continueDiscussion:async input=>service.continueDiscussion(input),
  }};
}

export function appApiFor(service: RunService, database: Database): RoundtableApiContract {
  const usage = new UsageService(database);
  const memory = new MemoryService(database);
  return { ...apiFor(service), host: new HostService(database, service), rooms: new RoomService(database), settings: new ProviderSettingsService(database, new KeyService(database, createMemoryKeyBackend())),
    memory: { getSettings: async () => memory.getSettings(), setEnabled: async input => memory.setEnabled(input.enabled), getProjectSettings: async input => memory.getProjectSettings(input),
      setProjectUseGlobalMemory: async input => memory.setProjectUseGlobalMemory(input.projectRoomId, input.useGlobalMemory), list: async input => memory.list(input), create: async input => memory.create(input),
      update: async input => memory.update(input), delete: async input => memory.delete(input.id) },
    summary: { preview: async input => service.previewSummary(input), generate: async input => service.generateSummary(input), confirm: async input => service.confirmSummary(input), revoke: async input => service.revokeSummary(input) },
    usage: { getReport: async () => usage.getReport(), exportCsv: async () => ({ saved: false, rows: usage.csv().rows }) } };
}
