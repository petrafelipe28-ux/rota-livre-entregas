-- Catálogo dos objetos criados ou substituídos pelas duas migrations; somente leitura.
with objects as (
  select c.oid,n.nspname,c.relname,c.relrowsecurity,c.relforcerowsecurity
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='private' and c.relkind='r' and c.relname in
    ('operational_units','route_operational_units','next_day_route_reservations','cep_driver_plans','cep_driver_chunks',
     'cep_driver_plan_rows','cep_driver_plan_changes','cep_driver_active_plan','cep_driver_activation_history')
), functions as (
  select p.oid,n.nspname,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='public' and p.proname in ('create_route','get_next_day_route_units','list_operational_units','assign_next_day_unit',
    'create_next_day_selected_routes','begin_cep_driver_plan','append_cep_driver_chunk','get_cep_driver_plan_progress',
    'find_cep_driver_plan','list_cep_driver_plans','read_cep_driver_plan','update_cep_driver_plan_row','activate_cep_driver_plan','is_manager','approve_distribution'))
    or (n.nspname='private' and p.proname in ('guard_next_day_reserved_scope','distribution_decision','distribution_decision_before_cep_driver',
      'departure_invoice_values','guard_departure_capacity','lock_departure_financial_write','guard_departure_route',
      'guard_route_financial_assignment','guard_invoice_edit_capacity','lock_route_financial_assignment'))
), base_tables as (
  select c.oid,c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r' and c.relname in
    ('profiles','routes','deliveries','events','delivery_departures','delivery_departure_requests',
     'delivery_coverages','distribution_batches','distribution_items','distribution_audit')
)
select jsonb_build_object(
  'base_access',coalesce((select jsonb_agg(jsonb_build_object('name',relname,'rls',relrowsecurity,
    'anon_select',has_table_privilege('anon',oid,'select'),'auth_select',has_table_privilege('authenticated',oid,'select'),
    'anon_write',has_table_privilege('anon',oid,'insert,update,delete'),'auth_write',has_table_privilege('authenticated',oid,'insert,update,delete')) order by relname) from base_tables),'[]'::jsonb),
  'base_policies',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'name',p.polname,'permissive',p.polpermissive,'command',p.polcmd,
    'roles',(select coalesce(jsonb_agg(r.rolname order by r.rolname),'[]'::jsonb) from pg_roles r where r.oid=any(p.polroles)),
    'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) order by o.relname,p.polname)
    from base_tables o join pg_policy p on p.polrelid=o.oid),'[]'::jsonb),
  'tables',coalesce((select jsonb_agg(jsonb_build_object('name',nspname||'.'||relname,'rls',relrowsecurity,'force_rls',relforcerowsecurity,
    'anon_select',has_table_privilege('anon',oid,'select'),'auth_select',has_table_privilege('authenticated',oid,'select'),
    'anon_write',has_table_privilege('anon',oid,'insert,update,delete'),'auth_write',has_table_privilege('authenticated',oid,'insert,update,delete')) order by relname) from objects),'[]'::jsonb),
  'table_acl',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'grantee',coalesce(r.rolname,'PUBLIC'),
    'privilege',a.privilege_type,'grantable',a.is_grantable) order by o.relname,coalesce(r.rolname,'PUBLIC'),a.privilege_type)
    from objects o join pg_class c on c.oid=o.oid cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
    left join pg_roles r on r.oid=a.grantee),'[]'::jsonb),
  'columns',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
    'not_null',a.attnotnull,'identity',a.attidentity,'default',pg_get_expr(d.adbin,d.adrelid)) order by o.relname,a.attnum)
    from objects o join pg_attribute a on a.attrelid=o.oid and a.attnum>0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum),'[]'::jsonb),
  'constraints',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'name',c.conname,'definition',pg_get_constraintdef(c.oid)) order by o.relname,c.conname)
    from objects o join pg_constraint c on c.conrelid=o.oid),'[]'::jsonb),
  'indexes',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'name',i.relname,'definition',pg_get_indexdef(ix.indexrelid)) order by o.relname,i.relname)
    from objects o join pg_index ix on ix.indrelid=o.oid join pg_class i on i.oid=ix.indexrelid),'[]'::jsonb),
  'policies',coalesce((select jsonb_agg(jsonb_build_object('table',o.relname,'name',p.polname,'permissive',p.polpermissive,'command',p.polcmd,
    'roles',(select coalesce(jsonb_agg(r.rolname order by r.rolname),'[]'::jsonb) from pg_roles r where r.oid=any(p.polroles)),
    'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) order by o.relname,p.polname)
    from objects o join pg_policy p on p.polrelid=o.oid),'[]'::jsonb),
  'functions',coalesce((select jsonb_agg(jsonb_build_object('name',f.nspname||'.'||f.proname,'args',pg_get_function_identity_arguments(f.oid),
    'hash',md5(replace(pg_get_functiondef(f.oid),chr(13),'')),'security_definer',p.prosecdef,'settings',p.proconfig,
    'anon_execute',has_function_privilege('anon',f.oid,'execute'),'auth_execute',has_function_privilege('authenticated',f.oid,'execute')) order by f.nspname,f.proname,pg_get_function_identity_arguments(f.oid))
    from functions f join pg_proc p on p.oid=f.oid),'[]'::jsonb),
  'function_acl',coalesce((select jsonb_agg(jsonb_build_object('name',f.nspname||'.'||f.proname,'args',pg_get_function_identity_arguments(f.oid),
    'grantee',coalesce(r.rolname,'PUBLIC'),'privilege',a.privilege_type,'grantable',a.is_grantable)
    order by f.nspname,f.proname,pg_get_function_identity_arguments(f.oid),coalesce(r.rolname,'PUBLIC'),a.privilege_type)
    from functions f join pg_proc p on p.oid=f.oid cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    left join pg_roles r on r.oid=a.grantee),'[]'::jsonb),
  'triggers',coalesce((select jsonb_agg(jsonb_build_object('name',t.tgname,'table',n.nspname||'.'||c.relname,'definition',pg_get_triggerdef(t.oid),
    'enabled',t.tgenabled) order by t.tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where not t.tgisinternal and n.nspname='public' and ((c.relname='routes' and t.tgname in ('guard_next_day_reserved_scope','guard_departure_route','guard_route_financial_assignment','lock_route_financial_assignment'))
      or (c.relname='deliveries' and t.tgname in ('guard_departure_capacity','guard_invoice_edit_capacity','lock_departure_financial_write')))),'[]'::jsonb)
) as catalog;
