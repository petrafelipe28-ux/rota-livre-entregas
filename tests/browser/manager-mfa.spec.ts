import { test, expect } from '@playwright/test';

test('gestor inscrito precisa concluir MFA antes de consultar a operação',async ({page})=>{
  const id='b7e9f5b5-4f63-44a6-a6cb-a3506ab1448a';
  const factorId='d3b9f8f7-9fca-47e3-87e8-e669935c8653';
  const user={id,aud:'authenticated',role:'authenticated',email:'gestor-mfa@example.test',factors:[{id:factorId,factor_type:'totp',status:'verified',friendly_name:'Autenticador teste',created_at:'2026-12-01T00:00:00Z',updated_at:'2026-12-01T00:00:00Z'}]};
  const profile={id,name:'Gestor MFA Teste',role:'manager',active:true};
  const encode=(value:object)=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const session=(aal:'aal1'|'aal2')=>{
    const access_token=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:id,aal,exp:Math.floor(Date.now()/1000)+3600,amr:[{method:'password',timestamp:1},...(aal==='aal2'?[{method:'totp',timestamp:2}]:[])]})+'.c2lnbmF0dXJl';
    return {access_token,refresh_token:'test-refresh',token_type:'bearer',expires_in:3600,user};
  };
  let authorized=false,operationalReads=0,attempts=0;
  await page.route('https://example.test/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS, PATCH, DELETE','Access-Control-Allow-Headers':'*','Content-Range':'0-0/1'};
    if(request.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const respond=(json:unknown,status=200)=>route.fulfill({status,headers,json});
    if(url.pathname==='/auth/v1/token')return respond(session(authorized?'aal2':'aal1'));
    if(url.pathname==='/auth/v1/user')return respond(user);
    if(url.pathname.endsWith('/challenge'))return respond({id:'challenge-1',type:'totp',expires_at:Math.floor(Date.now()/1000)+60});
    if(url.pathname.endsWith('/verify')){
      attempts++;
      if(request.postDataJSON().code!=='123456')return respond({code:'mfa_verification_failed',message:'invalid code'},422);
      authorized=true;return respond(session('aal2'));
    }
    if(url.pathname==='/rest/v1/profiles')return respond(request.headers().accept?.includes('application/vnd.pgrst.object')?profile:[profile]);
    if(url.pathname.startsWith('/rest/v1/'))operationalReads++;
    return respond([]);
  });
  await page.goto('/');
  await page.getByLabel('E-mail').fill(user.email);
  await page.getByLabel('Senha',{exact:true}).fill('SenhaFicticia123');
  await page.getByRole('button',{name:'Entrar',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Verificação de segurança'})).toBeVisible();
  expect(operationalReads).toBe(0);
  await page.getByLabel('Código de seis dígitos').fill('999999');
  await page.getByRole('button',{name:'Verificar identidade'}).click();
  await expect(page.getByRole('alert').filter({hasText:'Código inválido'})).toBeVisible();
  expect(operationalReads).toBe(0);
  await page.getByLabel('Código de seis dígitos').fill('123456');
  await page.getByRole('button',{name:'Verificar identidade'}).click();
  await expect(page.getByRole('heading',{name:'Verificação de segurança'})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Visão geral das entregas',exact:true})).toBeVisible();
  expect(attempts).toBe(2);
  expect(operationalReads).toBeGreaterThan(0);
});
