-- Execute dentro da mesma transação de ensaio das duas propostas e finalize com ROLLBACK.
do $test$
declare manager_id uuid:=gen_random_uuid(); driver_id uuid:=gen_random_uuid(); old_sid uuid:=gen_random_uuid(); new_sid uuid:=gen_random_uuid(); claims jsonb; actor_sid uuid:=gen_random_uuid(); n int;
begin
  insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data) values
    (manager_id,'session-test-'||manager_id||'@example.invalid','{"name":"Gestor ensaio sessão"}','{}'),
    (driver_id,'session-test-'||driver_id||'@example.invalid','{"name":"Motorista ensaio sessão"}','{}');
  update public.profiles set role='manager' where id=manager_id;
  insert into auth.sessions(id,user_id,aal,created_at,updated_at) values(actor_sid,manager_id,'aal1',clock_timestamp(),clock_timestamp()),(old_sid,driver_id,'aal1',clock_timestamp(),clock_timestamp());
  claims:=jsonb_build_object('sub',driver_id,'session_id',old_sid,'aal','aal1','role','authenticated','amr',jsonb_build_array(jsonb_build_object('method','password')));
  perform set_config('request.jwt.claim.sub',driver_id::text,true);
  perform set_config('request.jwt.claims',claims::text,true);
  if not public.operation_session_valid() then raise exception 'Sessão anterior rejeitada'; end if;
  update auth.users set email='changed-'||driver_id||'@example.invalid',raw_app_meta_data=jsonb_build_object('rotas_admin_action',jsonb_build_object('action','edit','actor',manager_id,'nonce',gen_random_uuid())) where id=driver_id;
  if public.operation_session_valid() then raise exception 'Sessão anterior sobreviveu à troca administrativa'; end if;
  if public.can_access_route(gen_random_uuid()) or public.can_read_approved_distribution(gen_random_uuid(),null) then raise exception 'Leitura indevida'; end if;
  begin
    perform public.get_departure_financial_summaries(driver_id,current_date);
    raise exception 'Financeiro acessível por sessão revogada';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_departure_order(current_date,null,'{}','{}');
    raise exception 'Ordenação acessível por sessão revogada';
  exception when insufficient_privilege then null; end;
  execute 'set local role authenticated';
  select count(*) into n from public.profiles where id=driver_id;
  execute 'reset role';
  if n<>0 then raise exception 'RLS permitiu sessão revogada'; end if;
  insert into auth.sessions(id,user_id,aal,created_at,updated_at) values(new_sid,driver_id,'aal1',clock_timestamp(),clock_timestamp());
  perform set_config('request.jwt.claims',jsonb_set(claims,'{session_id}',to_jsonb(new_sid))::text,true);
  if not public.operation_session_valid() then raise exception 'Novo login bloqueado'; end if;
  execute 'set local role authenticated';
  select count(*) into n from public.profiles where id=driver_id;
  execute 'reset role';
  if n<>1 then raise exception 'Novo login não leu o próprio perfil'; end if;
  update public.profiles set active=false where id=driver_id;
  update public.profiles set active=true where id=driver_id;
  if public.operation_session_valid() then raise exception 'Sessão revogada reativada indevidamente'; end if;
  if has_function_privilege('anon','public.operation_session_valid()','EXECUTE') or has_table_privilege('authenticated','private.account_session_cutoffs','SELECT,INSERT,UPDATE,DELETE') then raise exception 'ACL indevida'; end if;
end $test$;
select true as revocation_rehearsal_ok;
