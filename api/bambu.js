// Função serverless da Vercel: integração SOMENTE LEITURA com a Bambu Cloud.
//
// O que faz: login na conta Bambu (email/senha + código por email, ou token
// colado), lista as impressoras da conta e lê a telemetria (estado, %,
// camada, tempo restante, temperaturas, ventoinhas, erros HMS) pelo MQTT
// da nuvem (us.mqtt.bambulab.com:8883, tópico device/<serial>/report) e
// importa o histórico de tarefas da nuvem (GET /v1/user-service/my/tasks,
// endpoint não oficial documentado pela comunidade/OpenBambuAPI).
// A leitura de estado por terceiros é permitida pela Bambu Lab; comandos de
// controle NÃO são enviados (o único publish é "pushall", o pedido de
// status completo, igual ao que o Home Assistant faz).
//
// Cuidados com os limites da Bambu:
// - User-Agent honesto (PrintArt-App), sem se passar por Bambu Studio.
// - Uma única conexão MQTT por conta, assinando todas as impressoras.
// - O estado fica em cache no Supabase (impressoras_estado) e uma nova
//   sessão MQTT só abre se o cache tiver mais de 3 minutos — abrir/fechar
//   conexão a cada minuto é o padrão que a Bambu pune com ban de 24h a 7d.
// - user/bind só no login, quando a lista está vazia ou a cada 24h.
// - Login no máximo 1 tentativa por minuto por instância; após bloqueio
//   Cloudflare (403/429), segura 5 minutos.
//
// Segurança: as chamadas do aplicativo exigem o JWT do Supabase (login da
// empresa). A leitura automática com o aplicativo fechado é disparada pelo
// Supabase Cron (pg_cron + pg_net) a cada 5 minutos e exige assinatura
// HMAC-SHA256 com timestamp; o segredo fica no Vault e na variável
// BAMBU_MONITOR_SECRET da Vercel, nunca no GitHub nem no front-end. Nesse
// caminho o servidor usa SUPABASE_SERVICE_ROLE_KEY (só na Vercel) para ler
// o estado e disparar o Web Push já existente. O token da Bambu fica na
// tabela bambu_conta e nunca vai para o GitHub. A senha da Bambu nunca é
// guardada: só passa por aqui no login.
//
// Sem dependências externas: fetch nativo + cliente MQTT mínimo sobre TLS.

import tls from "node:tls";
import crypto from "node:crypto";
import { inflateSync } from "node:zlib";
import { enviarPush } from "./_push.js";

const SUPABASE_URL = "https://dtbtsdssczowcofylfnf.supabase.co";
// Chave anon/publishable: pública por design, protegida por RLS.
const SUPABASE_ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR0YnRzZHNzY3pvd2NvZnlsZm5mIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2MDU3MjAsImV4cCI6MjExMzE4MTcyMH0.o4K3wdeFEt5G-ocTv1hXlokVHYksVDNyloIiAQoTenw";

const BAMBU_API = "https://api.bambulab.com";
const MQTT_HOST = "us.mqtt.bambulab.com";
const USER_AGENT = "PrintArt-App/1.0 (+telemetria somente leitura)";
const CACHE_SEGUNDOS = 180; // nova sessão MQTT no máximo a cada 3 min
const BIND_SEGUNDOS = 24 * 3600; // lista de impressoras no máximo 1x/dia
const HISTORICO_CACHE_SEGUNDOS = 6 * 3600; // histórico da nuvem: no máximo a cada 6h
const HISTORICO_INTERVALO_MIN_MS = 60000; // nem o botão manual fura 1 min entre sincronizações
const MONITOR_INTERVALO_SEGUNDOS = 300; // Supabase Cron: 1 leitura automática a cada 5 min
const MONITOR_ASSINATURA_TOLERANCIA_SEGUNDOS = 120;

// Ritmo de login por instância (proteção contra martelar a Bambu).
let ultimoLoginEm = 0;
let bloqueioAte = 0;

// ---------- utilidades ----------

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function lerCorpoBruto(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes).toString("utf8");
}

function analisarCorpo(texto) {
  if (!texto) return {};
  try { return JSON.parse(texto); } catch { return {}; }
}

async function lerCorpo(req) {
  return analisarCorpo(await lerCorpoBruto(req));
}

// Assinatura do Supabase Cron: HMAC-SHA256 de "<timestamp>.<corpo bruto>".
// O segredo nunca trafega; um pedido capturado só pode ser repetido dentro
// da tolerância curta e a leitura é idempotente/deduplicada no banco.
function verificarAssinaturaMonitor(req, corpoBruto, segredo, agoraSegundos = Math.floor(Date.now() / 1000)) {
  if (!segredo) return false;
  const timestamp = String(req.headers["x-printart-timestamp"] || "");
  const assinatura = String(req.headers["x-printart-signature"] || "").toLowerCase();
  if (!/^\d{10}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(assinatura)) return false;
  if (Math.abs(agoraSegundos - Number(timestamp)) > MONITOR_ASSINATURA_TOLERANCIA_SEGUNDOS) return false;
  const esperada = crypto.createHmac("sha256", segredo)
    .update(timestamp + "." + corpoBruto, "utf8").digest("hex");
  return crypto.timingSafeEqual(Buffer.from(assinatura, "hex"), Buffer.from(esperada, "hex"));
}

function decodificarJwt(token) {
  try {
    const parte = String(token).split(".")[1];
    if (!parte) return null;
    return JSON.parse(Buffer.from(parte.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch { return null; }
}

// ---------- Supabase (com o JWT do usuário do aplicativo) ----------

async function verificarUsuario(req) {
  const auth = req.headers.authorization || "";
  const jwt = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!jwt) return null;
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SUPABASE_ANON, Authorization: "Bearer " + jwt },
  });
  if (!r.ok) return null;
  const user = await r.json().catch(() => null);
  return user && user.id ? { jwt, user } : null;
}

async function sbRest(jwt, caminho, opcoes = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + caminho, {
    method: opcoes.method || "GET",
    headers: {
      apikey: SUPABASE_ANON,
      Authorization: "Bearer " + jwt,
      "Content-Type": "application/json",
      Prefer: opcoes.prefer || "return=representation",
    },
    body: opcoes.body ? JSON.stringify(opcoes.body) : undefined,
  });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  if (!r.ok) {
    const msg = (dados && (dados.message || dados.hint)) || ("Supabase HTTP " + r.status);
    throw new Error(msg);
  }
  return dados;
}

// ---------- Bambu Cloud (REST) ----------

async function bambuFetch(caminho, opcoes = {}) {
  const r = await fetch(BAMBU_API + caminho, {
    method: opcoes.method || "GET",
    headers: {
      "User-Agent": USER_AGENT,
      "Content-Type": "application/json",
      ...(opcoes.token ? { Authorization: "Bearer " + opcoes.token } : {}),
    },
    body: opcoes.body ? JSON.stringify(opcoes.body) : undefined,
  });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  return { status: r.status, dados, texto };
}

function erroCloudflare(status, texto) {
  return (status === 403 || status === 429) && /cloudflare|attention required|just a moment/i.test(texto || "");
}

async function uidDoToken(token) {
  const payload = decodificarJwt(token);
  if (payload && payload.username) return String(payload.username).replace(/^u_/, "");
  const r = await bambuFetch("/v1/design-user-service/my/preference", { token });
  if (r.dados && r.dados.uid) return String(r.dados.uid);
  return null;
}

function expiracaoDoToken(token) {
  const payload = decodificarJwt(token);
  if (payload && payload.exp) return new Date(payload.exp * 1000).toISOString();
  return new Date(Date.now() + 89 * 24 * 3600 * 1000).toISOString();
}

async function listarDispositivos(token) {
  const r = await bambuFetch("/v1/iot-service/api/user/bind", { token });
  if (r.status === 401) { const e = new Error("token_expirado"); e.codigo = "token_expirado"; throw e; }
  if (!r.dados || !Array.isArray(r.dados.devices)) {
    throw new Error("A Bambu não devolveu a lista de impressoras (HTTP " + r.status + ").");
  }
  return r.dados.devices.map((d) => ({
    serial: String(d.dev_id || ""),
    nome: d.name || d.dev_product_name || "Impressora",
    modelo: d.dev_product_name || d.dev_model_name || "",
    online: !!d.online,
    printStatus: d.print_status || "",
  })).filter((d) => d.serial);
}

// Login: devolve { etapa: "codigo" } ou { etapa: "ok", token, uid, expiraEm }
async function loginBambu(email, senha, codigo) {
  const agora = Date.now();
  if (agora < bloqueioAte) {
    throw new Error("A Bambu bloqueou temporariamente os logins deste servidor. Aguarde alguns minutos ou use a opção de colar o token.");
  }
  if (!codigo && agora - ultimoLoginEm < 60000) {
    throw new Error("Aguarde um minuto entre tentativas de login (limite da Bambu).");
  }
  if (!codigo) ultimoLoginEm = agora;

  const corpo = codigo
    ? { account: email, code: String(codigo).trim() }
    : { account: email, password: senha, apiError: "" };
  const r = await bambuFetch("/v1/user-service/user/login", { method: "POST", body: corpo });

  if (erroCloudflare(r.status, r.texto)) {
    bloqueioAte = Date.now() + 5 * 60000;
    throw new Error("A proteção da Bambu (Cloudflare) barrou o login vindo do servidor. Aguarde alguns minutos ou use a opção de colar o token.");
  }
  const d = r.dados || {};
  if (d.accessToken) {
    const uid = await uidDoToken(d.accessToken);
    return { etapa: "ok", token: d.accessToken, uid, expiraEm: expiracaoDoToken(d.accessToken) };
  }
  if (d.loginType === "verifyCode" || d.loginType === "tfa") {
    // Pede o código por email (caminho normal desde o fim de 2024).
    const envio = await bambuFetch("/v1/user-service/user/sendemail/code", {
      method: "POST",
      body: { email, type: "codeLogin" },
    });
    if (erroCloudflare(envio.status, envio.texto)) {
      bloqueioAte = Date.now() + 5 * 60000;
      throw new Error("A proteção da Bambu (Cloudflare) barrou o envio do código. Aguarde alguns minutos ou use a opção de colar o token.");
    }
    return { etapa: "codigo" };
  }
  if (codigo) throw new Error("Código inválido ou expirado. Confira o email e tente de novo.");
  throw new Error("Email ou senha da conta Bambu não conferem.");
}

