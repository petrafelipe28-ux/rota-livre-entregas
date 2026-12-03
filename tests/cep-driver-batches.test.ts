import {test} from 'node:test';
import assert from 'node:assert/strict';
import {saveCepDriverBatches,type CepDriverProgress} from '../src/lib/cep-driver-batches';

test('retoma apenas lotes ausentes após resposta perdida',async()=>{
  const rows=Array.from({length:2500},(_,i)=>({cep:String(i).padStart(8,'0'),driver_id:'driver'}));
  const chunks=new Map<number,unknown[]>();
  let fail=true;
  const sent:number[]=[];
  const rpc=async(name:string,args:Record<string,unknown>):Promise<unknown>=>{
    if(name==='begin_cep_driver_plan') return 'id';
    if(name==='get_cep_driver_plan_progress') return {total:rows.length,confirmed:[...chunks.values()].reduce((n,c)=>n+c.length,0),chunks:[...chunks.keys()]};
    const chunk=args.p_chunk as number;
    sent.push(chunk);
    chunks.set(chunk,args.p_rows as unknown[]);
    if(chunk===1 && fail) {fail=false;throw new Error('resposta perdida');}
    return [...chunks.values()].reduce((n,c)=>n+c.length,0);
  };
  const progress:CepDriverProgress[]=[];
  const options={id:'id',filename:'arquivo.xlsx',hash:'a'.repeat(64),sheet:'Dados',rows,rpc,onProgress:(p:CepDriverProgress)=>progress.push(p)};
  await saveCepDriverBatches(options);
  assert.deepEqual(sent,[0,1,2]);
  assert.equal(progress.at(-1)?.confirmed,2500);
});

test('não relata sucesso quando o lote falha antes da confirmação',async()=>{
  const rows=[{cep:'07010001',driver_id:'driver'}];
  const rpc=async(name:string):Promise<unknown>=>{
    if(name==='begin_cep_driver_plan')return 'id';
    if(name==='get_cep_driver_plan_progress')return {total:1,confirmed:0,chunks:[]};
    throw new Error('falha antes do commit');
  };
  await assert.rejects(saveCepDriverBatches({id:'id',filename:'x',hash:'a'.repeat(64),sheet:'Dados',rows,rpc,onProgress:()=>{}}),/falha antes do commit/);
});
