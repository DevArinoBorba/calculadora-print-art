import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  decidirInicio,
  decidirAvisosTelemetria,
  decidirConclusao,
  decidirAtualizacaoPedido,
  verificarAssinaturaMonitor,
} from "../api/bambu.js";

const dispositivo = { serial: "SERIAL-TESTE", nome: "JUDITI" };
const anterior = (estado, dados = {}, atualizado_em = "2026-12-20T03:00:00.000Z") => ({
  estado, dados, atualizado_em,
});

test("HMAC aceita assinatura fresca e recusa corpo alterado ou timestamp velho", () => {
  const segredo = "segredo-de-teste-com-mais-de-32-caracteres";
  const corpo = '{"acao":"monitor"}';
  const agora = 1797741600;
  const assinatura = crypto.createHmac("sha256", segredo)
    .update(agora + "." + corpo).digest("hex");
  const req = { headers: {
    "x-printart-timestamp": String(agora),
    "x-printart-signature": assinatura,
  } };
  assert.equal(verificarAssinaturaMonitor(req, corpo, segredo, agora), true);
  assert.equal(verificarAssinaturaMonitor(req, '{"acao":"estado"}', segredo, agora), false);
  assert.equal(verificarAssinaturaMonitor(req, corpo, segredo, agora + 121), false);
});

test("início é detectado mesmo se a peça já pausou entre leituras", () => {
  const aviso = decidirInicio(
    anterior("pronta", { tarefaId: "antiga" }),
    { estado: "pausada", tarefaId: "nova", arquivo: "peca.gcode" },
    dispositivo);
  assert.equal(aviso.titulo, "Impressão iniciada");
  assert.equal(aviso.evento, "impressao-inicio:nova");

  const avisos = decidirAvisosTelemetria(
    anterior("pronta", { tarefaId: "antiga", percentual: 100, errosHms: [] }),
    { estado: "pausada", tarefaId: "nova", arquivo: "peca.gcode",
      percentual: 12, hmsConhecido: true, errosTraduzidos: [] },
    dispositivo);
  assert.deepEqual(avisos.map((a) => a.titulo), ["Impressão pausada"]);
});

test("marcos 50 e 90 só disparam com travessia comprovada", () => {
  const avisos = decidirAvisosTelemetria(
    anterior("imprimindo", { tarefaId: "t1", percentual: 49, errosHms: [] }),
    { estado: "imprimindo", tarefaId: "t1", arquivo: "peca.gcode",
      percentual: 91, restanteMin: 4, hmsConhecido: true, errosTraduzidos: [] },
    dispositivo);
  assert.deepEqual(avisos.map((a) => a.evento), [
    "impressao-marco:t1:50",
    "impressao-marco:t1:90",
  ]);

  const semAnterior = decidirAvisosTelemetria(
    anterior("pronta", { tarefaId: "velha", percentual: 100, errosHms: [] }),
    { estado: "imprimindo", tarefaId: "t2", arquivo: "peca.gcode",
      percentual: 80, hmsConhecido: true, errosTraduzidos: [] },
    dispositivo);
  assert.equal(semAnterior.length, 0);
});

test("peça curta concluída entre leituras é reconhecida uma vez", () => {
  assert.deepEqual(
    decidirConclusao(
      anterior("pronta", { tarefaId: "antiga", percentual: 100 }),
      { estado: "concluida", tarefaId: "curta", percentual: 100,
        inicioEm: "2026-12-20T03:02:00.000Z" }),
    { resultado: "concluida", tarefaId: "curta" });

  assert.equal(
    decidirConclusao(
      anterior("concluida", { tarefaId: "curta", percentual: 100 },
        "2026-12-20T03:05:00.000Z"),
      { estado: "concluida", tarefaId: "curta", percentual: 100,
        inicioEm: "2026-12-20T03:02:00.000Z" }),
    null);
});

test("falha entre leituras e conclusão normal são reconhecidas", () => {
  assert.deepEqual(
    decidirConclusao(
      anterior("pronta", { tarefaId: "antiga" }),
      { estado: "falhou", tarefaId: "nova", percentual: 30,
        inicioEm: "2026-12-20T03:01:00.000Z" }),
    { resultado: "falhou", tarefaId: "nova" });

  assert.deepEqual(
    decidirConclusao(
      anterior("imprimindo", { tarefaId: "t1", percentual: 99 }),
      { estado: "pronta", tarefaId: "t1", percentual: 100 }),
    { resultado: "concluida", tarefaId: "t1" });
});

test("HMS novo avisa; HMS já conhecido não repete na decisão", () => {
  const erro = { codigo: "HMS_0300_0200_0001_0007", descricao: "Sensor do bico." };
  const novo = decidirAvisosTelemetria(
    anterior("imprimindo", { tarefaId: "t1", percentual: 20, errosHms: [] }),
    { estado: "imprimindo", tarefaId: "t1", arquivo: "peca.gcode",
      percentual: 21, hmsConhecido: true, errosTraduzidos: [erro] },
    dispositivo);
  assert.equal(novo.length, 1);
  assert.equal(novo[0].urgencia, "high");

  const repetido = decidirAvisosTelemetria(
    anterior("imprimindo", { tarefaId: "t1", percentual: 20, errosHms: [erro.codigo] }),
    { estado: "imprimindo", tarefaId: "t1", arquivo: "peca.gcode",
      percentual: 21, hmsConhecido: true, errosTraduzidos: [erro] },
    dispositivo);
  assert.equal(repetido.length, 0);
});

test("pedido só muda com vínculo manual confirmado", () => {
  const novo = { estado: "imprimindo", tarefaId: "t9", arquivo: "arvore.gcode" };
  assert.equal(decidirAtualizacaoPedido(anterior("pronta", {}), novo), null);
  const comVinculo = { ...anterior("pronta", {}), pedido_id: "pedido-1" };
  assert.equal(decidirAtualizacaoPedido(comVinculo, novo).producaoStatus, "imprimindo");
  assert.equal(decidirAtualizacaoPedido(comVinculo,
    { estado: "pronta", tarefaId: "t9", percentual: 40 }), null);
});

test("conclusão manda pedido para pronto e falha volta para a fila", () => {
  const imprimindo = { ...anterior("imprimindo", { tarefaId: "t9", percentual: 99 }),
    pedido_id: "pedido-1" };
  const fim = decidirAtualizacaoPedido(imprimindo,
    { estado: "pronta", tarefaId: "t9", percentual: 100, arquivo: "arvore.gcode" });
  assert.equal(fim.producaoStatus, "pronto");
  assert.equal(fim.impressaoStatus, "concluida");
  const falha = decidirAtualizacaoPedido(imprimindo,
    { estado: "falhou", tarefaId: "t9", percentual: 30, arquivo: "arvore.gcode" });
  assert.equal(falha.producaoStatus, "na_fila");
  assert.equal(falha.impressaoStatus, "falhou");
});
