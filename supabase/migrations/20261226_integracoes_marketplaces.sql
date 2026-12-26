-- Integrações Mercado Livre + Shopee, etapa 1 (26/12/2026).
-- Aditiva e idempotente. Tokens NÃO ficam nestas tabelas legíveis pelo app:
-- ficam só em variáveis de ambiente da Vercel / cofre do servidor.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.integracoes_canais (
  id uuid primary key default extensions.gen_random_uuid(),
  canal text not null unique check (canal in ('mercado_livre','shopee')),
  status text not null default 'aguardando' check (status in ('aguardando','em_analise','conectado','erro','desconectado')),
  conta_externa_id text,
  conta_externa_nome text,
  ultima_sincronizacao_em timestamptz,
  ultimo_erro text,
  dados jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists public.pedidos_externos (
  id uuid primary key default extensions.gen_random_uuid(),
  canal text not null check (canal in ('mercado_livre','shopee')),
  pedido_externo_id text not null,
  status text,
  comprador_nome text,
  total numeric,
  liquido_estimado numeric,
  orcamento_id uuid references public.orcamentos(id) on delete set null,
  dados jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (canal, pedido_externo_id)
);

create table if not exists public.anuncios_externos (
  id uuid primary key default extensions.gen_random_uuid(),
  canal text not null check (canal in ('mercado_livre','shopee')),
  anuncio_externo_id text not null,
  produto_id uuid,
  sku text,
  titulo text,
  preco numeric,
  estoque integer,
  status text,
  url text,
  dados jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (canal, anuncio_externo_id)
);

create table if not exists public.integracoes_eventos (
  id uuid primary key default extensions.gen_random_uuid(),
  canal text not null check (canal in ('mercado_livre','shopee')),
  tipo text not null,
  recurso_id text,
  processado boolean not null default false,
  dados jsonb not null default '{}'::jsonb,
  criado_em timestamptz not null default now()
);
create index if not exists integracoes_eventos_pendentes_idx
  on public.integracoes_eventos (canal, processado, criado_em);

insert into public.integracoes_canais (canal, status, conta_externa_nome, dados) values
  ('mercado_livre','aguardando','PRINTARTOFICIAL','{"proximo_passo":"Criar aplicação no Mercado Livre Developers"}'::jsonb),
  ('shopee','aguardando','PrintArt oficial','{"proximo_passo":"Aguardar conversão para CNPJ e primeira venda"}'::jsonb)
on conflict (canal) do nothing;

do $$
declare tabela text;
begin
  foreach tabela in array array['integracoes_canais','pedidos_externos','anuncios_externos','integracoes_eventos']
  loop
    execute format('alter table public.%I enable row level security', tabela);
    execute format('drop policy if exists %I on public.%I', tabela || '_autenticado', tabela);
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)', tabela || '_autenticado', tabela);
  end loop;
end $$;
