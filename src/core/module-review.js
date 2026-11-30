import { randomUUID } from 'node:crypto';
import { decideEvolution, evolutionStatus, previewEvolution, readEvolution, recoverEvolution, reflectModule, undoEvolution } from './evolution.js';
import { commitEvolution } from './evolution-store.js';
import { withModuleLock } from './session-log.js';
import { readModule,engineOf } from './modules.js';
import { snapshotFile,failure } from './cas-store.js';
import { changeModule } from './modules.js';

const turnReceipt = r => r ? {turnId:r.turnId,method:r.method,assets:r.assets,
  ...(r.pendingMemory && {pendingMemory:r.pendingMemory})} : null;

// One mount, no timers, independent clients or background inference.
export async function moduleReview(workspace,directory) {
  let book=await readEvolution(directory), approval, changeReceipt;
  if (book.applying) book=await withModuleLock(directory,()=>recoverEvolution(directory));
  const pendingHint=()=>book.pending?'有待听取意见的改进 · /evolve 查看':'';
  return {
    get book(){return book;}, get approval(){return approval;}, get changeReceipt(){return changeReceipt;},
    get turnChange(){return turnReceipt(Object.values(book.turnUpdates ?? {}).at(-1));},
    changeFor(id){return turnReceipt(book.turnUpdates?.[id]);},
    get preview(){return approval && previewEvolution(approval);}, brief:pendingHint,
    async reload() { book=await readEvolution(directory); },
    async finish(current, privateModule, canSend) {
      changeReceipt=undefined;
      const turns=current.completedTurns, sessionId=current.sessionId, thread=current.liveSession;
      if (!turns.length) return '';
      const attempt=randomUUID(), range={count:turns.length,through:turns.at(-1).seq};
      async function record(status,issue) {
        return withModuleLock(directory,async()=>{
          const b=await recoverEvolution(directory), prior=b.closures?.[sessionId];
          if (prior && !(prior.status==='closing' && prior.attempt===attempt)) throw Error('本次已有收尾记录，不再重复。');
          await commitEvolution(directory,b,{...b,closures:{...b.closures,[sessionId]:{status,attempt,...range,
            at:new Date().toISOString(),...(!privateModule && issue && {issue:String(issue).replace(/[\x00-\x1f]/gu,' ').slice(0,360)})}}});
        });
      }
      try {
        // Persist before asking. A killed host leaves an honest unresolved receipt, never a paid replay.
        await record('closing');
        const config=await readModule(directory);
        if(config.evolvePaused || !turns.some(turn=>!turn.evolvePaused) || !['codex','agy'].includes(engineOf(config))) {
          await record('done');return '本次已在本机结场，答复与原话保留，未调用自动复盘。';
        }
        const askFn=thread?.steward ? (t,s)=>thread.steward(t,{outputSchema:s}) : thread && ((t,s)=>thread.send(t,undefined,{outputSchema:s,settling:true}));
        const ask=askFn && (async(text, outputSchema)=>{
          if (!canSend()) throw Error('原会话已关闭或配置已改变。');
          const result=await askFn(text,outputSchema);
          if (!canSend()) throw Error('原会话已关闭。');
          return result;
        });
        const result=await reflectModule({workspace,directory,turns,sessionId,attempt,ask,privateModule});
        changeReceipt=result.changes;
        return privateModule ? '原会话已收尾 · '+range.count+' 轮。'+(result.pending?'有待听取意见的提案，回到模块用 /evolve 查看。':'') : result.notice;
      } catch(error) {
        let receipt='原话已保存，本次未完成收尾，不会自动重试。'+(privateModule?'':' '+error.message);
        await record('incomplete',error.message).catch(()=>{receipt+='（请以最近的本地收尾回执为准。）';});
        return receipt;
      }
    },
    async command(cmd) {
      book=await readEvolution(directory);
      if(['on','off'].includes(cmd)) {
        if(book.pending)throw failure(409,'BUSY','请先处理待审提案。');
        const m=await readModule(directory),file=await snapshotFile(directory,'module.yaml');
        await changeModule(m,file.version,raw=>({...raw,evolvePaused:cmd==='off'}));
        return cmd==='off'?'已暂停自动复盘，未来回合只保留答复与原话。':'已恢复自动复盘，仅影响未来回合。';
      }
      if (cmd==='undo') {
        const message=await withModuleLock(directory,()=>undoEvolution(directory));
        book=await readEvolution(directory); return message;
      }
      if (cmd!=='view') return '普通对话可当场纠偏并保存合法变化，原会话 /close 时补漏；不会另开后台模型或自动重试。/evolve 查看改进。';
      if (book.pending) { approval=book.pending; return ''; }
      const last=Object.values(book.closures ?? {}).at(-1);
      const receipt=last && '最近一场 · '+last.count+' 轮 · '+({done:'原会话已收尾',closing:'已开始，尚未收到完成回执',incomplete:'未完成收尾，原话保留、不自动重试'}[last.status] ?? '状态未确认');
      return [receipt,evolutionStatus(book)].filter(Boolean).join('\n\n') || '暂无待讨论的改进。普通对话可当场纠偏并保存，结束本次时由原会话补漏。';
    },
    async decide(input,liveSession) {
      const other=/^other\s+([\s\S]+)$/u.exec(input)?.[1];
      if (!approval || (!other && !['y','n'].includes(input))) return '';
      const r=await withModuleLock(directory,()=>decideEvolution({workspace,directory,id:approval.id,decision:other?'o':input,feedback:other,
        ask:liveSession?.steward ? (t,s)=>liveSession.steward(t,{outputSchema:s}) : liveSession && ((t,s)=>liveSession.send(t,undefined,{outputSchema:s,settling:true}))}));
      book=await readEvolution(directory); approval=r.pending; return r.notice;
    },
  };
}
