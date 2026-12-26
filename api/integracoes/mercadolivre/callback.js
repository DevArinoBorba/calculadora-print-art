// Retorno OAuth do Mercado Livre. Etapa 1: só recebe e orienta;
// a troca do código por token entra quando a aplicação for aprovada
// e as credenciais estiverem nas variáveis de ambiente da Vercel.
module.exports = (req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(200).send("<!doctype html><html lang='pt-BR'><meta charset='utf-8'><title>Print Art</title><body style='font-family:sans-serif;padding:24px'><h1>Print Art</h1><p>Autorização recebida. Volte ao aplicativo Print Art, aba Integrações.</p></body></html>");
};
