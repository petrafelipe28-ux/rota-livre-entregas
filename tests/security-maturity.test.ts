import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDisposableHomologation } from '../src/lib/homologation-guard';
import { securityHealthSchema } from '../src/lib/security-health';

test('homologação recusa produção mesmo com sinalizador descartável e rejeita URL incompatível',()=>{
  for(const ref of ['uegdwuinvypxxhszodxx','uegdwuinivypxxhszodxx'])
    assert.equal(isDisposableHomologation('https://'+ref+'.supabase.co',ref,'true'),false);
  const ref='homologacaoficticia';
  const url='https://'+ref+'.supabase.co';
  assert.equal(isDisposableHomologation(url,ref,'true'),true);
  for(const value of [url+'/rest/v1',url+'?x=1',url+'#x','http://'+ref+'.supabase.co','https://user@'+ref+'.supabase.co','https://outro.supabase.co','not-a-url'])
    assert.equal(isDisposableHomologation(value,ref,'true'),false);
  assert.equal(isDisposableHomologation(url,ref,'false'),false);
  assert.equal(isDisposableHomologation(url,undefined,'true'),false);
});

test('indicadores aceitam somente contagens agregadas válidas, sem dados pessoais',()=>{
  const v={observed_at:'2026-12-14T19:00:00+00:00',auth_records_24h:0,login_records_24h:0,mfa_verification_records_24h:0,recovery_records_24h:0,account_changes_24h:1,session_records:2,cutoff_session_records:1,pending_manager_factors:0};
  assert.deepEqual(securityHealthSchema.parse(v),v);
  for(const invalid of [{...v,auth_records_24h:-1},{...v,login_records_24h:'0'},{...v,observed_at:'invalid'},{...v,email:'example@example.invalid'},{...v,pending_manager_factors:0.5}])
    assert.equal(securityHealthSchema.safeParse(invalid).success,false);
});
