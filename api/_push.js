// Núcleo de notificações push (Web Push padrão, RFC 8291/8292) sem
// dependências: só o crypto nativo do Node. Usado por api/push.js e pelo
// gatilho de impressão concluída em api/bambu.js.
//
// Segurança: a chave privada VAPID fica na tabela push_config do Supabase
// (RLS sem nenhuma policy de leitura direta) e só é lida aqui, no servidor,
// pela RPC push_config_interna com o JWT do usuário logado no aplicativo.
// Ela nunca vai para o front-end nem para o GitHub.

import crypto from "node:crypto";

const SUPABASE_URL = "https://dtbtsdssczowcofylfnf.supabase.co";
// Chave anon/publishable: pública por design, protegida por RLS.
const SUPABASE_ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR0YnRzZHNzY3pvd2NvZnlsZm5mIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2MDU3MjAsImV4cCI6MjExMzE4MTcyMH0.o4K3wdeFEt5G-ocTv1hXlokVHYksVDNyloIiAQoTenw";

export async function verificarUsuario(req) {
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

export async function sbRest(jwt, caminho, opcoes = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + caminho, {
    method: opcoes.method || "GET",
    headers: {
      apikey: SUPABASE_ANON,
      Authorization: "Bearer " + jwt,
      "Content-Type": "application/json",
      Prefer: opcoes.prefer || "return=representation",
    },
    body: opcoes.body !== undefined ? JSON.stringify(opcoes.body) : undefined,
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

// ---------- Web Push (criptografia aes128gcm + VAPID ES256) ----------

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const deB64url = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const hmac = (chave, dados) => crypto.createHmac("sha256", chave).update(dados).digest();

// Chave pública VAPID guardada é o ponto EC cru (65 bytes, 0x04||x||y) em
// base64url; a privada é o escalar d (32 bytes) em base64url.
function jwkDeChaves(vapidPublic, vapidPrivate) {
  const cru = deB64url(vapidPublic);
  if (cru.length !== 65 || cru[0] !== 4) throw new Error("chave VAPID pública inválida");
  return {
    kty: "EC", crv: "P-256",
    x: b64url(cru.subarray(1, 33)),
    y: b64url(cru.subarray(33, 65)),
    d: vapidPrivate,
  };
}

function jwtVapid(endpoint, config) {
  const aud = new URL(endpoint).origin;
  const cabecalho = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const corpo = b64url(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: config.subject,
  }));
  const chave = crypto.createPrivateKey({
    key: jwkDeChaves(config.public, config.private), format: "jwk",
  });
  const assinatura = crypto.sign("sha256", Buffer.from(cabecalho + "." + corpo), {
    key: chave, dsaEncoding: "ieee-p1363",
  });
  return cabecalho + "." + corpo + "." + b64url(assinatura);
}

// Criptografa o payload para uma subscription (RFC 8291, aes128gcm).
export function criptografarPayload(subscription, texto) {
  const uaPublic = deB64url(subscription.p256dh);
  const authSecret = deB64url(subscription.auth);
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // 65 bytes, ponto cru
  const segredo = ecdh.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, segredo);
  const info = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic,
  ]);
  const ikm = hmac(prkKey, Buffer.concat([info, Buffer.from([1])]));

  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([
    Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), Buffer.from([1]),
  ])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([
    Buffer.from("Content-Encoding: nonce\0", "utf8"), Buffer.from([1]),
  ])).subarray(0, 12);

  // Registro único: texto + delimitador 0x02 (sem padding extra).
  const claro = Buffer.concat([Buffer.from(texto, "utf8"), Buffer.from([2])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const cifrado = Buffer.concat([cipher.update(claro), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, cifrado]);
}

async function enviarParaSubscription(subscription, config, payloadTexto, urgencia) {
  const corpo = criptografarPayload(subscription, payloadTexto);
  const r = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: String(24 * 3600),
      Urgency: urgencia || "normal",
      Authorization: "vapid t=" + jwtVapid(subscription.endpoint, config) +
        ", k=" + config.public,
    },
    body: corpo,
  });
  return r.status;
}

// Dispara para todas as subscriptions cadastradas (todos os aparelhos da
// conta). Se "evento" vier, o mesmo evento nunca notifica duas vezes
// (registro em push_eventos). Subscriptions mortas (404/410) são apagadas.
export async function enviarPush(jwt, aviso) {
  const titulo = String(aviso.titulo || "Print Art").slice(0, 120);
  const corpo = String(aviso.corpo || "").slice(0, 300);
  const aba = String(aviso.aba || "inicio");
  const tag = String(aviso.tag || "print-art").slice(0, 80);

  if (aviso.evento) {
    const novo = await sbRest(jwt, "rpc/push_registrar_evento", {
      method: "POST", body: { p_chave: String(aviso.evento).slice(0, 200) },
    });
    if (novo !== true) return { duplicado: true, enviadas: 0, removidas: 0, falhas: 0 };
  }

  const config = await sbRest(jwt, "rpc/push_config_interna", {
    method: "POST", body: {},
  });
  if (!config || !config.public || !config.private) {
    throw new Error("push não configurado no banco");
  }
  const subs = await sbRest(jwt,
    "push_subscriptions?select=id,endpoint,p256dh,auth") || [];
  const payload = JSON.stringify({ titulo, corpo, aba, tag });

  let enviadas = 0, removidas = 0, falhas = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      const status = await enviarParaSubscription(sub, config, payload, aviso.urgencia);
      if (status >= 200 && status < 300) { enviadas++; return; }
      if (status === 404 || status === 410) {
        removidas++;
        await sbRest(jwt, "push_subscriptions?id=eq." + encodeURIComponent(sub.id), {
          method: "DELETE", prefer: "return=minimal",
        }).catch(() => {});
        return;
      }
      falhas++;
    } catch {
      falhas++;
    }
  }));
  return { duplicado: false, aparelhos: subs.length, enviadas, removidas, falhas };
}
