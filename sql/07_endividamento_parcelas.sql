-- Cronograma de parcelas (principal x juros) dos contratos de endividamento, conforme o descritivo do banco.
create table if not exists public.endividamento_parcelas (
  id bigint generated always as identity primary key,
  cliente_id text not null,
  contrato text not null,
  numero integer not null,
  vencimento date not null,
  valor_parcela numeric(14,2),
  amortizacao numeric(14,2),
  juros numeric(14,2),
  saldo_devedor_apos numeric(14,2),
  created_at timestamptz not null default now(),
  unique (cliente_id, contrato, numero)
);
create index if not exists endividamento_parcelas_idx on public.endividamento_parcelas (cliente_id, contrato, vencimento);
alter table public.endividamento_parcelas enable row level security;
drop policy if exists endividamento_parcelas_acesso on public.endividamento_parcelas;
create policy endividamento_parcelas_acesso on public.endividamento_parcelas for all to authenticated using (true) with check (true);