// ---------- MQTT mínimo (somente leitura) ----------

function codificarComprimento(n) {
  const bytes = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  return Buffer.from(bytes);
}

function campoTexto(s) {
  const b = Buffer.from(String(s), "utf8");
  const cab = Buffer.alloc(2);
  cab.writeUInt16BE(b.length, 0);
  return Buffer.concat([cab, b]);
}

function pacote(tipo, corpo) {
  return Buffer.concat([Buffer.from([tipo]), codificarComprimento(corpo.length), corpo]);
}

// Abre UMA conexão, assina todas as impressoras, pede o status completo
// (pushall) e coleta os relatórios por até ~9s. Devolve { serial: print }.
function coletarTelemetria(uid, token, seriais) {
  return new Promise((resolve, reject) => {
    const relatorios = {};
    let buffer = Buffer.alloc(0);
    let encerrado = false;
    const socket = tls.connect(8883, MQTT_HOST, { servername: MQTT_HOST });
    const timer = setTimeout(() => finalizar(), 9000);

    function finalizar(erro) {
      if (encerrado) return;
      encerrado = true;
      clearTimeout(timer);
      try { socket.write(pacote(0xe0, Buffer.alloc(0))); } catch {}
      socket.destroy();
      if (erro && !Object.keys(relatorios).length) reject(erro);
      else resolve(relatorios);
    }

    socket.on("error", (e) => finalizar(new Error("Falha ao conectar no MQTT da Bambu: " + e.message)));
    socket.on("close", () => finalizar());
    socket.on("secureConnect", () => {
      const variavel = Buffer.concat([
        campoTexto("MQTT"),
        Buffer.from([4, 0xc2, 0x00, 0x3c]), // MQTT 3.1.1, usuário+senha, keepalive 60s
      ]);
      const carga = Buffer.concat([
        campoTexto("printart-" + uid),
        campoTexto("u_" + uid),
        campoTexto(token),
      ]);
      socket.write(pacote(0x10, Buffer.concat([variavel, carga])));
    });

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        // comprimento variável
        let mult = 1, len = 0, i = 1, b;
        do {
          if (i >= buffer.length) return;
          b = buffer[i++];
          len += (b & 0x7f) * mult;
          mult *= 128;
        } while (b & 0x80);
        if (buffer.length < i + len) return;
        const tipo = buffer[0] >> 4;
        const flags = buffer[0] & 0x0f;
        const corpo = buffer.subarray(i, i + len);
        buffer = buffer.subarray(i + len);

        if (tipo === 2) { // CONNACK
          const rc = corpo[1];
          if (rc !== 0) {
            const e = new Error(rc === 4 || rc === 5
              ? "token_expirado"
              : "A Bambu recusou a conexão de telemetria (código " + rc + "). Pode ser bloqueio temporário da conta.");
            if (rc === 4 || rc === 5) e.codigo = "token_expirado";
            finalizar(e);
            return;
          }
          // SUBSCRIBE em todas as impressoras de uma vez
          const topicos = [];
          for (const s of seriais) topicos.push(campoTexto("device/" + s + "/report"), Buffer.from([0]));
          const idPacote = Buffer.from([0x00, 0x01]);
          socket.write(pacote(0x82, Buffer.concat([idPacote, ...topicos])));
          // pushall: pede o status completo de cada impressora (leitura)
          for (const s of seriais) {
            const payload = Buffer.from(JSON.stringify({
              pushing: { sequence_id: "0", command: "pushall", version: 1, push_target: 1 },
            }), "utf8");
            socket.write(pacote(0x30, Buffer.concat([campoTexto("device/" + s + "/request"), payload])));
          }
        } else if (tipo === 3) { // PUBLISH
          const qos = (flags >> 1) & 0x03;
          const tamTopico = corpo.readUInt16BE(0);
          const topico = corpo.subarray(2, 2 + tamTopico).toString("utf8");
          let inicio = 2 + tamTopico + (qos > 0 ? 2 : 0);
          const payload = corpo.subarray(inicio).toString("utf8");
          const m = topico.match(/^device\/(.+)\/report$/);
          if (!m) continue;
          try {
            const msg = JSON.parse(payload);
            if (msg && msg.print) {
              // A1/P1 mandam só o que mudou: mescla com o já recebido.
              relatorios[m[1]] = { ...(relatorios[m[1]] || {}), ...msg.print };
            }
          } catch {}
          const completas = seriais.every((s) => relatorios[s] && relatorios[s].gcode_state);
          if (completas) {
            // pequena espera para pegar relatórios seguintes (temperaturas etc.)
            setTimeout(() => finalizar(), 1200);
          }
        }
      }
    });
  });
}

// ---------- normalização do estado ----------

const ESTADOS = {
  RUNNING: "imprimindo", PAUSE: "pausada", FINISH: "concluida",
  FAILED: "falhou", IDLE: "pronta", PREPARE: "preparando",
  SLICING: "preparando", INIT: "preparando",
};

