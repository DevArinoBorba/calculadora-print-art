// Função serverless da Vercel: integração SOMENTE LEITURA com a Bambu Cloud.
//
// O que faz: login na conta Bambu (email/senha + código por email, ou token
// colado), lista as impressoras da conta e lê a telemetria (estado, %,
// camada, tempo restante, temperaturas, ventoinhas, erros HMS) pelo MQTT
// da nuvem (us.mqtt.bambulab.com:8883, tópico device/<serial>/report).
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
// Segurança: toda chamada exige o JWT do Supabase do aplicativo (login da
// empresa). O token da Bambu fica na tabela bambu_conta (RLS só para
// usuário autenticado) e nunca vai para o GitHub. A senha da Bambu nunca
// é guardada: só passa por aqui no login.
//
// Sem dependências externas: fetch nativo + cliente MQTT mínimo sobre TLS.

import tls from "node:tls";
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

async function lerCorpo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  const texto = Buffer.concat(partes).toString("utf8");
  if (!texto) return {};
  try { return JSON.parse(texto); } catch { return {}; }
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
        });
      }
    }
  }
  if (print.vt_tray && print.vt_tray.tray_type) {
    filamentos.push({
      origem: "externo", tipo: print.vt_tray.tray_type,
      cor: print.vt_tray.tray_color ? "#" + String(print.vt_tray.tray_color).slice(0, 6) : null,
      restantePct: numero(print.vt_tray.remain),
    });
  }
  const ventoinha = (v) => { const n = numero(v); return n === null ? null : Math.round(n / 15 * 100); };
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
    errosHms: formatarHms(print.hms),
    erroImpressao: numero(print.print_error) || 0,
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
// um estado parado (pronta/concluída/falhou/offline) para preparando ou
// imprimindo. Uma vez por tarefa (push_eventos deduplica pelo evento);
// retomar de pausa não notifica, porque "pausada" já conta como impressão
// em andamento. Como toda leitura, só acontece quando o aplicativo aberto
// consulta o estado — com o aplicativo fechado em todos os aparelhos,
// nada é lido e o aviso sai na próxima abertura, se ainda estiver imprimindo.
async function notificarInicio(jwt, anterior, novo, dispositivo) {
  const emAndamento = ["imprimindo", "pausada", "preparando"];
  if (!anterior.estado || emAndamento.includes(anterior.estado)) return;
  if (!["preparando", "imprimindo"].includes(novo.estado)) return;
  const tarefaId = novo.tarefaId || "";
  const arquivo = novo.arquivo || "";
  await enviarPush(jwt, {
    titulo: "Impressão iniciada",
    corpo: (arquivo ? arquivo + " · " : "") + (dispositivo.nome || "Impressora"),
    aba: "impressoras",
    tag: "impressao-inicio-" + (tarefaId || dispositivo.serial),
    evento: "impressao-inicio:" + (tarefaId ||
      dispositivo.serial + ":" + (novo.inicioEm || arquivo || novo.estado)),
    urgencia: "normal",
  }).catch(() => {});
}

async function registrarHistorico(jwt, anterior, novo, dispositivo) {
  const estavaImprimindo = ["imprimindo", "pausada", "preparando"].includes(anterior.estado);
  const terminou = ["concluida", "falhou"].includes(novo.estado) ||
    (novo.estado === "pronta" && estavaImprimindo && (anterior.dados?.percentual ?? 0) >= 99);
  if (!estavaImprimindo || !terminou) return;
  const tarefaId = novo.tarefaId || anterior.dados?.tarefaId || "";
  if (tarefaId) {
    const existentes = await sbRest(jwt,
      "impressoes_historico?select=id&tarefa_id=eq." + encodeURIComponent(tarefaId) + "&limit=1");
    if (existentes && existentes.length) return;
  }
  const inicio = anterior.dados?.inicioEm || novo.inicioEm || null;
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
      resultado: novo.estado === "falhou" ? "falhou" : "concluida",
      dados: novo,
    },
  });
  // Notificação push da conclusão/falha (uma vez por tarefa; se o push
  // falhar, a telemetria não pode quebrar por isso).
  const falhou = novo.estado === "falhou";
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

