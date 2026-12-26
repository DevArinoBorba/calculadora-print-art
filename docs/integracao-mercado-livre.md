# Aplicação Mercado Livre Developers — Print Art

Preencher na conta da empresa (PRINTARTOFICIAL), em developers.mercadolivre.com.br:

- **Nome:** Print Art Integração
- **Descrição curta:** Aplicativo interno da Print Art (impressão 3D, Campo Grande/MS) para sincronizar pedidos, anúncios, estoque e mensagens da própria loja com o sistema interno de pedidos e caixa.
- **Logo:** logo oficial atualizada (cubo PA preto/vermelho, sem "&"), arquivo `logo-print-art-atualizada-sem-e-comercial.png`.
- **URL de redirect (OAuth):** https://printart-drab.vercel.app/api/integracoes/mercadolivre/callback
- **URL de notificações:** https://printart-drab.vercel.app/api/integracoes/mercadolivre/notificacoes
- **Tópicos de notificação:** pedidos (orders_v2), itens (items), perguntas (questions), mensagens (messages).
- **Permissões:** leitura e escrita de itens/pedidos da própria conta; sem acesso a dados de terceiros.

Depois da aprovação: guardar Client ID e Client Secret só nas variáveis de ambiente da Vercel (nunca no código nem no chat) e autorizar a conta pelo fluxo OAuth.