function numero(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

function formatarHms(hms) {
  if (!Array.isArray(hms)) return [];
  return hms.map((h) => {
    const attr = Number(h.attr) >>> 0, code = Number(h.code) >>> 0;
    const hex = (n) => n.toString(16).toUpperCase().padStart(4, "0");
    return "HMS_" + hex(attr >> 16) + "_" + hex(attr & 0xffff) + "_" +
      hex(code >> 16) + "_" + hex(code & 0xffff);
  });
}


// Tradução dos códigos HMS mais comuns na A1/A1 mini (wiki oficial da Bambu).
// Código fora da lista cai numa descrição pela família + link para a wiki.
const HMS_TRADUCAO = {
  "0300_0100_0001_0003": "Temperatura da mesa anormal: aquecedor superaqueceu. Desligue, deixe esfriar e confira o cabo da mesa.",
  "0300_0100_0001_0006": "Temperatura da mesa anormal: sensor pode estar em curto. Confira o cabo e o conector da mesa.",
  "0300_0100_0001_0007": "Temperatura da mesa anormal: sensor pode estar desconectado. Confira o cabo da mesa.",
  "0300_0100_0001_0008": "Aquecimento da mesa anormal: módulo de aquecimento pode estar com defeito.",
  "0300_0100_0001_000A": "Controle de temperatura da mesa anormal.",
  "0300_0200_0001_0001": "Temperatura do bico anormal: aquecedor pode estar em curto. Desligue e confira o hotend.",
  "0300_0200_0001_0002": "Temperatura do bico anormal: aquecedor pode estar desconectado. Confira o conector do hotend.",
  "0300_0200_0001_0003": "Temperatura do bico anormal: superaqueceu. Desligue e deixe esfriar.",
  "0300_0200_0001_0006": "Temperatura do bico anormal: sensor pode estar em curto. Confira se o conector está bem encaixado.",
  "0300_0200_0001_0007": "Temperatura do bico anormal: sensor pode estar desconectado. Confira o conector do hotend.",
  "0300_0200_0001_0009": "Controle de temperatura do bico anormal: o hotend pode não estar instalado corretamente.",
  "0300_0300_0001_0001": "Ventoinha do hotend lenta ou parada: pode estar travada ou com conector solto.",
  "0300_0300_0002_0002": "Ventoinha do hotend girando devagar: pode estar obstruída. Limpe resíduos e fios.",
  "0300_0A00_0001_0005": "Sensor de força da mesa anormal durante o nivelamento.",
  "0300_0D00_0001_0003": "Placa de impressão mal posicionada. Ajuste a placa sobre a mesa.",
  "0300_0D00_0001_000C": "Dados de nivelamento da mesa anormais. Refaça o nivelamento automático.",
  "0500_0300_0001_0002": "Cabeçote de impressão com defeito.",
  "0500_0300_0001_0003": "Módulo AMS com defeito.",
  "0700_2000_0002_0004": "Filamento pode estar quebrado dentro do cabeçote/extrusora.",
  "0700_6000_0002_0001": "Motor do AMS sobrecarregado: confira filamento enrolado ou rolo travado.",
  "07FF_2000_0002_0001": "Filamento acabou. Carregue um novo filamento para continuar.",
};
const HMS_FAMILIAS = [
  [/^0300_0100_/, "Problema de temperatura/aquecimento da mesa."],
  [/^0300_0200_/, "Problema de temperatura/aquecimento do bico (hotend)."],
  [/^0300_0300_/, "Problema na ventoinha do hotend."],
  [/^0300_0[678]00_/, "Problema em motor da impressora (circuito/conexão)."],
  [/^0300_0A00_/, "Problema no sensor de força/nivelamento da mesa."],
  [/^0300_0D00_/, "Problema com a placa de impressão ou nivelamento."],
  [/^0500_/, "Problema de comunicação/módulo da impressora."],
  [/^07/, "Problema de filamento/AMS: confira rolo, caminho do filamento e extrusora."],
];
function traduzirHms(codigo) {
  const chave = String(codigo || "").replace(/^HMS_/, "").toUpperCase();
  if (HMS_TRADUCAO[chave]) return HMS_TRADUCAO[chave];
  for (const [re, texto] of HMS_FAMILIAS) if (re.test(chave)) return texto;
  return "A impressora avisou um problema. Confira o código na tela dela ou na wiki da Bambu.";
}
// Códigos curtos de pausa/erro de impressão (print_error), os mais comuns.
const ERRO_IMPRESSAO = {
  0x03008003: "Peça detectada como espaguete/solta pela câmera. Confira a impressão antes de retomar.",
  0x03004006: "Bico entupido detectado. Limpe o bico e retome ou cancele.",
  0x03008016: "Bico travado com filamento. Cancele e limpe, ou retome se a peça estiver boa.",
  0x03008008: "Impressão parada por problema de temperatura do bico.",
  0x03008009: "Problema de temperatura da mesa.",
  0x03008006: "A impressora não reconheceu a placa de impressão. Confira a posição da placa.",
  0x03008007: "Impressão inacabada encontrada após queda de energia.",
  0x03004002: "Nivelamento automático da mesa falhou. Limpe a placa e a ponta do bico e tente de novo.",
  0x03004005: "Velocidade da ventoinha do bico anormal. Confira sujeira/fios na ventoinha.",
};

const ETAPAS_IMPRESSAO = {
  0: "Parada", 1: "Nivelando a mesa", 2: "Pré-aquecendo a mesa",
  3: "Movendo os eixos", 4: "Trocando filamento", 5: "Pausa programada",
  6: "Pausada: filamento acabou", 7: "Aquecendo o bico",
  8: "Calibrando a extrusão", 9: "Escaneando a mesa",
  10: "Inspecionando a primeira camada", 11: "Identificando a placa",
  12: "Calibrando o sensor", 13: "Posicionando o cabeçote",
  14: "Limpando a ponta do bico", 15: "Conferindo a extrusora",
  16: "Pausada pelo usuário", 17: "Pausada: tampa frontal caiu",
  20: "Calibrando o fluxo", 21: "Conferindo a temperatura da mesa",
};

function normalizar(print, dispositivo) {
  const estadoBruto = String(print.gcode_state || "").toUpperCase();
  const restanteMin = numero(print.mc_remaining_time);
  const inicioSeg = numero(print.gcode_start_time);
  const filamentos = [];
  const amsLista = print.ams && Array.isArray(print.ams.ams) ? print.ams.ams : [];
  for (const ams of amsLista) {
    for (const tray of ams.tray || []) {
      if (tray.tray_type) {
        filamentos.push({
          origem: "AMS", tipo: tray.tray_type,
          cor: tray.tray_color ? "#" + String(tray.tray_color).slice(0, 6) : null,
          restantePct: numero(tray.remain),
          bicoMin: numero(tray.nozzle_temp_min),
          bicoMax: numero(tray.nozzle_temp_max),
          umidade: numero(ams.humidity_raw ?? ams.humidity),
          temperatura: numero(ams.temp),
        });
      }
    }
  }
  if (print.vt_tray && print.vt_tray.tray_type) {
    filamentos.push({
      origem: "externo", tipo: print.vt_tray.tray_type,
      cor: print.vt_tray.tray_color ? "#" + String(print.vt_tray.tray_color).slice(0, 6) : null,
      restantePct: numero(print.vt_tray.remain),
      bicoMin: numero(print.vt_tray.nozzle_temp_min),
      bicoMax: numero(print.vt_tray.nozzle_temp_max),
    });
  }
  const ventoinha = (v) => { const n = numero(v); return n === null ? null : Math.round(n / 15 * 100); };
  const atualizacao = print.upgrade_state && typeof print.upgrade_state === "object"
    ? print.upgrade_state : {};
  const versoes = Array.isArray(atualizacao.new_ver_list) ? atualizacao.new_ver_list : [];
  const ota = versoes.find((v) => v && v.name === "ota") || versoes[0] || {};
  const camera = print.ipcam && typeof print.ipcam === "object" ? print.ipcam : {};
  return {
    estado: dispositivo.online === false ? "offline" : (ESTADOS[estadoBruto] || (estadoBruto ? estadoBruto.toLowerCase() : "pronta")),
    estadoBruto,
    arquivo: print.subtask_name || print.gcode_file || "",
    tarefaId: print.task_id || print.subtask_id || "",
    percentual: numero(print.mc_percent),
    camadaAtual: numero(print.layer_num),
    camadaTotal: numero(print.total_layer_num),
    restanteMin,
    terminaEm: restanteMin ? new Date(Date.now() + restanteMin * 60000).toISOString() : null,
    inicioEm: inicioSeg && inicioSeg > 0 ? new Date(inicioSeg * 1000).toISOString() : null,
    bicoTemp: numero(print.nozzle_temper),
    bicoAlvo: numero(print.nozzle_target_temper),
    mesaTemp: numero(print.bed_temper),
    mesaAlvo: numero(print.bed_target_temper),
    camaraTemp: numero(print.chamber_temper),
    camaraAlvo: numero(print.chamber_target_temper),
    velocidadeNivel: numero(print.spd_lvl),
    velocidadePct: numero(print.spd_mag),
    ventoinhas: {
      peca: ventoinha(print.cooling_fan_speed),
      auxiliar: ventoinha(print.big_fan1_speed),
      camara: ventoinha(print.big_fan2_speed),
      dissipador: ventoinha(print.heatbreak_fan_speed),
    },
    wifi: print.wifi_signal || null,
    bicoDiametro: print.nozzle_diameter || null,
    bicoTipo: print.nozzle_type || null,
    tipoImpressao: print.print_type || null,
    etapaSub: numero(print.mc_print_sub_stage),
    firmwareAtual: ota.cur_ver || null,
    firmwareNovo: ota.new_ver && ota.new_ver !== ota.cur_ver ? ota.new_ver : null,
    atualizacaoStatus: atualizacao.status || null,
    camera: {
      gravacao: camera.ipcam_record || null,
      timelapse: camera.timelapse || null,
      resolucao: camera.resolution || null,
    },
    errosHms: formatarHms(print.hms),
    hmsConhecido: Array.isArray(print.hms),
    errosTraduzidos: formatarHms(print.hms).map((c) => ({
      codigo: c, descricao: traduzirHms(c),
    })),
    erroImpressao: numero(print.print_error) || 0,
    erroImpressaoTexto: ERRO_IMPRESSAO[numero(print.print_error) || 0] || null,
    etapa: numero(print.mc_print_stage),
    etapaTexto: ETAPAS_IMPRESSAO[numero(print.mc_print_stage)] || null,
    preparaPct: numero(print.gcode_file_prepare_percent),
    luzCamara: Array.isArray(print.lights_report)
      ? (print.lights_report.find((l) => l.node === "chamber_light") || {}).mode || null
      : null,
    filamentos,
    luzes: Array.isArray(print.lights_report) ? print.lights_report : [],
    sdcard: print.sdcard === true,
  };
}

// ---------- ações ----------

async function salvarConta(jwt, dados) {
  await sbRest(jwt, "bambu_conta", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=representation",
    body: { id: 1, atualizado_em: new Date().toISOString(), ...dados },
  });
}

async function acaoConectar(jwt, corpo) {
  let resultado;
  if (corpo.token) {
    const token = String(corpo.token).trim();
    const uid = await uidDoToken(token);
    if (!uid) throw new Error("Não consegui validar esse token na Bambu. Confira se copiou inteiro.");
    resultado = { etapa: "ok", token, uid, expiraEm: expiracaoDoToken(token) };
  } else {
    if (!corpo.email) throw new Error("Informe o email da conta Bambu.");
    resultado = await loginBambu(String(corpo.email).trim(), corpo.senha || "", corpo.codigo || "");
    if (resultado.etapa === "codigo") return { etapa: "codigo" };
  }
  const dispositivos = await listarDispositivos(resultado.token);
  await salvarConta(jwt, {
    email: corpo.email ? String(corpo.email).trim() : null,
    access_token: resultado.token,
    uid: resultado.uid,
    token_expira_em: resultado.expiraEm,
    bind_em: new Date().toISOString(),
  });
  for (const d of dispositivos) {
    await sbRest(jwt, "impressoras_estado", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: {
        serial: d.serial, nome: d.nome, modelo: d.modelo, online: d.online,
        estado: d.online ? "pronta" : "offline",
        atualizado_em: new Date(0).toISOString(), // força a 1ª leitura de telemetria
      },
    });
  }
  return { etapa: "ok", impressoras: dispositivos.length };
}

// Notificação de início: dispara quando a leitura vê a impressora sair de
// um estado parado (pronta/concluída/falhou/offline) para preparando,
// imprimindo ou já pausada (começou e pausou entre duas leituras). Uma vez
// por tarefa (push_eventos deduplica pelo evento); retomar de pausa não
// notifica, porque "pausada" já conta como impressão em andamento.
function decidirInicio(anterior, novo, dispositivo) {
  const emAndamento = ["imprimindo", "pausada", "preparando"];
  if (!anterior?.estado || emAndamento.includes(anterior.estado)) return null;
  if (!["preparando", "imprimindo", "pausada"].includes(novo.estado)) return null;
  const tarefaId = novo.tarefaId || "";
  const arquivo = novo.arquivo || "";
  return {
    titulo: "Impressão iniciada",
    corpo: (arquivo ? arquivo + " · " : "") + (dispositivo.nome || "Impressora"),
    aba: "impressoras",
    tag: "impressao-inicio-" + (tarefaId || dispositivo.serial),
    evento: "impressao-inicio:" + (tarefaId ||
      dispositivo.serial + ":" + (novo.inicioEm || arquivo || novo.estado)),
    urgencia: "normal",
  };
}

