# LocaFácil

Gestão de locações de imóveis para imobiliárias: clientes, imóveis, contratos, cobranças, repasses, CRM e análise de cadastro.

## Como funciona

- `public/` — o aplicativo (HTML/JS estático). `public/api.js` liga o app ao servidor (login, dados, IA, arquivos).
- `src/worker.js` — servidor no Cloudflare Workers:
  - **D1** (`DB`): dados do app, usuários e sessões. Tabelas criadas sozinhas no primeiro acesso.
  - **KV** (`ARQ`): PDFs de contratos e relatórios de crédito.
  - **IA**: Claude, com a chave de API da imobiliária (menu Conta); sem chave, a IA gratuita do Cloudflare (Workers AI).
  - **Cron**: atualiza IGP-M, IPCA e INPC (Banco Central, SGS) nos dias 2 e 12.

Tudo cabe nos planos gratuitos do Cloudflare.

## Deploy

O Cloudflare (Workers Builds) publica sozinho a cada envio para `main`, rodando `npx wrangler deploy`.
O banco D1 e o KV são criados automaticamente no primeiro deploy.

## Primeiro acesso

Ao abrir o site pela primeira vez, crie o usuário administrador. Os demais usuários são cadastrados no menu **Conta**.
Para trazer os dados da versão anterior, use **Conta › Backup › Importar backup**.

## Desenvolvimento local

```
npm install
npx wrangler dev
```
