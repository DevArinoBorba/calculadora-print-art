// Função serverless da Vercel: disparo das notificações push do aplicativo.
//
// Ações (POST, sempre com o JWT do Supabase do aplicativo):
// - { acao: "teste" }  -> notificação de teste para todos os aparelhos
// - { acao: "enviar", titulo, corpo, aba, tag, evento } -> aviso do app
//   (pedido novo, filamento acabando); "evento" evita notificar 2x.
//
// A impressão concluída/falhou dispara direto de api/bambu.js, no momento
// em que a transição é detectada e gravada no histórico.

import { verificarUsuario, enviarPush } from "./_push.js";

function json(res, status, dados) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(dados));
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { erro: "Método não permitido." });
  const sessao = await verificarUsuario(req).catch(() => null);
  if (!sessao) return json(res, 401, { erro: "Entre no aplicativo para usar as notificações." });

  let corpo = req.body;
  if (typeof corpo === "string") {
    try { corpo = JSON.parse(corpo); } catch { corpo = {}; }
  }
  corpo = corpo || {};

  try {
    if (corpo.acao === "teste") {
      const r = await enviarPush(sessao.jwt, {
        titulo: "Print Art",
        corpo: "Notificação de teste funcionando neste aparelho. 🎉",
        aba: "inicio",
        tag: "teste",
      });
      return json(res, 200, { ok: true, ...r });
    }
    if (corpo.acao === "enviar") {
      const r = await enviarPush(sessao.jwt, {
        titulo: corpo.titulo,
        corpo: corpo.corpo,
        aba: corpo.aba,
        tag: corpo.tag,
        evento: corpo.evento,
        urgencia: corpo.urgencia === "high" ? "high" : "normal",
      });
      return json(res, 200, { ok: true, ...r });
    }
    return json(res, 400, { erro: "Ação desconhecida." });
  } catch (e) {
    return json(res, 500, { erro: "Não consegui enviar a notificação agora." });
  }
}