async function notificarInicio(jwt, anterior, novo, dispositivo) {
  const aviso = decidirInicio(anterior, novo, dispositivo);
  if (aviso) await enviarPush(jwt, aviso).catch(() => {});
}

// Etapa 2: só mexe no pedido quando já existe vínculo manual confirmado em
// impressoras_estado.pedido_id. Sem vínculo, a leitura não adivinha o pedido.
// Também é somente leitura da impressora: atualiza apenas o banco do app.
function decidirAtualizacaoPedido(anterior, novo) {
  if (!anterior?.pedido_id || !novo) return null;
  const conclusao = decidirConclusao(anterior, novo);
  if (conclusao) {
    return {
      producaoStatus: conclusao.resultado === "concluida" ? "pronto" : "na_fila",
      impressaoStatus: conclusao.resultado,
      tarefaId: conclusao.tarefaId || novo.tarefaId || "",
      arquivo: novo.arquivo || anterior.dados?.arquivo || "",
      fimEm: new Date().toISOString(),
    };
  }
  if (["preparando", "imprimindo", "pausada"].includes(novo.estado)) {
    return {
      producaoStatus: "imprimindo",
      impressaoStatus: novo.estado,
      tarefaId: novo.tarefaId || "",
      arquivo: novo.arquivo || "",
      inicioEm: novo.inicioEm || null,
    };
  }
  return null;
}

async function atualizarPedidoVinculado(jwt, anterior, novo, dispositivo) {
  const decisao = decidirAtualizacaoPedido(anterior, novo);
  if (!decisao) return;
  try {
    const linhas = await sbRest(jwt,
      "orcamentos?select=id,nome_produto,cliente_nome,status,producao_status,dados&id=eq." +
      encodeURIComponent(anterior.pedido_id) + "&limit=1");
    const pedido = linhas && linhas[0];
    if (!pedido || pedido.status !== "aprovado" ||
        !["na_fila", "imprimindo"].includes(pedido.producao_status || "na_fila")) return;
    const roadmapAtual = (pedido.dados || {}).roadmap || {};
    if (decisao.producaoStatus === pedido.producao_status &&
        decisao.impressaoStatus === roadmapAtual.impressaoStatus &&
        (decisao.tarefaId || "") === (roadmapAtual.impressaoTarefaId || "")) return;
    const dados = pedido.dados || {};
    const roadmap = { ...(dados.roadmap || {}),
      impressaoSerial: dispositivo.serial,
      impressaoTarefaId: decisao.tarefaId || (dados.roadmap || {}).impressaoTarefaId || "",
      impressaoArquivo: decisao.arquivo || (dados.roadmap || {}).impressaoArquivo || "",
      impressaoStatus: decisao.impressaoStatus,
      impressaoInicioEm: decisao.inicioEm || (dados.roadmap || {}).impressaoInicioEm || null,
      impressaoFimEm: decisao.fimEm || (dados.roadmap || {}).impressaoFimEm || null,
    };
    await sbRest(jwt, "orcamentos?id=eq." + encodeURIComponent(pedido.id), {
      method: "PATCH",
      prefer: "return=minimal",
      body: {
        producao_status: decisao.producaoStatus,
        dados: { ...dados, roadmap },
      },
    });
    // Colunas da migração das etapas 2-10, quando já aplicada. Antes dela,
    // esta segunda chamada falha em silêncio e dados.roadmap continua válido.
    await sbRest(jwt, "orcamentos?id=eq." + encodeURIComponent(pedido.id), {
      method: "PATCH",
      prefer: "return=minimal",
      body: {
        impressao_serial: dispositivo.serial,
        impressao_tarefa_id: roadmap.impressaoTarefaId || null,
        impressao_arquivo: roadmap.impressaoArquivo || null,
        impressao_status: roadmap.impressaoStatus,
        impressao_inicio_em: roadmap.impressaoInicioEm,
        impressao_fim_em: roadmap.impressaoFimEm,
      },
    }).catch(() => {});
    if (["concluida", "falhou"].includes(decisao.impressaoStatus)) {
      // Encerra o vínculo: a próxima impressão não pode mover este pedido.
      await sbRest(jwt, "impressoras_estado?serial=eq." +
        encodeURIComponent(dispositivo.serial), {
        method: "PATCH", prefer: "return=minimal", body: { pedido_id: null },
      }).catch(() => {});
    }
    if (decisao.impressaoStatus === "concluida" &&
        pedido.producao_status !== "pronto") {
      await enviarPush(jwt, {
        titulo: "Pedido pronto",
        corpo: pedido.nome_produto +
          (pedido.cliente_nome ? " · " + pedido.cliente_nome : ""),
        aba: "pedidos",
        tag: "pedido-pronto-" + pedido.id,
        evento: "pedido-pronto:" + pedido.id + ":" +
          (roadmap.impressaoTarefaId || roadmap.impressaoFimEm || ""),
        urgencia: "normal",
      }).catch(() => {});
    }
  } catch {
    // Vínculo é conveniência operacional; nunca pode quebrar a leitura Bambu.
  }
}


// Marcos úteis sem spam, inspirados nas notificações de progresso: só
// metade e reta final (90%), pausa nova e código HMS novo. A decisão é
// pura/testável; o envio continua deduplicado por evento no push_eventos.
// Não dispara na primeira leitura de uma tarefa já avançada, porque sem
// leitura anterior não há prova de que o marco acabou de ser cruzado.
function decidirAvisosTelemetria(anterior, novo, dispositivo) {
  const avisos = [];
  if (!anterior || !anterior.estado || !novo) return avisos;
  const tarefaAnterior = anterior.dados?.tarefaId || "";
  const tarefaNova = novo.tarefaId || "";
  const mesmaTarefa = !tarefaAnterior || !tarefaNova || tarefaAnterior === tarefaNova;
  const arquivo = novo.arquivo || anterior.dados?.arquivo || "";
  const baseEvento = tarefaNova || dispositivo.serial + ":" + (novo.inicioEm || arquivo);
  const corpoBase = (arquivo ? arquivo + " · " : "") + (dispositivo.nome || "Impressora");

  if (mesmaTarefa && ["imprimindo", "pausada"].includes(novo.estado)) {
    const pctAntes = numero(anterior.dados?.percentual);
    const pctAgora = numero(novo.percentual);
    if (pctAntes !== null && pctAgora !== null) {
      for (const marco of [50, 90]) {
        if (pctAntes < marco && pctAgora >= marco) {
          avisos.push({
            titulo: marco === 90 ? "Impressão na reta final" : "Impressão na metade",
            corpo: corpoBase + " · " + Math.round(pctAgora) + "%" +
              (novo.restanteMin != null ? " · faltam " + Math.round(novo.restanteMin) + " min" : ""),
            aba: "impressoras",
            tag: "impressao-progresso-" + (tarefaNova || dispositivo.serial),
            evento: "impressao-marco:" + baseEvento + ":" + marco,
            urgencia: "normal",
          });
        }
      }
    }
  }
  const comecouEPausouEntreLeituras =
    !["imprimindo", "pausada", "preparando"].includes(anterior.estado) &&
    novo.estado === "pausada" && tarefaNova && tarefaNova !== tarefaAnterior;
  if ((anterior.estado === "imprimindo" || comecouEPausouEntreLeituras) &&
      novo.estado === "pausada") {
    avisos.push({
      titulo: "Impressão pausada",
      corpo: corpoBase + (novo.etapaTexto ? " · " + novo.etapaTexto : ""),
      aba: "impressoras",
      tag: "impressao-pausa-" + (tarefaNova || dispositivo.serial),
      evento: "impressao-pausa:" + baseEvento + ":" + (novo.percentual ?? ""),
      urgencia: "high",
    });
  }
  if (novo.hmsConhecido && Array.isArray(anterior.dados?.errosHms)) {
    const antigos = new Set(anterior.dados.errosHms);
    for (const erro of novo.errosTraduzidos || []) {
      if (!antigos.has(erro.codigo)) {
        avisos.push({
          titulo: "A impressora avisou um problema",
          corpo: corpoBase + " · " + erro.descricao,
          aba: "impressoras",
          tag: "impressao-hms-" + (tarefaNova || dispositivo.serial),
          evento: "impressao-hms:" + baseEvento + ":" + erro.codigo,
          urgencia: "high",
        });
      }
    }
  }
  return avisos;
}
async function notificarTelemetria(jwt, anterior, novo, dispositivo) {
  for (const aviso of decidirAvisosTelemetria(anterior, novo, dispositivo)) {
    await enviarPush(jwt, aviso).catch(() => {});
  }
}


// Guarda o histórico de erros HMS: um registro por impressora+código, com
// contagem de ocorrências (sobe quando o erro volta depois de sumir) e
// marcação de ativo enquanto a impressora continua avisando. Só mexe quando
// o relatório MQTT trouxe o campo hms — relatório parcial sem o campo não
// pode marcar erro como resolvido.
async function registrarErros(jwt, novo, dispositivo) {
  if (!novo.hmsConhecido) return;
  const codigos = novo.errosHms || [];
  const existentes = await sbRest(jwt,
    "impressora_erros?select=*&serial=eq." + encodeURIComponent(dispositivo.serial));
  const porCodigo = new Map((existentes || []).map((e) => [e.codigo, e]));
  const agora = new Date().toISOString();
  for (const codigo of codigos) {
    const ex = porCodigo.get(codigo);
    await sbRest(jwt, "impressora_erros?on_conflict=serial,codigo", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: {
        serial: dispositivo.serial,
        impressora_nome: dispositivo.nome,
        codigo,
        descricao: traduzirHms(codigo),
        arquivo: novo.arquivo || null,
        tarefa_id: novo.tarefaId || null,
        ativo: true,
        ocorrencias: ex ? (ex.ativo ? ex.ocorrencias : ex.ocorrencias + 1) : 1,
        primeira_vez: ex ? ex.primeira_vez : agora,
        ultima_vez: agora,
        atualizado_em: agora,
      },
    });
  }
  for (const ex of existentes || []) {
    if (ex.ativo && !codigos.includes(ex.codigo)) {
      await sbRest(jwt, "impressora_erros?id=eq." + ex.id, {
        method: "PATCH",
        prefer: "return=minimal",
        body: { ativo: false, atualizado_em: agora },
      });
    }
  }
}