async function acaoEstado(jwt, forcar) {
  const contas = await sbRest(jwt, "bambu_conta?select=*&id=eq.1");
  const conta = contas && contas[0];
  if (!conta || !conta.access_token) return { conectado: false, impressoras: [] };

  let linhas = await sbRest(jwt, "impressoras_estado?select=*&order=nome");
  const agora = Date.now();
  const maisRecente = linhas.reduce((m, l) => Math.max(m, new Date(l.atualizado_em).getTime() || 0), 0);
  const cacheFresco = linhas.length && agora - maisRecente < CACHE_SEGUNDOS * 1000;

  if (!cacheFresco || forcar) {
    // Trava anti-concorrência: marca a tentativa antes de abrir o MQTT,
    // para dois aparelhos não abrirem duas sessões ao mesmo tempo.
    const tentativas = await sbRest(jwt, "configuracoes?select=valor&chave=eq.bambu_ultima_consulta");
    const ultima = tentativas && tentativas[0] && tentativas[0].valor && tentativas[0].valor.em
      ? new Date(tentativas[0].valor.em).getTime() : 0;
    if (agora - ultima >= 60000) {
      await sbRest(jwt, "configuracoes", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: { chave: "bambu_ultima_consulta", valor: { em: new Date().toISOString() }, atualizado_em: new Date().toISOString() },
      });

      // Lista de impressoras: só relê na Bambu se vazia ou velha (>24h).
      const bindVelho = !conta.bind_em || agora - new Date(conta.bind_em).getTime() > BIND_SEGUNDOS * 1000;
      let dispositivos = linhas.map((l) => ({
        serial: l.serial, nome: l.nome, modelo: l.modelo, online: l.online,
      }));
      if (!linhas.length || bindVelho) {
        dispositivos = await listarDispositivos(conta.access_token);
        await salvarConta(jwt, { bind_em: new Date().toISOString() });
      }

      const relatorios = await coletarTelemetria(conta.uid, conta.access_token,
        dispositivos.map((d) => d.serial));
      for (const d of dispositivos) {
        const print = relatorios[d.serial];
        const anterior = linhas.find((l) => l.serial === d.serial) || { estado: null, dados: {} };
        const dados = print ? normalizar(print, d) : (anterior.dados || {});
        const estado = print ? dados.estado : (d.online === false ? "offline" : anterior.estado || "pronta");
        if (print) {
          await notificarInicio(jwt, anterior, dados, d);
          await registrarHistorico(jwt, anterior, dados, d);
        }
        await sbRest(jwt, "impressoras_estado", {
          method: "POST",
          prefer: "resolution=merge-duplicates,return=minimal",
          body: {
            serial: d.serial, nome: d.nome, modelo: d.modelo,
            online: print ? true : d.online,
            estado, dados,
            atualizado_em: new Date().toISOString(),
          },
        });
      }
      linhas = await sbRest(jwt, "impressoras_estado?select=*&order=nome");
    }
  }

  return {
    conectado: true,
    email: conta.email,
    tokenExpiraEm: conta.token_expira_em,
    impressoras: linhas.map((l) => ({
      serial: l.serial, nome: l.nome, modelo: l.modelo, online: l.online,
      estado: l.estado, dados: l.dados || {}, pedidoId: l.pedido_id,
      atualizadoEm: l.atualizado_em,
    })),
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { erro: "Método não permitido." });
  try {
    const sessao = await verificarUsuario(req);
    if (!sessao) return json(res, 401, { erro: "Entre no aplicativo para usar as impressoras." });
    const corpo = await lerCorpo(req);
    if (corpo.acao === "conectar") return json(res, 200, await acaoConectar(sessao.jwt, corpo));
    if (corpo.acao === "estado") return json(res, 200, await acaoEstado(sessao.jwt, !!corpo.forcar));
    return json(res, 400, { erro: "Ação desconhecida." });
  } catch (e) {
    if (e && e.codigo === "token_expirado") {
      return json(res, 200, { conectado: true, tokenExpirado: true, impressoras: [] });
    }
    return json(res, 400, { erro: (e && e.message) || "Erro inesperado." });
  }
}

// Exportados só para teste local.
export { normalizar, formatarHms, coletarTelemetria, notificarInicio };
