-- Roadmap Print Art, etapas 2 a 10 (20/12/2026).
--
-- Aprovada pelo senhor e aplicada em 20/12/2026. Esta migração é
-- idempotente e aditiva: não apaga dados, não altera preços, não desconta
-- estoque, não ativa agendamento e não comanda a impressora.
-- O front-end novo também funciona antes dela, guardando os campos novos em
-- orcamentos.dados.roadmap e em reservas locais; depois dela, os mesmos
-- campos passam a ter colunas/tabelas próprias e compartilhadas.

create extension if not exists pgcrypto with schema extensions;

-- Etapa 9: clientes reutilizáveis (o pedido continua guardando nome/WhatsApp
-- para não quebrar o histórico já existente).
create table if not exists public.clientes (
  id uuid primary key default extensions.gen_random_uuid(),
  nome text not null,
  whatsapp text,
  whatsapp_normalizado text generated always as (
    nullif(regexp_replace(coalesce(whatsapp, ''), '[^0-9]', '', 'g'), '')
  ) stored,
  bairro text,
  endereco text,
  observacoes text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create unique index if not exists clientes_whatsapp_normalizado_uidx
  on public.clientes (whatsapp_normalizado)
  where whatsapp_normalizado is not null;
create index if not exists clientes_nome_idx
  on public.clientes (lower(nome));

-- Etapas 2, 3, 5, 7 e 9: campos operacionais do pedido/orçamento.
alter table public.orcamentos
  add column if not exists cliente_id uuid references public.clientes(id) on delete set null,
  add column if not exists prioridade integer not null default 0,
  add column if not exists ordem_fila integer,
  add column if not exists cor_principal text,
  add column if not exists personalizacao text,
  add column if not exists bairro text,
  add column if not exists endereco_entrega text,
  add column if not exists entrega_status text not null default 'pendente',
  add column if not exists entrega_ordem integer,
  add column if not exists impressao_serial text,
  add column if not exists impressao_tarefa_id text,
  add column if not exists impressao_arquivo text,
  add column if not exists impressao_status text,
  add column if not exists impressao_inicio_em timestamptz,
  add column if not exists impressao_fim_em timestamptz,
  add column if not exists custo_real jsonb not null default '{}'::jsonb;

alter table public.orcamentos
  drop constraint if exists orcamentos_entrega_status_check;
alter table public.orcamentos
  add constraint orcamentos_entrega_status_check
  check (entrega_status in ('pendente', 'pronto', 'saiu', 'entregue', 'retirada'));

create index if not exists orcamentos_fila_idx
  on public.orcamentos (status, producao_status, prioridade desc, prazo_entrega, ordem_fila);
create index if not exists orcamentos_impressao_tarefa_idx
  on public.orcamentos (impressao_tarefa_id)
  where impressao_tarefa_id is not null;
create index if not exists orcamentos_cliente_idx
  on public.orcamentos (cliente_id)
  where cliente_id is not null;

-- Etapa 4: pesagem real. peso_restante_g continua sendo o saldo usado pelo
-- aplicativo; a pesagem registra estimado antes, tara, medido e divergência.
alter table public.filamentos
  add column if not exists peso_tara_g numeric,
  add column if not exists peso_medido_g numeric,
  add column if not exists pesado_em timestamptz,
  add column if not exists divergencia_ultima_g numeric,
  add column if not exists ponto_reposicao_g numeric not null default 200;

create table if not exists public.pesagens_filamento (
  id uuid primary key default extensions.gen_random_uuid(),
  filamento_id uuid not null references public.filamentos(id) on delete cascade,
  peso_estimado_antes_g numeric,
  peso_bruto_g numeric,
  peso_tara_g numeric not null default 0,
  peso_medido_g numeric not null check (peso_medido_g >= 0),
  divergencia_g numeric,
  observacao text,
  criado_em timestamptz not null default now()
);
create index if not exists pesagens_filamento_idx
  on public.pesagens_filamento (filamento_id, criado_em desc);

-- Etapas 5 e 8: custo de referência e preparação de sincronização do catálogo.
-- Nenhum campo aqui altera o Meta sozinho; sync_status só registra preparo.
alter table public.catalogo_produtos
  add column if not exists sku text,
  add column if not exists meta_product_id text,
  add column if not exists tempo_min numeric,
  add column if not exists gramas numeric,
  add column if not exists custo_estimado numeric,
  add column if not exists personalizado boolean not null default false,
  add column if not exists sync_status text not null default 'nao_preparado',
  add column if not exists sync_hash text,
  add column if not exists sync_preparado_em timestamptz,
  add column if not exists sync_erro text,
  add column if not exists sync_pendencias jsonb not null default '[]'::jsonb;

alter table public.catalogo_produtos
  drop constraint if exists catalogo_produtos_sync_status_check;
alter table public.catalogo_produtos
  add constraint catalogo_produtos_sync_status_check
  check (sync_status in ('nao_preparado', 'pendente', 'preparado', 'sincronizado', 'erro'));
create unique index if not exists catalogo_produtos_sku_uidx
  on public.catalogo_produtos (lower(sku))
  where sku is not null and btrim(sku) <> '';
create unique index if not exists catalogo_produtos_meta_uidx
  on public.catalogo_produtos (meta_product_id)
  where meta_product_id is not null and btrim(meta_product_id) <> '';

create table if not exists public.catalogo_sincronizacao (
  id uuid primary key default extensions.gen_random_uuid(),
  produto_id uuid not null references public.catalogo_produtos(id) on delete cascade,
  canal text not null default 'meta_whatsapp',
  status text not null default 'preparado',
  hash_conteudo text,
  payload jsonb not null default '{}'::jsonb,
  pendencias jsonb not null default '[]'::jsonb,
  erro text,
  preparado_em timestamptz not null default now(),
  sincronizado_em timestamptz,
  unique (produto_id, canal)
);

-- Etapa 2/5/6: ligação explícita impressão -> pedido e custo real.
alter table public.impressoes_historico
  add column if not exists orcamento_id uuid references public.orcamentos(id) on delete set null,
  add column if not exists custo_real numeric,
  add column if not exists custo_detalhe jsonb not null default '{}'::jsonb;
create index if not exists impressoes_historico_orcamento_idx
  on public.impressoes_historico (orcamento_id)
  where orcamento_id is not null;

-- Etapa 9: entrega como registro próprio, sem apagar o status do pedido.
create table if not exists public.entregas (
  id uuid primary key default extensions.gen_random_uuid(),
  orcamento_id uuid not null unique references public.orcamentos(id) on delete cascade,
  cliente_id uuid references public.clientes(id) on delete set null,
  bairro text,
  endereco text,
  data_prevista date,
  status text not null default 'pendente',
  ordem_rota integer,
  entregue_em timestamptz,
  observacoes text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  check (status in ('pendente', 'pronto', 'saiu', 'entregue', 'retirada'))
);
create index if not exists entregas_rota_idx
  on public.entregas (data_prevista, status, ordem_rota, bairro);

-- Etapa 10: manutenção da JUDITI por data e/ou horas impressas.
create table if not exists public.manutencao_registros (
  id uuid primary key default extensions.gen_random_uuid(),
  serial text,
  impressora_nome text not null default 'JUDITI',
  tipo text not null,
  descricao text,
  peca_trocada text,
  custo numeric,
  horas_impressora numeric,
  proxima_data date,
  proxima_horas numeric,
  realizado_em timestamptz not null default now(),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists manutencao_registros_idx
  on public.manutencao_registros (serial, realizado_em desc);
create index if not exists manutencao_proxima_idx
  on public.manutencao_registros (proxima_data, proxima_horas);

-- RLS no mesmo padrão do aplicativo: login compartilhado autenticado lê e
-- escreve; anônimo não acessa. service_role continua para o monitor Bambu.
do $$
declare
  tabela text;
begin
  foreach tabela in array array[
    'clientes', 'pesagens_filamento', 'catalogo_sincronizacao',
    'entregas', 'manutencao_registros'
  ] loop
    execute format('alter table public.%I enable row level security', tabela);
    execute format('revoke all on table public.%I from public, anon, authenticated', tabela);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', tabela);
    execute format('grant all on table public.%I to service_role', tabela);
    execute format('drop policy if exists %I on public.%I',
      tabela || '_autenticado', tabela);
    execute format(
      'create policy %I on public.%I for all to authenticated using (true) with check (true)',
      tabela || '_autenticado', tabela);
  end loop;
end $$;

comment on table public.clientes is
  'Clientes reutilizáveis da Print Art; pedidos antigos mantêm nome/WhatsApp próprios.';
comment on table public.pesagens_filamento is
  'Pesagens reais de rolo com tara e divergência contra o saldo estimado.';
comment on table public.catalogo_sincronizacao is
  'Preparo local de sincronização do catálogo; não altera o Meta sozinho.';
comment on table public.entregas is
  'Rota/status de entrega por pedido, complementar ao status de produção.';
comment on table public.manutencao_registros is
  'Cuidados, peças e próximos vencimentos da JUDITI por data/horas.';