// Decide se uma leitura prova o fim de uma tarefa. Além da transição
// normal, cobre a peça curta que começou e terminou entre duas leituras
// automáticas: só aceita tarefa nova ou início posterior à leitura anterior,
// para não renotificar um FINISH/FAILED antigo que continua na telemetria.
function decidirConclusao(anterior, novo) {
  if (!anterior?.estado || !novo) return null;
  const estavaImprimindo = ["imprimindo", "pausada", "preparando"].includes(anterior.estado);
  const tarefaAnterior = anterior.dados?.tarefaId || "";
  const tarefaNova = novo.tarefaId || "";
  const inicioNovo = novo.inicioEm ? new Date(novo.inicioEm).getTime() : 0;
  const leituraAnterior = anterior.atualizado_em
    ? new Date(anterior.atualizado_em).getTime() : 0;
  const tarefaNovaEntreLeituras =
    (tarefaNova && tarefaNova !== tarefaAnterior) ||
    (inicioNovo && leituraAnterior && inicioNovo > leituraAnterior);

  if (["concluida", "falhou"].includes(novo.estado) &&
      (estavaImprimindo || tarefaNovaEntreLeituras)) {
    return { resultado: novo.estado === "falhou" ? "falhou" : "concluida",
      tarefaId: tarefaNova || tarefaAnterior };
  }
  if (estavaImprimindo && novo.estado === "pronta" &&
      (anterior.dados?.percentual ?? 0) >= 99) {
    return { resultado: "concluida", tarefaId: tarefaNova || tarefaAnterior };
  }
  return null;
}

async function registrarHistorico(jwt, anterior, novo, dispositivo) {
  const conclusao = decidirConclusao(anterior, novo);
  if (!conclusao) return;
  const tarefaId = conclusao.tarefaId || "";
  if (tarefaId) {
    const existentes = await sbRest(jwt,
      "impressoes_historico?select=id&tarefa_id=eq." + encodeURIComponent(tarefaId) + "&limit=1");
    if (existentes && existentes.length) return;
  }
  const inicio = novo.inicioEm || anterior.dados?.inicioEm || null;
  const fim = new Date();
  await sbRest(jwt, "impressoes_historico", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      serial: dispositivo.serial,
      impressora_nome: dispositivo.nome,
      arquivo: novo.arquivo || anterior.dados?.arquivo || "",
      tarefa_id: tarefaId || null,
      inicio,
      fim: fim.toISOString(),
      duracao_seg: inicio ? Math.max(0, Math.round((fim - new Date(inicio)) / 1000)) : null,
      resultado: conclusao.resultado,
      desconto_status: conclusao.resultado === "falhou" ? "historico" : "pendente",
      dados: novo,
    },
  });
  // Notificação push da conclusão/falha (uma vez por tarefa; se o push
  // falhar, a telemetria não pode quebrar por isso).
  const falhou = conclusao.resultado === "falhou";
  const arquivo = novo.arquivo || anterior.dados?.arquivo || "";
  await enviarPush(jwt, {
    titulo: falhou ? "Impressão falhou" : "Impressão concluída",
    corpo: (arquivo ? arquivo + " · " : "") + (dispositivo.nome || "Impressora"),
    aba: "impressoras",
    tag: "impressao-" + (tarefaId || dispositivo.serial),
    evento: "impressao:" + (tarefaId || dispositivo.serial + ":" + fim.toISOString()),
    urgencia: falhou ? "high" : "normal",
  }).catch(() => {});
}



// ---------- cor real da impressão (regra do senhor) ----------
// Sem AMS, o mapeamento da Bambu pode registrar branco mesmo quando a peça
// saiu vermelha/preta/verde. A regra definida pelo senhor é: a cor da
// referência/modelo é a cor impressa (branco no branco, vermelho no
// vermelho, preto no preto; verde depois que ele comprou o verde), mesmo
// se a Bambu registrou outra cor. No histórico importado ele só tinha
// branco, preto e vermelho, depois verde como quarta cor — não inferir
// pele/nude nesse histórico só porque há rolo Pele cadastrado depois.
// Exceções explícitas: adaptador/suporte HyperX QuadCast foi todo branco;
// o carretel reutilizável MaxPrandtl foi impresso em preto quando o
// vermelho chegou sem carretel. Datas de compra conhecidas abaixo; antes
// de uma cor estar disponível ela não é atribuída (no começo era branco).
const CORES_DISPONIVEIS_DESDE = {
  branco: "2026-11-26",
  preto: "2026-11-30",
  vermelho: "2026-12-04",
  verde: "2026-12-15",
};
const CORES_DO_HISTORICO = Object.keys(CORES_DISPONIVEIS_DESDE);

