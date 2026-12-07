export type CepDriverBatchRow = {cep:string;driver_id:string} | {cep:string;driver_id:null;route_metadata:unknown};
export type CepDriverProgress = {total:number;confirmed:number;chunks:number[]};
export type CepDriverBatchRpc = (name:string,args:Record<string,unknown>)=>Promise<unknown>;

// The caller retains the import ID and hashes the complete normalized rows (including
// driver IDs and their order), not just the file, before resuming after a reload.
// Server-side payload comparison makes retrying after an unknown response safe.
export async function saveCepDriverBatches(options:{
  id:string;filename:string;hash:string;sheet:string;rows:CepDriverBatchRow[];
  rpc:CepDriverBatchRpc;onProgress:(progress:CepDriverProgress)=>void;
}) {
  const {id,filename,hash,sheet,rows,rpc,onProgress}=options;
  if (!rows.length || rows.length>50000) throw new Error('Quantidade de registros inválida.');
  const actualId=await rpc('begin_cep_driver_plan',{p_id:id,p_filename:filename,p_hash:hash,p_sheet:sheet,p_total:rows.length});
  if(typeof actualId!=='string') throw new Error('O banco não confirmou a importação.');
  const progress=await rpc('get_cep_driver_plan_progress',{p_id:actualId}) as CepDriverProgress;
  if (progress.total!==rows.length || !Array.isArray(progress.chunks)) throw new Error('Progresso da importação incompatível.');
  onProgress(progress);
  const completed=new Set(progress.chunks);
  for(let start=0;start<rows.length;start+=1000) {
    const chunk=start/1000;
    if(completed.has(chunk)) continue;
    let confirmed:unknown;
    try {
      confirmed=await rpc('append_cep_driver_chunk',{p_id:actualId,p_chunk:chunk,p_rows:rows.slice(start,start+1000)});
    } catch (cause) {
      // A resposta pode ter se perdido depois do commit. Consulte o resultado
      // persistido antes de decidir se é necessário repetir o lote.
      let recovered:CepDriverProgress;
      try { recovered=await rpc('get_cep_driver_plan_progress',{p_id:actualId}) as CepDriverProgress; }
      catch { throw new Error('Não foi possível confirmar o resultado do lote. Reconecte e retome a importação.'); }
      if (recovered.total!==rows.length || !Array.isArray(recovered.chunks)) throw new Error('Progresso da importação incompatível.');
      if (!recovered.chunks.includes(chunk)) throw cause;
      confirmed=recovered.confirmed;
    }
    if(typeof confirmed!=='number' || !Number.isInteger(confirmed) || confirmed<0 || confirmed>rows.length)
      throw new Error('O banco não confirmou o progresso. Consulte a importação antes de retomar.');
    completed.add(chunk);
    onProgress({total:rows.length,confirmed,chunks:[...completed].sort((a,b)=>a-b)});
  }
  return actualId;
}
