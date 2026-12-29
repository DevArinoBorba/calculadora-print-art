# Laboratório Print Art

Aba interna do aplicativo para personalização 3D sob encomenda, sem
assinatura e sem copiar ferramenta de terceiro. Primeiro gerador
(28/12/2026): **copo personalizado 100%** — nome/logo/cores do cliente
na frente, sem chaveiro (decisão do senhor; chaveiros de time ficam
para outra forma).

## Como usar

1. Aba **Laboratório** (menu lateral no computador, **Mais** no celular).
2. Toque num botão grande de padrão de copo acima da prévia (ou use a lista no grupo de medidas). Personalize tudo no grupo 1, com a prévia 3D atualizando na hora:
   - nome em 1 ou 2 linhas, fonte (Forte, Redonda, Elegante, Impacto,
     Máquina de escrever — fontes do aparelho, sem baixar nada),
     maiúsculas/minúsculas/como digitado, tamanho da letra e posição
     do nome girando na faixa (deslizantes grandes);
   - logo (PNG, JPG ou SVG) com tamanho e posição próprios;
     modos só nome / só logo / logo + nome;
   - cores com paleta grande de filamento (preto, branco, vermelho,
     verde, pele, rosa, azul, lilás, roxo, dourado, prata, bege) ou
     cor livre: cor do copo (simula o copo do cliente), cor da faixa
     e cor da letra/logo;
   - acabamento da faixa: lisa, pontinhos ou linhas — o acabamento
     entra no STL como relevo baixo de 0,35 mm e no custo estimado.
3. Escolha o padrão de tamanho (medidas reais, editáveis) ou digite as
   medidas. Também dá para importar só a caixa de medidas de um 3MF de
   referência — geometria e arte de terceiro não entram no gerador.
4. Confira a prévia 3D girável no topo da aba (arraste com dedo/mouse para girar, pinça ou roda para zoom, dois toques para voltar à vista inicial), com cotas desenhadas (boca, base, altura e faixa) e cartões grandes de medidas embaixo dela; depois o custo e o preço sugerido (parâmetros do
   senhor, markup personalizado de 150%; estimativa até fatiar).
5. Baixe o STL: faixa + relevo juntos (1 cor), só a faixa ou só o
   relevo para colar (duas cores sem AMS na JUDITI, A1 mini).
   Posição/altura da faixa, espessura, folga, relevo e abertura são
   deslizantes grandes com o valor em mm (abertura em graus).
6. **Salvar teste**: guarda padrão, medidas, nome/logo, cores e toda
   a personalização (fonte, tamanhos, posições, acabamento),
   custo/preço estimados e observação na tabela `laboratorio_testes`
   do Supabase. Depois de imprimir, marque o resultado do teste físico
   (pendente/aprovado/reprovado), reabra o teste para gerar de novo ou
   apague.

## Padrões travados (medidas reais)

| Padrão | Medidas (mm) | Fonte |
|---|---|---|
| Stanley 550 ml do senhor | boca Ø 90,6 · centro ~Ø 89 · base Ø 69,1 · corpo 148,1 + base metálica 18,8 = 166,9 | paquímetro (centro pela fita) |
| Stanley 450 ml gordinho | boca Ø 80 · parte gordinha Ø 88 · base Ø 63,4 · altura ~118 | paquímetro; altura pela fita (aproximada) |
| Porta-lata 500 ml times/Monster | aro Ø 99,4 · altura 123,5 | medido nos 3MF comprados |
| Suporte Stanley com compartimento | Ø 101–110 · altura 134,8 | medido no arquivo |
| Copo alumínio 300 ml | borda Ø 90 · abaixo Ø 86 · fundo Ø 60 · altura 110 | medidas do anúncio |
| Copo alumínio 500 ml | boca Ø 90 · altura 120 · base não informada | anúncio (conferir base) |

O perfil é ancorado em três pontos (base → intermediário → boca), então
aceita o cone do 550 e o formato bojudo do 450 (meio maior que boca e
base). A faixa é aberta atrás (em "C") para encaixar de lado.

## Limitações conhecidas

- Relevo por grade de bloquinhos: legível, mas pixelado de perto.
  Letra/logo vetorial lisa é o próximo passo.
- Logo vira relevo por limiar claro/escuro; foto detalhada perde.
- Encaixe depende de teste físico no copo real (ajustar a folga).
- Altura do Stanley 450 é aproximada (fita); boca/gordinha/base são
  do paquímetro. Base do alumínio 500 não foi informada no anúncio.
- STL por cor; ainda sem 3MF com perfil da JUDITI.

## Banco

Migração `supabase/migrations/20261228_laboratorio_testes.sql` cria
`laboratorio_testes` com RLS para autenticados (login único do senhor e
da Edina), igual às outras tabelas. Logo pequena (até ~400 KB em
data URL) fica guardada nos parâmetros para reabrir o teste completa;
logo grande precisa ser reenviada ao reabrir.

## Testes

`node --test tests/*.test.mjs` — inclui `tests/laboratorio.test.mjs`:
padrões e medidas, perfil cônico/bojudo, STL válido sem NaN cabendo na
A1 mini, custo/markup, salvamento de testes e leitura de medidas 3MF.

## Modelos prontos dos arquivos do senhor (28/12/2026 à noite)

Ele reprovou o modelo de copo gerado e mandou usar como base os
modelos prontos dos 3MF da pasta STL (todos). A aba abre agora com
**"Modelos prontos dos meus arquivos"** como caminho principal; o
gerador de faixa própria ficou como opção logo abaixo, sem apagar o
que funcionava.

- Catálogo com **30 modelos**, todos com prévia real extraída das
  placas do próprio 3MF (corpo + escudo/aplique, imagem otimizada
  embutida, ~434 KB no total): 21 de Times (20 do Brasileirão +
  Palestra Itália), 5 de Seleções (Brasileira, Brasil OK, Brasil
  versão 2, Argentina, França) e 4 Extras (Monster, Suporte Stanley
  Oakley, Real Madrid peças separadas, Porta-copo Corinthians
  Stanley 473 ml). Chaveiros fora, por decisão dele.
- Filtro Todos/Times/Seleções/Extras, grade com nome, medidas e
  prévia. Medidas: times/Monster/seleções na base 500 ml (aro
  Ø 99,4, altura 123,5); suporte Oakley Ø 101–110, altura 134,8;
  Real Madrid corpo 123,5, aro Ø 99,4; Corinthians 473 corpo
  ~146×130×136,5, aros Ø 101,4.
- Ao tocar num modelo: prévia grande, nome do cliente sobreposto
  (tamanho e posição esquerda/direita e cima/baixo), cor do
  copo/peças e cor da letra, refletindo na hora. É prévia de
  personalização: a impressão sai do 3MF original na pasta STL do
  Drive (caminho mostrado na tela), com as cores dos filamentos de
  cada placa; o Corinthians 473 tem versão redimensionada para o
  Stanley 550 dele (XY 97,2%, arquivo local de 62 MB, não subir sem
  ele mandar).
- **Salvar teste** guarda modelo escolhido + personalização +
  observação em `laboratorio_testes` (parâmetros `modeloPronto`);
  reabrir o teste restaura modelo e personalização; resultado
  físico pendente/aprovado/reprovado como antes.
- Uso interno no aplicativo dele, conforme o direito de comércio
  que ele afirmou ter; nenhum 3MF é embutido nem redistribuído pelo
  site, só thumbnails das placas.
