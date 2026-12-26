// Notificações (webhook) do Mercado Livre. Etapa 1: confirma recebimento
// rápido (200), como a plataforma exige. O processamento entra na etapa 2.
module.exports = (req, res) => {
  res.status(200).json({ ok: true });
};