function normalizarHex(cor) {
  const m = String(cor || "").trim().replace(/^#/, "").match(/^[0-9a-f]{6}/i);
  return m ? "#" + m[0].toUpperCase() : null;
}
function rgbDoHex(hex) {
  const h = normalizarHex(hex);
  if (!h) return null;
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16)];
}
function categoriaRgb(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const v = max / 255, sat = max ? (max - min) / max : 0;
  if (sat < 0.16) return v > 0.72 ? "branco" : v < 0.32 ? "preto" : "cinza";
  let h;
  if (max === r) h = ((g - b) / (max - min)) % 6;
  else if (max === g) h = (b - r) / (max - min) + 2;
  else h = (r - g) / (max - min) + 4;
  h = (h * 60 + 360) % 360;
  if (h < 14 || h >= 345) return "vermelho";
  if (h < 45) return sat < 0.55 ? "pele/bege/marrom" : "laranja";
  if (h < 72) return "amarelo";
  if (h < 170) return "verde";
  if (h < 260) return "azul";
  return "rosa/roxo";
}
function nomeCorHexReferencia(hex) {
  const rgb = rgbDoHex(hex);
  return rgb ? categoriaRgb(rgb[0], rgb[1], rgb[2]) : null;
}
function corExplicitaNoNome(arquivo) {
  const nome = String(arquivo || "").toLowerCase();
  const padroes = [
    ["preto", /(^|[^a-z])(preto|black)(?![a-z])/],
    ["branco", /(^|[^a-z])(branco|white)(?![a-z])/],
    ["vermelho", /(^|[^a-z])(vermelho|red)(?![a-z])/],
    ["verde", /(^|[^a-z])(verde|green)(?![a-z])/],
  ];
  for (const [cor, re] of padroes) if (re.test(nome)) return cor;
  return null;
}
function dataLocalCampoGrande(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return new Date(d.getTime() - 4 * 3600 * 1000).toISOString().slice(0, 10);
}
function aplicarRegraCor({ arquivo, inicio, corReferencia, fonte, confianca, observacao, pct }) {
  const nome = String(arquivo || "").toLowerCase();
  let inferida = null;
  let fonteFinal = fonte || "referencia+regra-do-senhor";
  let confiancaFinal = confianca || "alta";
  let obs = observacao || "Cor da referência é a cor impressa, pela regra do senhor.";
  if (/adaptador_quadcast|hyperx/.test(nome)) {
    inferida = "branco";
    fonteFinal = "excecao-hyperx-quadcast";
    confiancaFinal = "alta";
    obs = "Exceção explícita do senhor: adaptador/suporte HyperX QuadCast foi todo branco.";
  } else if (/reusable_spool|carretel.*reutiliz/.test(nome)) {
    inferida = "preto";
    fonteFinal = "excecao-carretel-reutilizavel-preto";
    confiancaFinal = "alta";
    obs = "Exceção explícita do senhor: carretel reutilizável impresso em preto quando o vermelho chegou sem carretel.";
  } else {
    const explicita = corExplicitaNoNome(arquivo);
    if (explicita) {
      inferida = explicita;
      fonteFinal = "nome-explicito+regra-do-senhor";
      confiancaFinal = "alta";
      if (corReferencia && corReferencia !== explicita) {
        obs = "Nome explícito do arquivo indica " + explicita +
          " e prevalece sobre a referência da capa (" + corReferencia + ").";
      }
    } else if (CORES_DO_HISTORICO.includes(corReferencia)) {
      inferida = corReferencia;
    } else if (corReferencia) {
      fonteFinal = corReferencia === "cinza"
        ? "capa-cinza-ambigua" : "capa-cor-fora-das-quatro-cores";
      confiancaFinal = "ambigua";
      obs = "Referência " + corReferencia + " fora das quatro cores do histórico " +
        "(branco, preto, vermelho e depois verde); substituição não forçada.";
    } else {
      fonteFinal = "sem-referencia-de-cor";
      confiancaFinal = "ambigua";
      obs = "Sem cor de referência confiável; o registro da Bambu sozinho não decide a cor sem AMS.";
    }
  }
  const dia = dataLocalCampoGrande(inicio);
  if (inferida && dia && CORES_DISPONIVEIS_DESDE[inferida] &&
      dia < CORES_DISPONIVEIS_DESDE[inferida]) {
    obs = inferida + " ainda não estava disponível em " + dia +
      " (compra em " + CORES_DISPONIVEIS_DESDE[inferida] +
      "); no começo ele imprimia em branco.";
    inferida = "branco";
    fonteFinal += "+disponibilidade-por-data";
    confiancaFinal = "media";
  }
  return {
    cor_referencia: corReferencia || null,
    cor_inferida: inferida,
    cor_fonte: fonteFinal,
    cor_confianca: confiancaFinal,
    cor_referencia_pct: pct || null,
    cor_observacao: obs,
    cor_multicolorido: false,
  };
}
function corReferenciaDaCapa(pct) {
  if (!pct) return null;
  if ((pct.vermelho || 0) >= 50) return "vermelho";
  if ((pct.verde || 0) >= 50) return "verde";
  if ((pct.preto || 0) >= 50) return "preto";
  // Peça branca renderiza com muito sombreamento cinza; referência cinza
  // de verdade quase não tem pixel claro (no histórico, <= 6,2%).
  if ((pct.branco || 0) >= 20) return "branco";
  if ((pct.azul || 0) >= 50) return "azul";
  if ((pct["rosa/roxo"] || 0) >= 50) return "rosa/roxo";
  if ((pct.laranja || 0) >= 50) return "laranja";
  if ((pct.amarelo || 0) >= 50) return "amarelo";
  if ((pct["pele/bege/marrom"] || 0) >= 50) return "pele/bege/marrom";
  if ((pct["pele/bege/marrom"] || 0) + (pct.amarelo || 0) >= 70) return "pele/bege/marrom";
  if ((pct.cinza || 0) >= 85 && (pct.branco || 0) < 10) return "cinza";
  if ((pct.preto || 0) >= 35 && (pct.branco || 0) < 2) return "preto";
  const maior = Object.entries(pct).sort((a, b) => b[1] - a[1])[0];
  return maior ? maior[0] : null;
}
// Decodificador PNG mínimo (8 bits, sem entrelaçamento; tipos de cor
// 0/2/3/4/6), suficiente para a capa da placa que a Bambu devolve
// (512x512 RGBA). Sem dependências: zlib nativo + desfazer os filtros.
function decodificarPng(buffer) {
  if (!buffer || buffer.length < 8 ||
      buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  let pos = 8, largura = 0, altura = 0, profundidade = 0, tipoCor = -1;
  let entrelacado = 1;
  const idats = [];
  let paleta = null;
  while (pos + 8 <= buffer.length) {
    const tam = buffer.readUInt32BE(pos);
    const tipo = buffer.toString("ascii", pos + 4, pos + 8);
    const dados = buffer.subarray(pos + 8, pos + 8 + tam);
    if (tipo === "IHDR") {
      largura = dados.readUInt32BE(0);
      altura = dados.readUInt32BE(4);
      profundidade = dados[8];
      tipoCor = dados[9];
      entrelacado = dados[12];
    } else if (tipo === "PLTE") {
      paleta = dados;
    } else if (tipo === "IDAT") {
      idats.push(dados);
    } else if (tipo === "IEND") break;
    pos += 12 + tam;
  }
  const canais = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[tipoCor];
  if (!largura || !altura || profundidade !== 8 || !canais || entrelacado) return null;
  let bruto;
  try { bruto = inflateSync(Buffer.concat(idats)); } catch { return null; }
  const passo = largura * canais;
  if (bruto.length < altura * (passo + 1)) return null;
  const pixels = Buffer.alloc(altura * passo);
  for (let y = 0; y < altura; y++) {
    const filtro = bruto[y * (passo + 1)];
    const linha = bruto.subarray(y * (passo + 1) + 1, (y + 1) * (passo + 1));
    const saida = pixels.subarray(y * passo, (y + 1) * passo);
    const anterior = y ? pixels.subarray((y - 1) * passo, y * passo) : null;
    for (let x = 0; x < passo; x++) {
      const a = x >= canais ? saida[x - canais] : 0;
      const b = anterior ? anterior[x] : 0;
      const c = anterior && x >= canais ? anterior[x - canais] : 0;
      let valor = linha[x];
      if (filtro === 1) valor += a;
      else if (filtro === 2) valor += b;
      else if (filtro === 3) valor += Math.floor((a + b) / 2);
      else if (filtro === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        valor += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filtro !== 0) return null;
      saida[x] = valor & 0xff;
    }
  }
  return { largura, altura, canais, tipoCor, pixels, paleta };
}
function analisarPngCapa(buffer) {
  const img = decodificarPng(buffer);
  if (!img) return null;
  const contagem = {};
  let total = 0;
  const passoAmostra = Math.max(1, Math.floor(Math.max(img.largura, img.altura) / 256));
  for (let y = 0; y < img.altura; y += passoAmostra) {
    for (let x = 0; x < img.largura; x += passoAmostra) {
      const i = (y * img.largura + x) * img.canais;
      let r, g, b, a = 255;
      if (img.tipoCor === 6) { r = img.pixels[i]; g = img.pixels[i + 1]; b = img.pixels[i + 2]; a = img.pixels[i + 3]; }
      else if (img.tipoCor === 2) { r = img.pixels[i]; g = img.pixels[i + 1]; b = img.pixels[i + 2]; }
      else if (img.tipoCor === 4) { r = g = b = img.pixels[i]; a = img.pixels[i + 1]; }
      else if (img.tipoCor === 3) {
        const idx = img.pixels[i] * 3;
        if (!img.paleta || idx + 2 >= img.paleta.length) continue;
        r = img.paleta[idx]; g = img.paleta[idx + 1]; b = img.paleta[idx + 2];
      } else { r = g = b = img.pixels[i]; }
      if (a < 20) continue;
      const cat = categoriaRgb(r, g, b);
      contagem[cat] = (contagem[cat] || 0) + 1;
      total++;
    }
  }
  if (!total) return null;
  const pct = {};
  for (const [cat, n] of Object.entries(contagem)) {
    pct[cat] = Math.round(n / total * 1000) / 10;
  }
  return pct;
}
async function analisarCapaUrl(url) {
  if (!url || !/^https:\/\//.test(url)) return null;
  try {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), 8000);
    const r = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: controle.signal,
    }).finally(() => clearTimeout(timer));
    if (!r.ok) return null;
    const buffer = Buffer.from(await r.arrayBuffer());
    if (buffer.length > 8 * 1024 * 1024) return null;
    return analisarPngCapa(buffer);
  } catch { return null; }
}
function inferirCorDaTarefa({ arquivo, inicio, filamentos, pctCapa }) {
  const registradas = [...new Set((filamentos || [])
    .map((f) => normalizarHex(f.cor_destino || f.cor)).filter(Boolean))];
  const origens = (filamentos || [])
    .map((f) => ({ hex: normalizarHex(f.cor_origem), gramas: numero(f.gramas) || 0 }))
    .filter((f) => f.hex);
  const coresOrigem = [...new Set(origens.map((f) => nomeCorHexReferencia(f.hex)).filter(Boolean))];
  let resultado;
  if (pctCapa) {
    resultado = aplicarRegraCor({
      arquivo, inicio,
      corReferencia: corReferenciaDaCapa(pctCapa),
      fonte: "capa+regra-do-senhor",
      pct: pctCapa,
    });
  } else if (coresOrigem.length > 1) {
    resultado = {
      cor_referencia: "multicolorido",
      cor_inferida: null,
      cor_fonte: "sourceColor-multicolorido",
      cor_confianca: "ambigua",
      cor_referencia_pct: null,
      cor_observacao: "Mais de uma cor de referência no mapeamento; desconto em um rolo só não é forçado.",
      cor_multicolorido: true,
    };
  } else if (coresOrigem.length === 1) {
    resultado = aplicarRegraCor({
      arquivo, inicio,
      corReferencia: coresOrigem[0],
      fonte: "sourceColor+regra-do-senhor",
    });
  } else {
    resultado = aplicarRegraCor({ arquivo, inicio, corReferencia: null });
  }
  resultado.cor_registrada_bambu = registradas;
  resultado.cor_classificado_em = new Date().toISOString().slice(0, 10);
  return resultado;
}

