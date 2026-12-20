-- Pedido concluído -> catálogo interno (20/12/2026).
-- Migração aditiva/idempotente: guarda o link do MakerWorld e o pedido de
-- origem no produto, sem apagar dados, alterar preços ou publicar no Meta.
-- A RLS existente de catalogo_produtos continua valendo para as colunas novas.

alter table public.catalogo_produtos
  add column if not exists link_makerworld text,
  add column if not exists origem_orcamento_id uuid
    references public.orcamentos(id) on delete set null;

create index if not exists catalogo_produtos_origem_orcamento_idx
  on public.catalogo_produtos (origem_orcamento_id)
  where origem_orcamento_id is not null;

create index if not exists catalogo_produtos_link_makerworld_idx
  on public.catalogo_produtos (lower(link_makerworld))
  where link_makerworld is not null and btrim(link_makerworld) <> '';

comment on column public.catalogo_produtos.link_makerworld is
  'Link do modelo no MakerWorld, quando o produto veio de um modelo conhecido.';
comment on column public.catalogo_produtos.origem_orcamento_id is
  'Pedido/orçamento concluído que originou o item do catálogo, quando houver.';
