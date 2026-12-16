-- Finanças DGX (área pessoal): lançamentos realizados, orçamento (cenários 1 e 2) e parâmetros.
-- Acesso somente admin. Os valores do orçamento ficam só no banco (o site é público).
create table if not exists public.dgx_lancamentos (
  id bigint generated always as identity primary key,
  competencia date not null,          -- mês de referência (DRE)
  data_caixa date,                    -- quando entrou/saiu (fluxo de caixa); nulo = em aberto
  codigo text not null,
  descricao text,
  valor numeric(14,2) not null check (valor >= 0),
  created_at timestamptz not null default now()
);
create table if not exists public.dgx_orcamento (
  ano integer not null,
  cenario integer not null check (cenario in (1,2)),
  mes integer not null check (mes between 1 and 12),
  codigo text not null,
  valor numeric(14,2) not null default 0,
  primary key (ano, cenario, mes, codigo)
);
create table if not exists public.dgx_parametros (
  chave text primary key,             -- aliquota | saldo_2026 | saldo_orc_2027
  valor numeric(14,4) not null
);
do $$
declare t text;
begin
  foreach t in array array['dgx_lancamentos','dgx_orcamento','dgx_parametros'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format($p$create policy %I on public.%I for all to authenticated
      using (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')))
      with check (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')))$p$, t || '_admin', t);
  end loop;
end $$;
create table if not exists public.dgx_notas (
  id integer primary key check (id = 1),
  texto text not null default '',
  updated_at timestamptz not null default now()
);
alter table public.dgx_notas enable row level security;
drop policy if exists dgx_notas_admin on public.dgx_notas;
create policy dgx_notas_admin on public.dgx_notas for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and (p.is_admin is true or p.tipo = 'admin')));
notify pgrst, 'reload schema';