// ---------- histórico de tarefas da nuvem (somente leitura) ----------
// GET /v1/user-service/my/tasks é o endereço que o próprio Bambu Studio usa
// para a tela de histórico; não é API pública oficial, então pode mudar sem
// aviso. A sincronização é espaçada (cache de 6h no banco, mínimo de 1 min
// entre tentativas mesmo forçando) porque consulta agressiva nesse endereço
// já fez a Bambu limitar contas de terceiros. Nada aqui comanda a impressora.
//
// Semântica observada pela comunidade (OpenBambuAPI):
// - status 2 = concluída; 3 = cancelada ou falhou (não distingue);
// - weight/costTime são estimativa do fatiador para a peça inteira;
// - duração real = endTime - startTime;
// - amsDetailMapping traz material/cor/gramas por filamento.
function normalizarTarefa(t) {
  if (!t || t.id === undefined || t.id === null) return null;
  const inicio = t.startTime ? new Date(t.startTime) : null;
  const fim = t.endTime ? new Date(t.endTime) : null;
  const inicioOk = inicio && !isNaN(inicio) ? inicio : null;
  const fimOk = fim && !isNaN(fim) ? fim : null;
  const status = numero(t.status);
  const resultado = status === 2 ? "concluida" : status === 3 ? "falhou" : "imprimindo";
  const duracao = inicioOk && fimOk && resultado !== "imprimindo"
    ? Math.max(0, Math.round((fimOk - inicioOk) / 1000)) : null;
  // Preserva origem (referência do modelo) e destino (o que a Bambu
  // registrou) separados: sem AMS eles divergem, e é a referência que
  // manda na cor real pela regra do senhor.
  const filamentos = (Array.isArray(t.amsDetailMapping) ? t.amsDetailMapping : []).map((f) => ({
    tipo: f.filamentType || f.targetFilamentType || f.sourceFilamentType || "",
    tipo_origem: f.sourceFilamentType || null,
    tipo_destino: f.targetFilamentType || f.filamentType || null,
    cor: normalizarHex(f.targetColor || f.sourceColor),
    cor_origem: normalizarHex(f.sourceColor),
    cor_destino: normalizarHex(f.targetColor),
    gramas: numero(f.weight),
  })).filter((f) => f.tipo || f.gramas);
  return {
    serial: t.deviceId ? String(t.deviceId) : null,
    impressora_nome: t.deviceName || null,
    arquivo: t.title || t.designTitle || "Impressão",
    tarefa_id: String(t.id),
    inicio: inicioOk ? inicioOk.toISOString() : null,
    fim: resultado === "imprimindo" ? null : (fimOk ? fimOk.toISOString() : null),
    duracao_seg: duracao,
    resultado,
    capa_url: typeof t.cover === "string" && /^https:\/\//.test(t.cover) ? t.cover : null,
    gramas: numero(t.weight),
    tempo_estimado_seg: numero(t.costTime) ? Math.round(numero(t.costTime)) : null,
    origem: "bambu-cloud",
    status_bambu: status === null ? null : Math.round(status),
    dados: {
      origem: "bambu-cloud",
      capa: typeof t.cover === "string" ? t.cover : null,
      gramas: numero(t.weight),
      comprimentoM: numero(t.length),
      tempoEstimadoSeg: numero(t.costTime),
      placa: numero(t.plateIndex),
      placaNome: t.plateName || null,
      modelo: t.deviceModel || null,
      modo: t.mode || null,
      filamentos,
      // Sem capa analisada ainda: nome explícito/exceção/sourceColor.
      // A sincronização refina com a capa e preserva classificação já
      // gravada no banco (ver acaoHistorico).
      ...inferirCorDaTarefa({
        arquivo: t.title || t.designTitle || "Impressão",
        inicio: inicioOk ? inicioOk.toISOString() : null,
        filamentos,
      }),
    },
  };
}

async function acaoHistorico(jwt, forcar) {
  const contas = await sbRest(jwt, "bambu_conta?select=access_token&id=eq.1");
  const conta = contas && contas[0];
  if (!conta || !conta.access_token) return { conectado: false };

  const registros = await sbRest(jwt,
    "configuracoes?select=valor&chave=eq.bambu_historico_sync");
  const anterior = registros && registros[0] && registros[0].valor
    ? registros[0].valor : null;
  const agora = Date.now();
  const ultimaEm = anterior && anterior.em ? new Date(anterior.em).getTime() : 0;
  if (ultimaEm && agora - ultimaEm < HISTORICO_INTERVALO_MIN_MS) {
    return { conectado: true, sincronizado: false, cache: true, ...anterior };
  }
  if (!forcar && ultimaEm && agora - ultimaEm < HISTORICO_CACHE_SEGUNDOS * 1000) {
    return { conectado: true, sincronizado: false, cache: true, ...anterior };
  }

  // Marca a tentativa antes de chamar a Bambu: dois aparelhos abertos ao
  // mesmo tempo não disparam duas sincronizações.
  const tentativa = { ...(anterior || {}), em: new Date().toISOString() };
  await sbRest(jwt, "configuracoes", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { chave: "bambu_historico_sync", valor: tentativa,
      atualizado_em: new Date().toISOString() },
  });

  // Paginado por offset, como o Bambu Studio: 50 por página, teto de 500
  // tarefas por sincronização (a nuvem guarda cerca de 90 dias).
  const tarefas = [];
  let total = null;
  for (let offset = 0; offset < 500; offset += 50) {
    const r = await bambuFetch(
      "/v1/user-service/my/tasks?limit=50&offset=" + offset,
      { token: conta.access_token });
    if (r.status === 401) { const e = new Error("token_expirado"); e.codigo = "token_expirado"; throw e; }
    if (erroCloudflare(r.status, r.texto)) {
      throw new Error("A proteção da Bambu barrou a leitura do histórico agora. Tente de novo mais tarde.");
    }
    if (!r.dados || !Array.isArray(r.dados.hits)) {
      throw new Error("A Bambu não devolveu o histórico de impressões (HTTP " + r.status + ").");
    }
    if (total === null) total = numero(r.dados.total);
    tarefas.push(...r.dados.hits);
    if (!r.dados.hits.length) break;
    if (total !== null && tarefas.length >= total) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const linhas = tarefas.map(normalizarTarefa).filter(Boolean);
  // Deduplica dentro da própria resposta antes do upsert.
  const porId = new Map();
  for (const l of linhas) porId.set(l.tarefa_id, l);
  const unicas = [...porId.values()];

  const existentes = await sbRest(jwt,
    "impressoes_historico?select=tarefa_id,desconto_status,desconto_filamento_id,desconto_gramas,desconto_em,dados&tarefa_id=not.is.null&limit=1000");
  const porTarefa = new Map((existentes || []).map((e) => [String(e.tarefa_id), e]));
  const novas = unicas.filter((l) => !porTarefa.has(l.tarefa_id)).length;
  // Sugestão de desconto só para impressão concluída recente (7 dias) e
  // ainda não tratada; histórico antigo importado não gera sugestão
  // retroativa, e resincronizar nunca desfaz desconto já confirmado/ignorado.
  const seteDias = Date.now() - 7 * 24 * 3600 * 1000;
  // Cor: classificação já gravada (ex.: análise das capas do histórico
  // importado) é preservada na resincronização; registro novo ou ainda
  // sem classificação ganha análise da capa da placa, quando houver.
  const camposCor = ["cor_referencia", "cor_inferida", "cor_fonte",
    "cor_confianca", "cor_referencia_pct", "cor_registrada_bambu",
    "cor_observacao", "cor_multicolorido", "cor_classificado_em"];
  const paraAnalisar = [];
  for (const l of unicas) {
    const ex = porTarefa.get(l.tarefa_id);
    const dadosEx = ex && ex.dados ? ex.dados : null;
    if (dadosEx && dadosEx.cor_classificado_em && dadosEx.cor_fonte) {
      for (const campo of camposCor) {
        if (dadosEx[campo] !== undefined) l.dados[campo] = dadosEx[campo];
      }
    } else if (l.capa_url) {
      paraAnalisar.push(l);
    }
  }
  for (let i = 0; i < paraAnalisar.length; i += 4) {
    await Promise.all(paraAnalisar.slice(i, i + 4).map(async (l) => {
      const pct = await analisarCapaUrl(l.capa_url);
      if (pct) {
        Object.assign(l.dados, inferirCorDaTarefa({
          arquivo: l.arquivo, inicio: l.inicio,
          filamentos: l.dados.filamentos, pctCapa: pct,
        }));
      }
    }));
  }
  for (const l of unicas) {
    const ex = porTarefa.get(l.tarefa_id);
    if (ex) {
      l.desconto_status = ex.desconto_status || "historico";
      l.desconto_filamento_id = ex.desconto_filamento_id || null;
      l.desconto_gramas = ex.desconto_gramas ?? null;
      l.desconto_em = ex.desconto_em || null;
    } else {
      l.desconto_status = l.resultado === "concluida" && l.gramas > 0 &&
        l.fim && new Date(l.fim).getTime() >= seteDias ? "pendente" : "historico";
    }
  }

  for (let i = 0; i < unicas.length; i += 50) {
    await sbRest(jwt, "impressoes_historico?on_conflict=tarefa_id", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: unicas.slice(i, i + 50),
    });
  }

  const resultado = {
    em: new Date().toISOString(),
    totalNuvem: total,
    importadas: unicas.length,
    novas,
  };
  await sbRest(jwt, "configuracoes", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { chave: "bambu_historico_sync", valor: resultado,
      atualizado_em: new Date().toISOString() },
  });
  return { conectado: true, sincronizado: true, cache: false, ...resultado };
}

// Trava atômica compartilhada entre aplicativo e monitor automático.
// A RPC bambu_leitura_claim (migração da Etapa 1) bloqueia a linha única
// de bambu_monitor e só concede uma leitura por vez, respeitando intervalo,
// lease e backoff. Antes da migração, o aplicativo mantém a trava antiga em
// configuracoes; o monitor, ao contrário, falha fechado sem a RPC.
async function tentarClaimLeitura(jwt, origem, intervaloSegundos, exigirAtomico) {
  try {
    const r = await sbRest(process.env.SUPABASE_SERVICE_ROLE_KEY || jwt, "rpc/bambu_leitura_claim", {
      method: "POST",
      body: { p_origem: origem, p_intervalo_segundos: intervaloSegundos },
    });
    if (r && typeof r === "object") return { atomico: true, ...r };
    throw new Error("claim_invalido");
  } catch (e) {
    if (exigirAtomico) {
      const erro = new Error("monitor_nao_configurado");
      erro.codigo = "monitor_nao_configurado";
      throw erro;
    }
    const agora = Date.now();
    const tentativas = await sbRest(jwt, "configuracoes?select=valor&chave=eq.bambu_ultima_consulta");
    const ultima = tentativas?.[0]?.valor?.em
      ? new Date(tentativas[0].valor.em).getTime() : 0;
    if (agora - ultima < intervaloSegundos * 1000) {
      return { atomico: false, claimed: false, motivo: "intervalo",
        proxima_em: new Date(ultima + intervaloSegundos * 1000).toISOString() };
    }
    await sbRest(jwt, "configuracoes", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: { chave: "bambu_ultima_consulta", valor: { em: new Date().toISOString(), origem },
        atualizado_em: new Date().toISOString() },
    });
    return { atomico: false, claimed: true, motivo: "ok" };
  }
}

