# Calculadora Print Art

Calculadora de custo e preço de impressão 3D da Print Art, com busca automática
de tempo e gramas a partir do link do MakerWorld.

## Como publicar na Vercel

Não precisa instalar nada nem rodar comandos. O projeto é só uma página
(`index.html`) e uma função (`api/makerworld.js`), sem etapa de build.

**Opção 1 — arrastar a pasta (mais fácil):**

1. Entre em [vercel.com](https://vercel.com) e faça login.
2. Clique em **Add New… → Project**.
3. Arraste a pasta `calculadora-vercel` para a área de upload
   (ou clique para selecionar a pasta no computador).
4. Clique em **Deploy** e aguarde alguns segundos.
5. A Vercel mostra o link público (algo como
   `calculadora-print-art.vercel.app`). É esse link que você usa e manda
   para quem for usar a calculadora.

**Opção 2 — importar de um repositório:**

1. Suba esta pasta para um repositório no GitHub.
2. Na Vercel, **Add New… → Project → Import** e escolha o repositório.
3. Não mude nenhuma configuração (framework: *Other*, sem comando de build)
   e clique em **Deploy**.

> Atenção: a busca do MakerWorld só funciona com a calculadora publicada
> (na Vercel), porque ela usa a função `api/makerworld.js`. Se abrir o
> `index.html` direto no computador, a calculadora funciona normalmente,
> mas o botão "Buscar dados" não — nesse caso, preencha tempo e gramas
> manualmente.

## Como usar

1. Cole o link do modelo do MakerWorld e clique em **Buscar dados**.
   A calculadora puxa o nome, a foto, o tempo de impressão e as gramas,
   priorizando o perfil da **Bambu Lab A1 mini** (se o modelo não tiver,
   usa o da A1). Se o link tiver um perfil específico
   (`#profileId-...`), ela usa aquele perfil.
2. Confira o tempo e as gramas — dá para editar os campos se quiser.
3. Veja o custo detalhado e os dois preços de referência:
   - **Padrão** — markup de 100% (custo × 2)
   - **Personalizado** — markup de 150% (custo × 2,5)

   Os preços já vêm arredondados terminando em **,99**.
4. Escolha a **margem de lucro** do preço de venda: **100%**, **150%**,
   **200%** ou uma margem personalizada. É esse preço que vale para o kit,
   os canais, o histórico e o orçamento.
5. Use **Gerar orçamento** para guardar o produto (com foto, preço e data)
   no aparelho. No card **Histórico**, tocar num item recarrega os valores
   na calculadora; o **×** exclui um item e **Limpar tudo** apaga todos.

## Quantidade, kit e canais

No card **Quantidade, kit e canais**:

- **Quantidade de peças** com desconto progressivo editável
  (padrão: 5% a partir de 5 peças, 10% a partir de 10). A embalagem
  continua sendo cobrada por peça. A calculadora mostra o total do kit
  e o preço por peça.
- **À vista** — o total do kit no Pix ou dinheiro.
- **No cartão** — com a taxa da maquininha (editável, padrão 5%) já
  incluída no preço, para não perder margem: preço ÷ (1 − taxa).
- **Com entrega** — à vista mais o valor da entrega que você informar
  (padrão R$ 0).
- **Enviar no WhatsApp** abre o WhatsApp com a mensagem pronta
  (produto, quantidade, preços à vista e no cartão, entrega e prazo
  estimado de produção pelo tempo de impressão × quantidade).

Os parâmetros de custo (preço do rolo, energia, potência, valor e vida útil
da impressora, taxa de falha e embalagem) ficam em **Parâmetros de custo**
e podem ser ajustados a qualquer momento; o botão **Restaurar padrões**
volta aos valores da Print Art.

Parâmetros, margem escolhida, taxa do cartão, entrega, descontos e o
histórico ficam salvos no navegador do aparelho (localStorage), então não
precisa redigitar a cada uso. Cada aparelho tem o seu próprio histórico.

## Estrutura

```
calculadora-vercel/
├── index.html          ← a calculadora (página única, sem dependências)
├── api/
│   └── makerworld.js   ← função que busca tempo/gramas no MakerWorld
└── README.md
```

## Banco de dados (Supabase)

O histórico é salvo no Supabase (projeto `calculadoraprintart`), compartilhado
entre os aparelhos com o mesmo login único da empresa. Sem login, a calculadora
funciona com o histórico local do aparelho (localStorage) como reserva.

Tabelas: `orcamentos` (histórico), `lancamentos_caixa` (entradas/saídas, para o
futuro controle de caixa), `configuracoes` e `profiles`. Todas com RLS: só
usuário autenticado lê e escreve; acesso anônimo é negado.

## Estoque de filamentos

- Cadastre cada filamento comprado em **Estoque de filamentos** (material, cor,
  marca, peso do rolo e preço pago). O preço pago é só registro: o custo da
  calculadora continua fixo em R$ 100 por rolo — comprou em oferta, o lucro é seu.
- Ao calcular, escolha o filamento no campo **Filamento do estoque** e salve
  no histórico.
- No histórico, toque em **Orçamento aprovado** para descontar os gramas
  (gramas × quantidade) do filamento. Se aprovar por engano, **Estornar
  aprovação** devolve os gramas.
- Modelo com várias cores no MakerWorld: a busca traz os gramas de cada cor
  e a Calculadora mostra um seletor de rolo por cor. Como o material padrão
  da Print Art é **PETG** (o PLA do MakerWorld é só referência de cor), a
  pré-seleção prioriza a mesma cor em PETG — a tela mostra a transição, ex.:
  "MakerWorld: PLA vermelho → seu estoque: PETG vermelho". Ao aprovar,
  desconta de cada rolo (gramas da cor × quantidade); estornar devolve tudo.
- Quando um filamento chega a 200 g ou menos, aparece um aviso no topo da
  página para repor (destaque maior abaixo de 150 g).
- **Ajustar peso** serve para corrigir o restante depois de pesar o rolo.

## Abas: Início, Calculadora, Orçamentos, Pedidos, Estoque e Caixa

O aplicativo é organizado em 6 abas (barra embaixo no celular, menu lateral no
computador): **Início** (painel com alerta de filamento acabando, resumo do mês,
pedidos na fila, valores a receber e orçamentos pendentes), **Calculadora**
(a calculadora completa, com nome e WhatsApp do cliente opcionais — o botão
Enviar no WhatsApp abre direto na conversa do cliente quando o número está
preenchido), **Orçamentos** (pendentes/aprovados, aprovar desconta do estoque),
**Pedidos** (fila de produção), **Estoque** (filamentos com barra de nível;
preço pago é só registro, custo fixo de R$ 100/rolo) e **Caixa** (lançamentos
do mês, saldo, entrada/saída manual).

## Pedidos, sinal e pagamentos

Ao aprovar um orçamento, ele vira **pedido** na aba Pedidos, com status
**na fila → imprimindo → pronto → entregue**, prazo de entrega editável
(ordenado por prazo, com aviso de atraso) e soma das horas de impressão da
fila. Estornar a aprovação tira o pedido da fila.

No caixa **só entra o que foi pago**: ao aprovar, o aplicativo pergunta se
recebeu sinal (sugere metade do total); depois, o botão **Registrar
pagamento** (em Pedidos ou em Orçamentos) lança o restante. Cada pagamento
vira uma entrada no caixa vinculada ao orçamento; o pedido mostra
"pago R$ X · falta R$ Y" (ou "✓ Pago"). Estornar remove os pagamentos do
caixa, e excluir um lançamento vinculado no Caixa ajusta o valor pago.

## Minha conta

Tocando no nome do usuário (rodapé do menu lateral no computador, avatar no
topo do celular) abre o painel **Minha conta**: nome de exibição, troca de
e-mail (com confirmação no novo endereço) e troca de senha, além de sair.
O login pelo nome de usuário continua funcionando mesmo trocando o e-mail:
a tabela `login_usuarios` guarda o mapa usuário → e-mail atual, consultado
no login pela função `email_do_usuario` e atualizado pela
`sincronizar_login` a cada sessão. A tabela `profiles` tem o campo `papel`
(`admin`/`funcionario`) já preparado para futuros usuários funcionários.

## Impressoras (Bambu Cloud, somente leitura)

A aba **Impressoras** acompanha as impressoras da conta Bambu Lab pela
nuvem, sem precisar do Bambu Handy: estado (imprimindo/pausada/pronta/
erro/offline), arquivo atual, %, camada, tempo restante, hora prevista de
término, temperaturas do bico e da mesa, velocidade, ventoinhas, filamento
carregado, Wi-Fi e erros HMS. Funciona com várias impressoras na mesma
conta. Um resumo aparece no **Início** e a impressão atual no topo de
**Pedidos**, onde dá para vincular manualmente a impressora a um pedido em
produção. Quando uma impressão termina com o aplicativo aberto, ela é
registrada em **Impressões concluídas** (arquivo, duração, resultado) —
por enquanto só registro, sem desconto automático de estoque.

Como conectar: na aba Impressoras, informe o email e a senha da conta
Bambu; a Bambu manda um código para o email, digite o código e toque em
conectar de novo. Se o login for barrado, há a opção de colar o token de
acesso. A senha nunca é guardada; só o token fica no banco (tabela
`bambu_conta`, RLS só para usuário autenticado), válido por cerca de
90 dias — depois é só conectar de novo. Botão **Desconectar** apaga o
token e os estados salvos.

O **Histórico de impressões** importa as tarefas da nuvem da Bambu
(endereço não oficial `GET /v1/user-service/my/tasks`, o mesmo que o Bambu
Studio usa; pode mudar sem aviso): peça, capa, início/fim, duração real,
gramas e tempo estimado do fatiador, material/cor e sucesso ou
falha/cancelamento, sem duplicar (chave é o id da tarefa). Estatísticas no
topo do card: total, taxa de sucesso, horas impressas e filamento estimado.
A sincronização é espaçada — automática no máximo a cada 6 horas ao abrir o
aplicativo, botão **Importar da Bambu** força respeitando 1 minuto entre
tentativas. A nuvem guarda cerca de 90 dias; impressão só por cartão/rede
local pode não aparecer. Para impressão concluída recente, o card sugere
**descontar as gramas do estoque**, sempre com confirmação — nada é
descontado sozinho, e histórico antigo importado não gera sugestão
retroativa.

**Cor real sem AMS (regra do senhor):** o mapeamento da Bambu pode
registrar branco mesmo quando a peça saiu de outra cor. Vale a cor da
referência/modelo: branco no branco, vermelho no vermelho, preto no
preto e verde depois que ele comprou o verde (compras: branco
26/11/2026, preto 30/11/2026, vermelho 04/12/2026, verde 15/12/2026;
antes de uma cor existir ela não é atribuída). No histórico importado
ele só tinha essas quatro cores, então referência de outra cor (azul,
rosa, amarelo etc.) fica **ambígua/a confirmar**, sem forçar substituição
e sem inferir pele/nude. Exceções dele: adaptador/suporte HyperX
QuadCast foi todo branco e o carretel reutilizável MaxPrandtl foi
impresso em preto. O banco guarda, em `dados`, `cor_referencia`,
`cor_inferida`, `cor_fonte`, `cor_confianca` e o registro original da
Bambu separado (`cor_registrada_bambu`, `cor_origem`/`cor_destino` por
filamento). A classificação vem do nome explícito do arquivo, do
`sourceColor` e da análise dos pixels da capa da placa (decodificador
PNG mínimo no servidor, sem dependências; capas fora do formato
suportado caem para nome/`sourceColor`). Classificação já gravada é
preservada na resincronização. A sugestão de desconto pré-seleciona o
rolo **PETG da cor inferida**, mas continua exigindo a confirmação dele.

Erros HMS aparecem traduzidos no card da impressora e ficam guardados no
card **Erros da impressora** (ativo/resolvido, ocorrências, primeira/última
vez, link para a wiki oficial). O card da impressora também mostra etapa
atual, camada, marcos de 25/50/75/90%, barras de temperatura do bico/mesa,
câmara, tipo de bico, origem da impressão, firmware, estado de
gravação/timelapse da câmera (sem transmitir vídeo), cor/faixa de
temperatura do filamento carregado, horas impressas acumuladas, luz da
câmara, cartão SD e as quatro ventoinhas — sempre só com campos que a
telemetria da nuvem já entregou, sem inventar leitura local.

O histórico tem busca por peça, filtro por resultado/desconto pendente,
gráfico simples dos últimos seis meses e estatísticas de custo estimado
pelos parâmetros atuais da calculadora (filamento + energia + depreciação
+ falha, sem embalagem), custo/tempo médios por impressão concluída e cor
inferida mais usada em gramas. É estimativa de leitura: não lança no caixa
e não desconta estoque.

Limites honestos: é **somente leitura** (a Bambu permite terceiros lerem o
estado; comandar/pausar continua só nos aplicativos dela). A câmera não
vem pela nuvem. Para não cair na regra da Bambu contra abrir/fechar
conexão toda hora (ban de 24h a 7 dias), o estado fica em cache no banco
e renova no máximo a cada 3 minutos enquanto o aplicativo está aberto.
A Etapa 1 do roadmap prepara também a leitura automática com o aplicativo
fechado a cada 5 minutos pelo Supabase Cron; ela só passa a valer depois de
publicar o código, configurar as variáveis da Vercel, aplicar a migração e
rodar a ativação manual. Não é tempo real de segundo em segundo: um evento
pode levar até cerca de 5 minutos para ser percebido, e mais se houver
backoff por falha/token vencido.

## Relatório do mês (aba Caixa)

No topo da aba **Caixa** fica o **Relatório do mês**, com seletor de mês
(setas ‹ › ou o campo de mês; não vai para o futuro). Ele mostra, do mês
escolhido: recebido (entradas do caixa, separando vendas de outras
entradas), despesas (saídas do caixa) e despesas agrupadas por categoria,
pedidos entregues e peças, filamento gasto em gramas e em reais pelo custo
fixo de R$ 100/kg (movimentações de estoque do mês, líquido de estornos e
ajustes), produto mais vendido (peças aprovadas no mês), horas de impressão
do histórico da Bambu e um gráfico de barras de entradas × saídas por
semana do mês (dias 1–7, 8–14, 15–21, 22–28 e 29–fim). O **a receber** é a
foto de hoje (pedidos aprovados com falta), não muda com o mês escolhido.
O botão **Compartilhar resumo no WhatsApp** abre o WhatsApp com os números
principais prontos para enviar.

**Lucro estimado = recebido no mês − despesas do caixa − custo de produção
dos pedidos entregues no mês** (custo por peça da calculadora × quantidade).
É estimativa: o recebido inclui sinal de pedido ainda não entregue, e uma
compra de filamento lançada como despesa no caixa aparece nas despesas ao
mesmo tempo em que o filamento entra no custo da peça — nesses meses o
lucro fica um pouco menor que o real.

As datas de aprovação e de entrega passaram a ser gravadas no orçamento
(colunas `aprovado_em` e `entregue_em`); pedidos antigos sem essas datas
contam pela data em que o orçamento foi criado.

## Catálogo de produtos

A aba **Catálogo** guarda os produtos à venda da Print Art (tabela
`catalogo_produtos` no Supabase, só para quem está logado): nome, foto por
link de imagem (com prévia ao cadastrar), preço, categoria, descrição e
ativo/inativo. Dá para cadastrar, editar, excluir (com confirmação),
ativar/desativar, buscar pelo nome e filtrar por categoria e por
ativo/inativo. Cada produto tem o botão **Enviar no WhatsApp**, que abre o
WhatsApp com nome, preço, descrição e link da foto prontos para enviar ao
cliente. Os 16 itens de Natal do catálogo da Meta já vieram importados,
ativos, na categoria Natal (os sem foto pública ficaram sem foto, para
completar depois em Editar).

Navegação: no computador todas as abas ficam na barra lateral. No celular,
a barra de baixo mostra Início, Calculadora, Orçamentos e Pedidos (uso
diário) e o botão **Mais**, que abre Catálogo, Impressoras, Estoque e
Caixa — assim os botões ficam grandes e legíveis em vez de 8 abas
apertadas. O Catálogo também abre pelo cartão "Catálogo" na tela Início.

## Notificações push

Notificações de verdade no aparelho, mesmo com o aplicativo fechado:
**pedido novo** (ao aprovar um orçamento), **impressão iniciada, na
metade, na reta final (90%), pausada, concluída ou falhou**, **código HMS
novo** (detectados na leitura da Bambu Cloud) e **filamento acabando**
(rolo que cruza os 200 g ao aprovar). Marco só avisa quando uma leitura
anterior da mesma tarefa prova que ele foi cruzado; abrir o aplicativo já
com a peça em 80% não gera aviso retroativo de metade. O mesmo evento
nunca notifica duas vezes (tabela `push_eventos`).

Como ativar: em **Minha conta → Notificações neste aparelho**, tocar em
**Ativar notificações** e aceitar a permissão. No iPhone precisa abrir pelo ícone
instalado na Tela de Início (iOS 16.4 ou mais novo) — pelo Safari aberto
não funciona. No Android funciona pelo aplicativo instalado ou pelo
Chrome. Tocar na notificação abre o aplicativo já na aba do aviso.

Por baixo: Web Push padrão (VAPID + criptografia aes128gcm) implementado
sem dependências em `api/_push.js`, disparado por `api/push.js` (e pelo
gatilho em `api/bambu.js`). As subscriptions ficam em
`push_subscriptions` (RLS só para quem está logado; aparelho morto é
apagado automaticamente). A chave privada VAPID fica só na tabela
`push_config` do Supabase, sem leitura direta — a função serverless lê
pela RPC `push_config_interna`. Ela não está neste repositório nem no
front-end.

### Leitura automática com o aplicativo fechado (Etapa 1)

Arquitetura preparada sem custo novo e sem computador ligado na casa:
Supabase `pg_cron` a cada 5 minutos chama `bambu_monitor_disparar()`, que
usa `pg_net` para POST assinado com HMAC-SHA256 em `/api/bambu`
(`{"acao":"monitor"}`). A Vercel confere timestamp/assinatura, usa
`SUPABASE_SERVICE_ROLE_KEY` somente no servidor, abre **uma** sessão MQTT
somente leitura (único publish: `pushall`), atualiza estado/histórico e
dispara os mesmos pushes deduplicados. Aplicativo e monitor disputam a
mesma trava atômica no banco, então não abrem duas sessões ao mesmo tempo.
Falhas entram em backoff de 5, 10, 20, 40 e até 60 minutos; token Bambu
vencido avisa no máximo uma vez por dia e também espera 60 minutos.

Arquivos:

- `supabase/migrations/20261220_bambu_monitor.sql` — cria extensões,
  tabela `bambu_monitor` desativada, trava/backoff e disparador; **não**
  cria o job nem ativa nada.
- `supabase/ativacao-bambu-monitor.sql` — grava URL/segredo no Vault,
  agenda `printart-bambu-monitor` em `*/5 * * * *` e liga `enabled`.
- `supabase/desativacao-bambu-monitor.sql` — desliga `enabled` e remove o job.
- `tests/bambu-monitor.test.mjs` — HMAC e transições com mocks.

Ativação, nesta ordem: publicar o código; na Vercel Production configurar
`BAMBU_MONITOR_SECRET` (longo/aleatório) e `SUPABASE_SERVICE_ROLE_KEY`;
aplicar a migração; substituir URL de produção e o mesmo segredo no arquivo
de ativação e rodá-lo uma vez; conferir `cron.job`, `bambu_monitor`,
`net._http_response` e a aba Impressoras; testar com o aplicativo fechado
em todos os aparelhos e reativar push no Android se necessário. Para
desativar, rodar o arquivo de desativação. A `service_role` é uma chave
ampla do banco: fica só nas variáveis da Vercel, nunca no GitHub/front-end.


## Referências externas avaliadas (20/12/2026)

- `BambuTools/bambulabs_api` (MIT): API Python por IP/código de acesso na
  rede local, com controle da impressora. Não foi incorporada: exigiria
  processo na rede dele e abriria caminho de comando, fora do combinado.
  Serviu como referência de campos de telemetria.
- `coelacant1/Bambu-Lab-Cloud-API` (GPL-3.0): documentação/biblioteca da
  nuvem e MQTT. Nenhum código foi copiado; só foram usados fatos de
  protocolo/campos já compatíveis com a leitura atual. Proxy/servidor
  permanente e câmera P2P ficaram fora.
- `t0nyz0/BambuBoard` (MIT): painel/overlay local via Docker/LAN, câmera e
  G-code por FTPS. Não foi incorporado; inspirou apenas a organização dos
  widgets de progresso, temperaturas/ventoinhas e informações da impressora.
- `EBTEAM3/Bambu-Progress-Notification` (MIT): progresso ao vivo com
  servidor Linux 24/7, Firebase/APNs e aplicativo nativo. Não foi
  incorporado; inspirou os avisos enxutos de metade/reta final/pausa no
  Web Push que o aplicativo já tinha.
- `Schnuecks/plateshelf` (AGPL-3.0): arquivo self-hosted de placas,
  histórico e estatísticas. Nenhum código foi copiado; inspirou busca/
  filtro, meses e custo médio do histórico já guardado no Supabase.

Decisões futuras que precisam de aprovação explícita: qualquer
MQTT/FTPS/câmera pela rede local, servidor sempre ligado, aplicativo
nativo/Live Activity e qualquer comando à impressora. A leitura automática
com o aplicativo fechado foi aprovada como Etapa 1, publicada e ativada;
falta a conferência na tela e nos aparelhos do senhor.

## Roadmap etapas 2–10 — publicado e migrado (20/12/2026)

Desenvolvido durante a noite e publicado na manhã de 20/12/2026 com
aprovação do senhor, junto da migração aditiva no Supabase. Nenhum
agendamento novo foi criado e nenhum comando foi enviado à impressora. A Etapa 1 (monitor a cada 5 minutos) não foi alterada no
seu funcionamento; a leitura Bambu continua somente leitura, com o único
publish `pushall` já existente.

- **Etapa 2 — pedido ligado à impressão:** sugestão de vínculo por
  nome do arquivo/pedido/cliente/cor na aba Impressoras, sempre com
  confirmação manual (ambiguidade mostra as opções). Com vínculo
  confirmado, a leitura move o pedido para `imprimindo`; conclusão move
  para `pronto` com push deduplicado “Pedido pronto”; falha volta para
  `na_fila`. Ao concluir/falhar, o vínculo é encerrado para a próxima
  impressão não mover o pedido errado. Sem vínculo, nada é adivinhado.
- **Etapa 3 — fila inteligente:** card em Pedidos com ordem sugerida
  (urgente/prazo primeiro, depois mesma cor junta), tempo total, término
  estimado, risco de atraso, prioridade e reordenação manual.
- **Etapa 4 — estoque por pesagem:** botão “Pesar rolo” com peso bruto,
  tara, medido, divergência contra o estimado e sugestão de reposição.
  Só salva após confirmação; nenhum desconto automático novo.
- **Etapa 5 — custo real:** card no Caixa por produto/canal com vendido,
  custo (produção + taxa do canal), lucro, margem real, falhas
  vinculadas e preço sugerido quando a margem fica baixa. Não altera
  preço nem catálogo sozinho.
- **Etapa 6 — painel Bambu avançado:** mantém status, ETA, camada,
  temperaturas, ventiladores, HMS traduzido e histórico da Etapa 0 e
  soma sugestão de vínculo e manutenção. Câmera ao vivo, rede local e
  comandos continuam fora, aguardando decisão separada.
- **Etapa 7 — orçamento rápido WhatsApp:** cliente, produto do catálogo
  ou manual, preço, quantidade, cor, bairro, personalização, entrega
  (grátis em Campo Grande a partir de R$ 50) e prazo sugerido pela fila.
  Salva, abre WhatsApp com mensagem pronta e pode aprovar para a fila
  mantendo as confirmações existentes de filamento/estoque/sinal.
- **Etapa 8 — catálogo sincronizado (preparo):** SKU, ID no Meta, tempo,
  gramas, custo estimado e personalizado no formulário; botão “Preparar
  Meta” gera payload/hash, lista pendências (foto com marca, descrição,
  SKU, ID) e exporta JSON. **Nada é alterado no Meta/WhatsApp** sem
  aprovação e conferência; a publicação continua manual/assistida.
- **Etapa 9 — clientes e entregas:** cards em Pedidos com histórico por
  cliente (pedidos, total, falta, bairro, WhatsApp) e lista de entregas
  com Pix pendente/pago, ordem de rota manual e mensagem “pedido pronto”.
- **Etapa 10 — manutenção:** contador de horas do histórico, sugestões
  por horas (mesa, lubrificação, bico, correia, revisão), registro de
  tipo/data/custo/peça/próxima data ou horas e histórico de cuidados.
  Intervalos são sugestões editáveis do aplicativo, não ordem da Bambu.

Compatibilidade e banco:

- `supabase/migrations/20261220_roadmap_etapas_2_10.sql` — migração
  aditiva/idempotente, aplicada em 20/12/2026: tabelas `clientes`,
  `pesagens_filamento`, `catalogo_sincronizacao`, `entregas` e
  `manutencao_registros`; colunas novas em `orcamentos`, `filamentos`,
  `catalogo_produtos` e `impressoes_historico`; RLS para autenticado,
  anônimo sem acesso.
- Antes da migração, o front-end guarda os campos do pedido em
  `orcamentos.dados.roadmap` e coleções novas em reserva local do
  aparelho; depois dela, as mesmas telas usam colunas/tabelas próprias.
  Antes de aplicar, parte dos dados novos pode ficar só no aparelho em
  que foi lançada.
- Validação local: `node --check` nos scripts inline e em
  `api/bambu.js`, IDs HTML sem duplicidade, todo `$("id")` com elemento
  correspondente e `node --test tests/bambu-monitor.test.mjs` (8/8,
  incluindo vínculo manual, conclusão → pronto e falha → fila).

Publicado no GitHub e migrado no Supabase em 20/12/2026. Falta conferir
na tela do senhor, aba por aba, antes de considerar as etapas validadas
no uso real. Nenhum preço, catálogo
Meta, estoque ou impressão é alterado por este código sem confirmação.

## Pedido concluído vira item do catálogo (20/12/2026)

Fluxo aprovado pelo senhor: orçamento de item específico → pagamento/pedido
concluído → impressão concluída → item pode entrar no catálogo reaproveitando
os dados já lançados.

- Na aba **Pedidos**, o botão **Adicionar ao catálogo** aparece somente em
  pedido **pronto** ou **entregue** e **pago** (sem saldo faltando), para não
  poluir a fila de produção.
- Ao clicar, abre o cadastro do catálogo interno pré-preenchido com nome,
  preço unitário do orçamento/pedido, categoria sugerida, foto do orçamento
  para conferir/trocar, link do MakerWorld, tempo, gramas, custo estimado e
  personalizado quando dá para inferir.
- Nesse fluxo, salvar exige foto e a marcação de conferência: foto do produto
  pronto, com cara da Print Art e sem AMS/No AMS, tempo ou gramas. Nenhuma
  foto é inventada.
- Antes de salvar, o aplicativo verifica duplicidade por nome normalizado,
  modelo do MakerWorld, SKU e pedido de origem. Se já existir, abre o item
  existente em vez de duplicar.
- Ao confirmar, o item entra no **catálogo interno** e é marcado como
  **pendente Meta**, com payload/hash/pendências na sincronização preparada.
  O aplicativo **não publica sozinho** no catálogo Meta/WhatsApp; a publicação
  no Meta continua sendo feita depois, com conferência da foto/arte e dos
  dados, para cumprir a regra de cadastrar nos dois catálogos.
- Migração aditiva/idempotente:
  `supabase/migrations/20261220_pedido_para_catalogo.sql` adiciona
  `link_makerworld` e `origem_orcamento_id` em `catalogo_produtos`, mantendo
  a RLS existente. Não apaga dados, não altera preços, não desconta estoque
  e não comanda a impressora.
