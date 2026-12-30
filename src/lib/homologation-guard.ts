// O teste hospedado cria contas e registros temporários; nunca deve rodar na produção.
const productionRefs=new Set(['uegdwuinvypxxhszodxx','uegdwuinivypxxhszodxx']);
export function isDisposableHomologation(url:string,ref:string|undefined,disposable:string|undefined):boolean{
  if(disposable!=='true'||!ref||!(/^[a-z0-9]+$/.test(ref))||productionRefs.has(ref))return false;
  try {
    const parsed=new URL(url);
    return parsed.origin==='https://'+ref+'.supabase.co' && parsed.pathname==='/' &&
      !parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash;
  }catch{return false;}
}
