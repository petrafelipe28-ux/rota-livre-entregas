insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('delivery-documents','delivery-documents',false,10485760,array['application/xml','text/xml','application/pdf','image/jpeg','image/png']) on conflict do nothing;
create policy authorized_document_read on storage.objects for select to authenticated
using(bucket_id='delivery-documents' and exists(select 1 from public.documents d join public.deliveries x on x.id=d.delivery_id where d.object_path=name and public.can_access_route(x.route_id)));
-- Escrita documental reservada para uma futura API que valide arquivo e vínculo.
-- Bucket privado: não há política pública de leitura ou upload.
