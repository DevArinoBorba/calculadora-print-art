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
3. Veja o custo detalhado e os dois preços:
   - **Padrão** — markup de 100% (custo × 2)
   - **Personalizado** — markup de 150% (custo × 2,5)

   Os preços já vêm arredondados terminando em **,99**.
4. Use **Copiar resumo** para colar o cálculo onde quiser.

Os parâmetros de custo (preço do rolo, energia, potência, valor e vida útil
da impressora, taxa de falha e embalagem) ficam em **Parâmetros de custo**
e podem ser ajustados a qualquer momento; o botão **Restaurar padrões**
volta aos valores da Print Art.

## Estrutura

```
calculadora-vercel/
├── index.html          ← a calculadora (página única, sem dependências)
├── api/
│   └── makerworld.js   ← função que busca tempo/gramas no MakerWorld
└── README.md
```
