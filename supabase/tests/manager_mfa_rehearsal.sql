-- Execute exclusivamente após instalar manager_mfa_hardening.sql em banco de homologação,
-- ou dentro da MESMA transação de ensaio antes do ROLLBACK. Não executar isoladamente em produção.
do $test$
declare manager_id uuid:=gen_random_uuid(); driver_id uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); factor uuid:=gen_random_uuid(); claims jsonb;
begin
  insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data) values
    (manager_id,'mfa-test-'||manager_id||'@example.invalid','{"name":"Gestor ensaio MFA"}','{}'),
    (driver_id,'mfa-test-'||driver_id||'@example.invalid','{"name":"Motorista ensaio MFA"}','{}');
  update public.profiles set role='manager' where id=manager_id;
  insert into auth.sessions(id,user_id,aal,created_at,updated_at) values(sid,manager_id,'aal1',now(),now());
  claims:=jsonb_build_object('sub',manager_id,'session_id',sid,'aal','aal1','role','authenticated','amr',jsonb_build_array(jsonb_build_object('method','password')));
  perform set_config('request.jwt.claim.sub',manager_id::text,true);
  perform set_config('request.jwt.claims',claims::text,true);
  if not public.is_manager() or not public.account_admin_allowed() then raise exception 'Gestor não inscrito foi bloqueado'; end if;
  if (public.security_center_summary()->>'required')::boolean then raise exception 'Obrigatoriedade ativada indevidamente'; end if;
  insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values(factor,manager_id,'totp','verified',now(),now());
  if public.is_manager() or public.account_admin_allowed() then raise exception 'Gestor inscrito passou sem MFA'; end if;
  begin
    perform public.security_center_summary();
    raise exception 'Painel administrativo passou sem MFA';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_driver_cargo_limit(driver_id,0,100);
    raise exception 'Financeiro passou sem MFA';
  exception when insufficient_privilege then null; end;
  begin
    perform public.move_delivery_to_next_departure(gen_random_uuid(),gen_random_uuid(),1,'Ensaio');
    raise exception 'Mudança de saída passou sem MFA';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_set(claims,'{aal}','"aal2"')::text,true);
  if public.is_manager() then raise exception 'JWT aal2 com sessão aal1 autorizado'; end if;
  update auth.sessions set aal='aal2',factor_id=factor where id=sid;
  if not public.is_manager() or not public.account_admin_allowed() then raise exception 'MFA válida rejeitada'; end if;
  perform public.security_center_summary();
  perform set_config('request.jwt.claims',jsonb_set(jsonb_set(claims,'{aal}','"aal2"'),'{amr}','[{"method":"recovery"}]')::text,true);
  if public.is_manager() then raise exception 'Sessão de recuperação autorizada'; end if;
  perform set_config('request.jwt.claims',jsonb_set(jsonb_set(claims,'{aal}','"aal2"'),'{session_id}',to_jsonb(gen_random_uuid()))::text,true);
  if public.is_manager() then raise exception 'Sessão inexistente autorizada'; end if;
  perform set_config('request.jwt.claim.sub',driver_id::text,true);
  perform set_config('request.jwt.claims',jsonb_set(claims,'{sub}',to_jsonb(driver_id))::text,true);
  if public.is_manager() then raise exception 'Motorista autorizado como gestor'; end if;
  if has_function_privilege('anon','public.security_center_summary()','EXECUTE') or has_table_privilege('authenticated','private.manager_mfa_policy','SELECT,INSERT,UPDATE,DELETE') then raise exception 'ACL indevida'; end if;
end $test$;
select true as mfa_rehearsal_ok;
