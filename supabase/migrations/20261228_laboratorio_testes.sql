-- Laboratório Print Art: testes salvos do gerador do copo (28/12/2026).
-- Aditiva e idempotente. RLS para autenticados, igual às outras tabelas.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.laboratorio_testes (
  id uuid primary key default extensions.gen_random_uuid(),
  nome text not null,
  padrao text not null default 'custom',
  parametros jsonb not null default '{}'::jsonb,
  nome_personalizado text,
  tem_logo boolean not null default false,
  cor_faixa text,
  cor_letra text,
  gramas_estimadas numeric,
  horas_estimadas numeric,
  custo_estimado numeric,
  preco_estimado numeric,
  observacao text,
  status_fisico text not null default 'pendente'
    check (status_fisico in ('pendente','aprovado','reprovado')),
  criado_por uuid,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists laboratorio_testes_criado_idx
  on public.laboratorio_testes (criado_em desc);

alter table public.laboratorio_testes enable row level security;
drop policy if exists laboratorio_testes_autenticado on public.laboratorio_testes;
create policy laboratorio_testes_autenticado on public.laboratorio_testes
  for all to authenticated using (true) with check (true);
