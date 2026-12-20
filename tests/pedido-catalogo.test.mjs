import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const migracao = readFileSync(
  new URL("../supabase/migrations/20261220_pedido_para_catalogo.sql", import.meta.url),
  "utf8");

test("botão de catálogo só aparece em pedido pronto/entregue e pago", () => {
  assert.match(html, /status === "pronto" \|\| status === "entregue"/);
  assert.match(html, /falta <= 0\.005/);
  assert.match(html, /data-catalogo-pedido/);
  assert.match(html, />Adicionar ao catálogo<\/button>/);
});

test("cadastro vindo do pedido reaproveita dados e exige foto conferida", () => {
  for (const trecho of [
    "abrirCatalogoDoPedido",
    "categoriaSugeridaPedido",
    "catMakerWorld",
    "catFotoConferida",
    "sem AMS/No AMS, tempo ou gramas",
    "produtoDuplicadoCatalogo",
    "pendente Meta",
    "prepararSyncProduto(produtoSalvo, true)",
  ]) assert.ok(html.includes(trecho), trecho);
});

test("migração guarda link do MakerWorld e pedido de origem sem apagar dados", () => {
  assert.match(migracao, /add column if not exists link_makerworld/);
  assert.match(migracao, /add column if not exists origem_orcamento_id/);
  assert.doesNotMatch(migracao, /\b(drop table|delete from|truncate)\b/i);
});
