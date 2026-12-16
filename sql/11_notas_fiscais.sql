-- Finanças DGX: notas fiscais emitidas (PDF em bucket privado). Acesso somente admin.
create table if not exists public.dgx_nfs (
  id bigint generated always as identity primary key,
  numero text not null,
  cliente text not null,
  codigo text not null,               -- linha de receita (rec_*)
  emissao date,
  competencia date not null,
  valor numeric(14,2) not null check (valor > 0),
  chave text unique,                  -- chave de acesso da NFS-e
  arquivo text not null,              -- caminho no bucket dgx-nfs
  lancamento_id bigint unique references public.dgx_lancamentos(id) on delete set null,
  criou_lancamento boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.dgx_nfs enable row level security;
drop policy if exists dgx_nfs_admin on public.dgx_nfs;
create policy dgx_nfs_admin on public.dgx_nfs for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dgx-nfs', 'dgx-nfs', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;
drop policy if exists dgx_nfs_arquivos_admin on storage.objects;
create policy dgx_nfs_arquivos_admin on storage.objects for all to authenticated
  using (bucket_id = 'dgx-nfs' and exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')))
  with check (bucket_id = 'dgx-nfs' and exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')));
notify pgrst, 'reload schema';