async function finalizarClaimLeitura(jwt, claim, sucesso, erroCodigo) {
  if (!claim?.atomico || !claim.claimed) return null;
  return sbRest(process.env.SUPABASE_SERVICE_ROLE_KEY || jwt, "rpc/bambu_leitura_finish", {
    method: "POST",
    body: { p_sucesso: !!sucesso, p_erro_codigo: erroCodigo || null },
  }).catch(() => null);
}

function codigoErroLeitura(e) {
  if (e?.codigo) return String(e.codigo).slice(0, 80);
  const msg = String(e?.message || "");
  if (/cloudflare|bloqueou|bloqueio/i.test(msg)) return "bambu_bloqueio";
  if (/MQTT|telemetria/i.test(msg)) return "bambu_mqtt";
  if (/lista de impressoras|user\/bind/i.test(msg)) return "bambu_bind";
  return "leitura_falhou";
}

async function lerEstadoMonitor(jwt) {
  try {
    const linhas = await sbRest(process.env.SUPABASE_SERVICE_ROLE_KEY || jwt,
      "bambu_monitor?select=enabled,last_attempt_at,last_success_at,next_allowed_at,failures,last_error_code,last_origin&id=eq.1");
    const m = linhas?.[0];
    if (!m) return null;
    return {
      ativo: !!m.enabled,
      ultimaTentativaEm: m.last_attempt_at,
      ultimaLeituraEm: m.last_success_at,
      proximaLeituraEm: m.next_allowed_at,
      falhasSeguidas: m.failures || 0,
      ultimoErro: m.last_error_code || null,
      origem: m.last_origin || null,
    };
  } catch {
    return null; // migração ainda não aplicada: aplicativo continua como antes
  }
}

async function acaoEstado(jwt, forcar, opcoes = {}) {
  const origem = opcoes.origem === "monitor" ? "monitor" : "app";
  const intervaloSegundos = origem === "monitor" ? MONITOR_INTERVALO_SEGUNDOS : 60;
  const contas = await sbRest(jwt, "bambu_conta?select=*&id=eq.1");
  const conta = contas && contas[0];
  if (!conta || !conta.access_token) {
    return { conectado: false, impressoras: [], monitor: await lerEstadoMonitor(jwt),
      leitura: { origem, claimed: false, motivo: "sem_conta" } };
  }

  let linhas = await sbRest(jwt, "impressoras_estado?select=*&order=nome");
  const agora = Date.now();
  const maisRecente = linhas.reduce((m, l) => Math.max(m, new Date(l.atualizado_em).getTime() || 0), 0);
  const cacheFresco = linhas.length && agora - maisRecente < CACHE_SEGUNDOS * 1000;
  let leitura = { origem, claimed: false, motivo: cacheFresco && !forcar ? "cache" : "nao_tentou" };

  if (!cacheFresco || forcar) {
    const claim = await tentarClaimLeitura(
      jwt, origem, intervaloSegundos, origem === "monitor");
    leitura = { origem, claimed: !!claim.claimed, motivo: claim.motivo || null,
      proximaEm: claim.proxima_em || null };
    if (claim.claimed) {
      try {
        // Lista de impressoras: só relê na Bambu se vazia ou velha (>24h).
        const bindVelho = !conta.bind_em || agora - new Date(conta.bind_em).getTime() > BIND_SEGUNDOS * 1000;
        let dispositivos = linhas.map((l) => ({
          serial: l.serial, nome: l.nome, modelo: l.modelo, online: l.online,
        }));
        if (!linhas.length || bindVelho) {
          dispositivos = await listarDispositivos(conta.access_token);
          await salvarConta(jwt, { bind_em: new Date().toISOString() });
        }

        const relatorios = dispositivos.length
          ? await coletarTelemetria(conta.uid, conta.access_token,
              dispositivos.map((d) => d.serial))
          : {};
        let relatoriosRecebidos = 0;
        for (const d of dispositivos) {
          const print = relatorios[d.serial];
          if (print) relatoriosRecebidos++;
          const anterior = linhas.find((l) => l.serial === d.serial) || { estado: null, dados: {} };
          const dados = print ? normalizar(print, d) : (anterior.dados || {});
          const estado = print ? dados.estado : (d.online === false ? "offline" : anterior.estado || "pronta");
          if (print) {
            await notificarInicio(jwt, anterior, dados, d);
            await notificarTelemetria(jwt, anterior, dados, d);
            await registrarErros(jwt, dados, d).catch(() => {});
            await registrarHistorico(jwt, anterior, dados, d);
            await atualizarPedidoVinculado(jwt, anterior, dados, d);
          }
          await sbRest(jwt, "impressoras_estado", {
            method: "POST",
            prefer: "resolution=merge-duplicates,return=minimal",
            body: {
              serial: d.serial, nome: d.nome, modelo: d.modelo,
              online: print ? true : d.online,
              estado, dados,
              // Sem relatório não fingimos leitura nova da impressora: o
              // carimbo antigo preserva a prova temporal das transições.
              atualizado_em: print ? new Date().toISOString() : (anterior.atualizado_em || new Date(0).toISOString()),
            },
          });
        }
        linhas = await sbRest(jwt, "impressoras_estado?select=*&order=nome");
        leitura.relatoriosRecebidos = relatoriosRecebidos;
        await finalizarClaimLeitura(jwt, claim, true, null);
      } catch (e) {
        await finalizarClaimLeitura(jwt, claim, false, codigoErroLeitura(e));
        throw e;
      }
    }
  }

  return {
    conectado: true,
    email: conta.email,
    tokenExpiraEm: conta.token_expira_em,
    monitor: await lerEstadoMonitor(jwt),
    leitura,
    impressoras: linhas.map((l) => ({
      serial: l.serial, nome: l.nome, modelo: l.modelo, online: l.online,
      estado: l.estado, dados: l.dados || {}, pedidoId: l.pedido_id,
      atualizadoEm: l.atualizado_em,
    })),
  };
}

async function acaoMonitor(req, res, corpo) {
  const segredo = process.env.BAMBU_MONITOR_SECRET || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!segredo || !serviceKey) {
    return json(res, 503, { ok: false, codigo: "monitor_nao_configurado" });
  }
  // pg_net serializa jsonb com espaçamento próprio; por isso a assinatura
  // cobre a forma canônica fixa, e nenhum campo extra é aceito.
  if (!corpo || Object.keys(corpo).length !== 1 || corpo.acao !== "monitor") {
    return json(res, 400, { ok: false, codigo: "corpo_invalido" });
  }
  if (!verificarAssinaturaMonitor(req, '{"acao":"monitor"}', segredo)) {
    return json(res, 403, { ok: false, codigo: "assinatura_invalida" });
  }
  try {
    const r = await acaoEstado(serviceKey, false, { origem: "monitor" });
    return json(res, 200, {
      ok: true,
      conectado: !!r.conectado,
      leitura: r.leitura || null,
      monitor: r.monitor || null,
      impressoras: (r.impressoras || []).map((i) => ({
        nome: i.nome, estado: i.estado, atualizadoEm: i.atualizadoEm,
      })),
    });
  } catch (e) {
    const codigo = codigoErroLeitura(e);
    if (codigo === "token_expirado") {
      const dia = new Date().toISOString().slice(0, 10);
      await enviarPush(serviceKey, {
        titulo: "Reconecte a conta Bambu",
        corpo: "A conexão venceu e os avisos com o aplicativo fechado pausaram. Abra Impressoras para conectar de novo.",
        aba: "impressoras",
        tag: "bambu-token-expirado",
        evento: "bambu-token-expirado:" + dia,
        urgencia: "high",
      }).catch(() => {});
      return json(res, 200, { ok: false, conectado: true, codigo });
    }
    return json(res, codigo === "monitor_nao_configurado" ? 503 : 502,
      { ok: false, codigo });
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { erro: "Método não permitido." });
  try {
    const corpoBruto = await lerCorpoBruto(req);
    const corpo = analisarCorpo(corpoBruto);
    if (corpo.acao === "monitor") return await acaoMonitor(req, res, corpo);
    const sessao = await verificarUsuario(req);
    if (!sessao) return json(res, 401, { erro: "Entre no aplicativo para usar as impressoras." });
    if (corpo.acao === "conectar") return json(res, 200, await acaoConectar(sessao.jwt, corpo));
    if (corpo.acao === "estado") return json(res, 200, await acaoEstado(sessao.jwt, !!corpo.forcar));
    if (corpo.acao === "historico") return json(res, 200, await acaoHistorico(sessao.jwt, !!corpo.forcar));
    return json(res, 400, { erro: "Ação desconhecida." });
  } catch (e) {
    if (e && e.codigo === "token_expirado") {
      return json(res, 200, { conectado: true, tokenExpirado: true, impressoras: [] });
    }
    return json(res, 400, { erro: (e && e.message) || "Erro inesperado." });
  }
}

// Exportados só para teste local.
export { normalizar, formatarHms, coletarTelemetria, notificarInicio, decidirInicio, decidirAvisosTelemetria, decidirConclusao, decidirAtualizacaoPedido, verificarAssinaturaMonitor, normalizarTarefa, traduzirHms, aplicarRegraCor, corReferenciaDaCapa, analisarPngCapa, inferirCorDaTarefa };
