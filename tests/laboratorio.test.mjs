import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const migracao = readFileSync(
  new URL("../supabase/migrations/20261228_laboratorio_testes.sql", import.meta.url), "utf8");
const core = html.split("//LAB-CORE-BEGIN")[1].split("//LAB-CORE-END")[0];
const api = new Function(core +
  "; return {LAB_PRESETS, labCupDiameterAt, labBuildBandTriangles, labBuildReliefTriangles," +
  " labTrianglesVolume, labTrianglesToBinarySTL, labEstimateCost, labParse3mfMeasures, labTexturaAltura};")();

const faixaPadrao = { espessura: 2.4, folga: 0.5, relevo: 1.2, abertura: 60 };
const params = (chave) => ({ ...api.LAB_PRESETS[chave], ...faixaPadrao });

function caixaSTL(tris) {
  const buf = api.labTrianglesToBinarySTL(tris);
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  assert.equal(n, tris.length);
  assert.equal(buf.byteLength, 84 + n * 50);
  const min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
  for (let i = 0; i < n; i++) {
    let off = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) {
      const val = dv.getFloat32(off, true); off += 4;
      assert.ok(Number.isFinite(val), "coordenada NaN/infinita no STL");
      min[k] = Math.min(min[k], val); max[k] = Math.max(max[k], val);
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

test("aba Laboratório existe uma vez no painel e nos dois menus", () => {
  assert.equal(html.split('id="painel-laboratorio"').length - 1, 1);
  assert.equal(html.split('data-aba="laboratorio"').length - 1, 2); // sidebar + Mais
  assert.match(html, /laboratorio:"Laboratório"/);
  assert.match(html, /"integracoes", "laboratorio"\]/);
  // botão Integrações sem duplicar dentro do mesmo menu
  assert.equal(html.split('data-aba="integracoes"').length - 1, 2); // sidebar + Mais
});

test("padrões travados com as medidas reais do senhor", () => {
  const s550 = api.LAB_PRESETS.stanley550;
  assert.deepEqual([s550.boca, s550.base, s550.alturaCorpo, s550.baseMetalica],
    [90.6, 69.1, 148.1, 18.8]);
  assert.equal(s550.alturaCorpo + s550.baseMetalica, 166.9);
  const s450 = api.LAB_PRESETS.stanley450;
  assert.deepEqual([s450.boca, s450.dInter, s450.base], [80, 88, 63.4]);
  assert.match(s450.nota, /aproximada/); // altura pela fita rotulada
  assert.equal(api.LAB_PRESETS.porta500.boca, 99.4);
  assert.equal(api.LAB_PRESETS.porta500.alturaCorpo, 123.5);
  assert.equal(api.LAB_PRESETS.suporteStanley.boca, 110);
  assert.equal(api.LAB_PRESETS.suporteStanley.alturaCorpo, 134.8);
  assert.deepEqual([api.LAB_PRESETS.alu300.boca, api.LAB_PRESETS.alu300.base,
    api.LAB_PRESETS.alu300.alturaCorpo], [86, 60, 110]);
  assert.match(api.LAB_PRESETS.alu300.nota, /borda Ø 90/);
  assert.deepEqual([api.LAB_PRESETS.alu500.boca, api.LAB_PRESETS.alu500.alturaCorpo], [90, 120]);
  assert.match(api.LAB_PRESETS.alu500.nota, /base não é informada/);
  assert.ok(!/estimativa 300|estimativa 750/.test(html));
});

test("perfil cônico do 550 e bojudo do 450 ancorados nos três pontos", () => {
  const p550 = params("stanley550");
  assert.equal(api.labCupDiameterAt(0, p550), 69.1);
  assert.equal(api.labCupDiameterAt(p550.yInter, p550), 89);
  assert.equal(api.labCupDiameterAt(p550.alturaCorpo, p550), 90.6);
  const p450 = params("stanley450");
  assert.equal(api.labCupDiameterAt(0, p450), 63.4);
  assert.equal(api.labCupDiameterAt(p450.yInter, p450), 88);
  assert.equal(api.labCupDiameterAt(p450.alturaCorpo, p450), 80);
  // meio maior que boca e base: perfil gordinho de verdade
  assert.ok(api.labCupDiameterAt(59, p450) > api.labCupDiameterAt(118, p450));
  assert.ok(api.labCupDiameterAt(59, p450) > api.labCupDiameterAt(0, p450));
});

test("faixa de cada padrão gera STL válido e cabe na A1 mini (180 mm)", () => {
  for (const chave of Object.keys(api.LAB_PRESETS)) {
    const p = params(chave);
    const cells = [];
    for (let c = 0; c < 40; c++) for (let r = 0; r < 10; r++)
      if ((c + r) % 3 === 0) cells.push({ u: (c - 19.5) / 40, v: (r + 0.5) / 10, w: 1.6, h: 3 });
    const tris = [...api.labBuildBandTriangles(p),
      ...api.labBuildReliefTriangles(cells, p, { larguraMm: 70, alturaMm: 36, yBase: p.faixaY + 8 })];
    const [dx, dy, dz] = caixaSTL(tris);
    assert.ok(dx < 180 && dy < 180 && dz < 180, chave + " cabe na mesa");
    assert.ok(Math.abs(dz - p.faixaH) < 0.01, chave + " altura da faixa");
    const vol = api.labTrianglesVolume(tris);
    const est = api.labEstimateCost(vol);
    assert.ok(vol > 0 && est.gramas > 3 && est.preco > est.custo * 2, chave + " custo coerente");
  }
});

test("custo nos parâmetros do senhor e markup personalizado de 150%", () => {
  const est = api.labEstimateCost(39800); // ~amostra porta-lata 500 do protótipo
  assert.ok(Math.abs(est.gramas - 45.5) < 1);
  assert.ok(est.custo > 8 && est.custo < 11);
  assert.ok(Math.abs(est.preco - (Math.ceil(est.custo * 2.5) - 0.01)) < 1e-9);
});

test("salvar/reabrir/apagar teste e resultado físico na tela e no banco", () => {
  for (const trecho of [
    'sb.from("laboratorio_testes").insert({',
    "status_fisico: \"pendente\"",
    "function carregarTestesLab()",
    "function labAbrirTeste(id)",
    "function labApagarTeste(id)",
    "function labStatusTeste(id, status)",
    "data-lab-abrir", "data-lab-apagar", "data-lab-status",
    "Salvar teste no aplicativo",
    "Teste físico aprovado", "Teste físico reprovado",
  ]) assert.ok(html.includes(trecho), trecho);
  assert.match(migracao, /create table if not exists public\.laboratorio_testes/);
  assert.match(migracao, /parametros jsonb/);
  assert.match(migracao, /status_fisico text not null default 'pendente'/);
  assert.match(migracao, /enable row level security/);
  assert.match(migracao, /for all to authenticated/);
});

test("gerador 100% personalizado, sem chaveiro, com limitações na tela", () => {
  assert.match(html, /100% personalizado/);
  assert.match(html, /sem chaveiro/);
  assert.match(html, /pixelado de perto/);
  assert.match(html, /encaixe depende do teste físico/);
  assert.match(html, /Baixar STL — faixa \+ relevo juntos \(1 cor\)/);
  assert.match(html, /só o relevo \(cor da letra, para colar\)/);
  assert.match(html, /JUDITI \(A1 mini, sem AMS\)/);
});

test("importação de 3MF lê só a caixa de medidas", async () => {
  execSync(`python3 - <<'PY'
import zipfile
xml = '''<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices>
<vertex x="-45.3" y="-45.3" z="0"/><vertex x="45.3" y="45.3" z="166.9"/>
<vertex x="0" y="0" z="80"/></vertices><triangles/></mesh></object></resources></model>'''
with zipfile.ZipFile('/tmp/ref-teste-lab.3mf','w',zipfile.ZIP_DEFLATED) as z:
    z.writestr('3D/3dmodel.model', xml)
PY`);
  const raw = readFileSync("/tmp/ref-teste-lab.3mf");
  const m = await api.labParse3mfMeasures(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  assert.ok(Math.abs(m.larguraX - 90.6) < 0.01);
  assert.ok(Math.abs(m.alturaZ - 166.9) < 0.01);
});

test("prévia 3D girável com cotas grandes e botões de padrão", () => {
  for (const trecho of [
    'id="labPresetBotoes"', 'id="labCotas"', "Arraste para girar o copo",
    "function labDrawPreview(p)", "labView", "pointermove", "wheel",
    "Altura do copo", "Altura da faixa", "Parte gordinha",
    "labMontarBotoesPreset", "labLigarGiro3d",
  ]) assert.ok(html.includes(trecho), trecho);
  // prévia vem antes dos campos de personalização (topo da aba)
  assert.ok(html.indexOf('id="labPrevia"') < html.indexOf('id="labNome"'));
});

test("personalizar tudo: cores, fonte, tamanhos, posições e sliders", () => {
  for (const trecho of [
    'data-lab-paleta="labCorCopo"', 'data-lab-paleta="labCorBase"',
    'data-lab-paleta="labCorLetra"', 'id="labCorCopo"',
    'id="labNome2"', 'id="labFonte"', 'id="labCaixa"',
    'id="labTamLetra"', 'id="labPosNome"', 'id="labTamLogo"', 'id="labPosLogo"',
    'data-lab-acab="pontinhos"', 'data-lab-acab="linhas"',
    'type="range" id="labFaixaY"', 'type="range" id="labFaixaH"',
    'type="range" id="labEspessura"', 'type="range" id="labRelevo"',
    'type="range" id="labAbertura"', "LAB_CORES", "LAB_FONTES",
    "parametros.pers = labPers()", "par.pers",
  ]) assert.ok(html.includes(trecho), trecho);
  for (const cor of ["Preto", "Branco", "Vermelho", "Verde", "Pele", "Rosa",
    "Azul", "Lilás", "Roxo", "Dourado", "Prata", "Bege"])
    assert.ok(html.includes('"' + cor + '"'), cor);
});

test("acabamento pontinhos/linhas entra no STL e no custo", () => {
  const base = params("stanley550");
  const lisa = api.labBuildBandTriangles({ ...base, acabamento: "lisa" });
  for (const acab of ["pontinhos", "linhas"]) {
    const tris = api.labBuildBandTriangles({ ...base, acabamento: acab });
    assert.ok(tris.length > lisa.length, acab);
    const caixa = caixaSTL(tris);
    assert.ok(caixa[0] <= 180 && caixa[1] <= 180 && caixa[2] <= 180, acab);
    const vol = api.labTrianglesVolume(tris);
    assert.ok(Number.isFinite(vol) && vol > 0, acab);
  }
  assert.equal(api.labTexturaAltura("lisa", 1, 10), 0);
  assert.ok(api.labTexturaAltura("linhas", 0, 1.1) > 0);
});

test("catálogo de modelos prontos dos arquivos do senhor com prévia real", () => {
  assert.match(html, /Modelos prontos dos meus arquivos/);
  assert.match(html, /Gerador de faixa própria \(opção\)/);
  const m = html.match(/var LAB_MODELOS = (\[.*?\]);\n  var labModeloSel/s);
  assert.ok(m, "LAB_MODELOS presente");
  const modelos = JSON.parse(m[1]);
  assert.equal(modelos.length, 30);
  const nomes = modelos.map((x) => x.nome);
  for (const esperado of ["Corinthians", "Flamengo", "Palmeiras", "São Paulo", "Grêmio",
    "Seleção Brasileira", "Argentina", "França", "Monster", "Suporte Stanley Oakley",
    "Real Madrid (peças separadas)", "Porta-copo Corinthians Stanley 473 ml"])
    assert.ok(nomes.includes(esperado), esperado);
  assert.equal(modelos.filter((x) => x.grupo === "Times").length, 21);
  assert.equal(modelos.filter((x) => x.grupo === "Seleções").length, 5);
  assert.equal(modelos.filter((x) => x.grupo === "Extras").length, 4);
  for (const modelo of modelos) {
    assert.ok(modelo.img.startsWith("data:image/jpeg;base64,"), modelo.nome);
    assert.ok(modelo.arquivo.startsWith("STL/"), modelo.nome);
    assert.ok(modelo.medidas.length > 5, modelo.nome);
  }
  // personalização sobre o modelo e salvamento no teste
  assert.match(html, /labSelecionarModelo/);
  assert.match(html, /labModeloNome/);
  assert.match(html, /parametros\.modeloPronto/);
  assert.match(html, /Modelo pronto: /);
  // sem chaveiro no catálogo
  assert.ok(!modelos.some((x) => /chaveiro/i.test(x.nome + x.arquivo)));
});
