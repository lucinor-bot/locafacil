// LocaFácil — servidor (Cloudflare Worker)
// Dados no D1, arquivos no KV, leitura de PDF pelo Claude (chave da imobiliária) ou pela IA grátis do Cloudflare,
// índices IGP-M/IPCA/INPC atualizados por agendamento (Cron).
import Anthropic from '@anthropic-ai/sdk';

const COLS = ['clientes', 'imoveis', 'contratos', 'lancamentos', 'config', 'indices', 'leads', 'tarefas', 'analises'];
const SERIES = { 'IGP-M': 189, 'IPCA': 433, 'INPC': 188 };
const SESSAO_DIAS = 30;
const CLAUDE_PADRAO = 'claude-opus-5-5';
const IA_GRATIS = '@cf/mistralai/mistral-small-3.1-24b-instruct';

/* ---------- utilidades ---------- */
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const erro = (code, msg, status = 400) => json({ code, error: msg }, status);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const aleatorio = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
const agora = () => Date.now();

async function hashSenha(senha, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
function iguais(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function cookie(req, nome) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + nome + '=([^;]+)'));
  return m ? m[1] : null;
}
const cookieSessao = (token, maxAge) => `lf_sessao=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/* ---------- banco ---------- */
let pronto = null;
function iniciarBanco(env) {
  pronto ??= env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT, upd INTEGER NOT NULL, PRIMARY KEY (col, id))'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS docs_upd ON docs (upd)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS usuarios (email TEXT PRIMARY KEY, nome TEXT, hash TEXT NOT NULL, salt TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, criado INTEGER)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, email TEXT NOT NULL, exp INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ajustes (k TEXT PRIMARY KEY, v TEXT)'),
  ]).then(() => env.DB.prepare('ALTER TABLE usuarios ADD COLUMN proprietario TEXT').run().catch(() => {})).catch(e => { pronto = null; throw e; });
  return pronto;
}
async function ajuste(env, k) {
  const r = await env.DB.prepare('SELECT v FROM ajustes WHERE k=?').bind(k).first();
  return r ? r.v : null;
}
const salvarAjuste = (env, k, v) =>
  v == null ? env.DB.prepare('DELETE FROM ajustes WHERE k=?').bind(k).run()
    : env.DB.prepare('INSERT INTO ajustes (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();

async function usuarioDaSessao(req, env) {
  const t = cookie(req, 'lf_sessao');
  if (!t) return null;
  return env.DB.prepare('SELECT u.email, u.nome, u.admin, u.proprietario FROM sessoes s JOIN usuarios u ON u.email=s.email WHERE s.token=? AND s.exp>?')
    .bind(t, agora()).first();
}
async function criarSessao(env, email) {
  const token = aleatorio();
  await env.DB.prepare('INSERT INTO sessoes (token,email,exp) VALUES (?,?,?)').bind(token, email, agora() + SESSAO_DIAS * 864e5).run();
  return cookieSessao(token, SESSAO_DIAS * 86400);
}

/* ---------- índices (Banco Central, SGS) ---------- */
const desde3anos = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 3); return `01/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
// linhas no formato do SGS: [{data:"01/11/2026", valor:"0.27"}]
async function gravarIndice(env, nome, linhas) {
  const atual = await env.DB.prepare('SELECT data FROM docs WHERE col=? AND id=?').bind('indices', nome).first();
  const doc = atual?.data ? JSON.parse(atual.data) : {};
  const meses = { ...(doc.meses || {}) };
  for (const l of Array.isArray(linhas) ? linhas : []) {
    const [, mm, aaaa] = String(l?.data || '').split('/');
    const v = parseFloat(String(l?.valor).replace(',', '.'));
    if (/^\d{4}$/.test(aaaa || '') && /^\d{2}$/.test(mm || '') && !isNaN(v) && Math.abs(v) < 100) meses[`${aaaa}-${mm}`] = v;
  }
  const novo = { ...doc, serie: SERIES[nome], meses, atualizado: new Date().toISOString() };
  await env.DB.prepare('INSERT INTO docs (col,id,data,upd) VALUES (?,?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, upd=excluded.upd')
    .bind('indices', nome, JSON.stringify(novo), agora()).run();
  return Object.keys(meses).sort().pop();
}
async function atualizarIndices(env) {
  const res = {};
  for (const [nome, serie] of Object.entries(SERIES)) {
    try {
      const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${serie}/dados?formato=json&dataInicial=${desde3anos()}`, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; LocaFacil/1.0)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      res[nome] = await gravarIndice(env, nome, await r.json());
    } catch (e) {
      res[nome] = 'erro: ' + e.message;
    }
  }
  return res;
}

/* ---------- IA ---------- */
function extrairJSON(txt) {
  const t = String(txt || '').replace(/```(?:json)?/gi, '');
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j < i) throw { code: 'invalid_json' };
  try { return JSON.parse(t.slice(i, j + 1)); } catch { throw { code: 'invalid_json' }; }
}
function separarDataURL(u) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(u || '');
  return m ? { media_type: m[1], data: m[2] } : null;
}

async function iaClaude(chave, modelo, prompt, imagens) {
  const client = new Anthropic({ apiKey: chave });
  const content = [];
  for (const u of imagens) {
    const img = separarDataURL(u);
    if (!img) continue;
    if (img.media_type === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', ...img } });
    else content.push({ type: 'image', source: { type: 'base64', ...img } });
  }
  content.push({ type: 'text', text: prompt });
  try {
    const stream = client.beta.messages.stream({
      model: modelo || CLAUDE_PADRAO,
      max_tokens: 16000,
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw { code: 'refused' };
    const texto = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
    if (!texto.trim()) throw { code: 'empty_completion' };
    return extrairJSON(texto);
  } catch (e) {
    if (e?.code) throw e;
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw { code: 'not_granted', msg: 'Chave do Claude inválida ou sem permissão.' };
    if (e instanceof Anthropic.RateLimitError) throw { code: 'rate_limited' };
    if (e instanceof Anthropic.BadRequestError) {
      if (/too long|too large|exceed/i.test(e.message)) throw { code: 'prompt_too_large' };
      if (/credit balance/i.test(e.message)) throw { code: 'rate_limited', msg: 'Sem créditos na conta da API do Claude.' };
    }
    if (e instanceof Anthropic.APIError) throw { code: 'ia_error', msg: e.message };
    throw { code: 'ia_error', msg: String(e?.message || e) };
  }
}

async function iaGratis(env, prompt, imagens) {
  const imgs = imagens.filter(u => /^data:image\//.test(u || ''));
  const content = imgs.length
    ? [{ type: 'text', text: prompt }, ...imgs.map(url => ({ type: 'image_url', image_url: { url } }))]
    : prompt;
  try {
    const r = await env.AI.run(IA_GRATIS, { messages: [{ role: 'user', content }], max_tokens: 4096, temperature: 0 });
    const texto = typeof r?.response === 'string' ? r.response : JSON.stringify(r?.response ?? '');
    if (!texto.trim()) throw { code: 'empty_completion' };
    return extrairJSON(texto);
  } catch (e) {
    if (e?.code) throw e;
    const m = String(e?.message || e);
    if (/429|limit|neurons|quota/i.test(m)) throw { code: 'rate_limited', msg: 'Cota diária da IA grátis atingida. Tente amanhã ou configure uma chave do Claude.' };
    if (/too long|context|token/i.test(m)) throw { code: 'prompt_too_large' };
    throw { code: 'ia_error', msg: m };
  }
}

/* ---------- rotas ---------- */
async function api(req, env, ctx, url) {
  const p = url.pathname.replace(/\/+$/, '');
  const m = req.method;
  const corpo = async () => { try { return await req.json(); } catch { return {}; } };

  // Primeiro acesso e login
  if (p === '/api/me' && m === 'GET') {
    const u = await usuarioDaSessao(req, env);
    if (u) return json({ usuario: { email: u.email, nome: u.nome, admin: !!u.admin && !u.proprietario, proprietario: u.proprietario || null } });
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM usuarios').first();
    return json({ usuario: null, primeiroAcesso: !n.n });
  }
  if (p === '/api/setup' && m === 'POST') {
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM usuarios').first();
    if (n.n) return erro('forbidden', 'O administrador já foi criado.', 403);
    const { nome, email, senha } = await corpo();
    const e = String(email || '').trim().toLowerCase();
    if (!e.includes('@') || String(senha || '').length < 8) return erro('invalid', 'Informe um e-mail válido e uma senha com pelo menos 8 caracteres.');
    const salt = aleatorio(16);
    await env.DB.prepare('INSERT INTO usuarios (email,nome,hash,salt,admin,criado) VALUES (?,?,?,?,1,?)').bind(e, nome || e, await hashSenha(senha, salt), salt, agora()).run();
    return json({ ok: true }, 200, { 'set-cookie': await criarSessao(env, e) });
  }
  if (p === '/api/login' && m === 'POST') {
    const { email, senha } = await corpo();
    const e = String(email || '').trim().toLowerCase();
    const u = await env.DB.prepare('SELECT * FROM usuarios WHERE email=?').bind(e).first();
    const h = u ? await hashSenha(String(senha || ''), u.salt) : await hashSenha('x', 'x');
    if (!u || !iguais(h, u.hash)) return erro('login', 'E-mail ou senha incorretos.', 401);
    await env.DB.prepare('DELETE FROM sessoes WHERE exp<?').bind(agora()).run();
    return json({ ok: true }, 200, { 'set-cookie': await criarSessao(env, e) });
  }
  if (p === '/api/logout' && m === 'POST') {
    const t = cookie(req, 'lf_sessao');
    if (t) await env.DB.prepare('DELETE FROM sessoes WHERE token=?').bind(t).run();
    return json({ ok: true }, 200, { 'set-cookie': cookieSessao('', 0) });
  }

  // Daqui em diante, só com login
  const u = await usuarioDaSessao(req, env);
  if (!u) return erro('unauthenticated', 'Faça login.', 401);
  const soAdmin = () => (u.admin ? null : erro('forbidden', 'Só o administrador pode fazer isso.', 403));

  // Acesso do proprietário (portal): só a senha e os dados dos imóveis dele
  if (u.proprietario) {
    if (p === '/api/portal' && m === 'GET') return json(await dadosPortal(env, u.proprietario));
    if (!(p === '/api/senha' && m === 'POST')) return erro('forbidden', 'Este acesso é só para consulta dos seus imóveis.', 403);
  }

  if (p === '/api/senha' && m === 'POST') {
    const { atual, nova } = await corpo();
    const r = await env.DB.prepare('SELECT * FROM usuarios WHERE email=?').bind(u.email).first();
    if (!iguais(await hashSenha(String(atual || ''), r.salt), r.hash)) return erro('login', 'Senha atual incorreta.', 401);
    if (String(nova || '').length < 8) return erro('invalid', 'A nova senha precisa de pelo menos 8 caracteres.');
    const salt = aleatorio(16);
    await env.DB.prepare('UPDATE usuarios SET hash=?, salt=? WHERE email=?').bind(await hashSenha(nova, salt), salt, u.email).run();
    return json({ ok: true });
  }

  // Dados
  if (p === '/api/sync' && m === 'GET') {
    const since = Math.max(0, +url.searchParams.get('since') || 0);
    const agoraMs = agora();
    const q = since
      ? env.DB.prepare('SELECT col,id,data,upd FROM docs WHERE upd>?').bind(since - 5000)
      : env.DB.prepare('SELECT col,id,data,upd FROM docs WHERE data IS NOT NULL');
    const { results } = await q.all();
    if (!since && !results.some(r => r.col === 'indices')) ctx.waitUntil(atualizarIndices(env));
    return json({ agora: agoraMs, docs: results.map(r => ({ col: r.col, id: r.id, upd: r.upd, data: r.data == null ? null : JSON.parse(r.data) })) });
  }
  let mm = p.match(/^\/api\/doc\/([a-z]+)\/([^/]+)$/);
  if (mm) {
    const [, col, id] = mm;
    if (!COLS.includes(col)) return erro('invalid', 'Coleção desconhecida.', 404);
    const idd = decodeURIComponent(id).slice(0, 200);
    if (m === 'PUT') {
      const txt = await req.text();
      if (txt.length > 1_900_000) return erro('quota_exceeded', 'Registro grande demais.', 413);
      try { JSON.parse(txt); } catch { return erro('invalid', 'JSON inválido.'); }
      const t = agora();
      await env.DB.prepare('INSERT INTO docs (col,id,data,upd) VALUES (?,?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, upd=excluded.upd').bind(col, idd, txt, t).run();
      return json({ ok: true, upd: t });
    }
    if (m === 'DELETE') {
      const t = agora();
      await env.DB.prepare('UPDATE docs SET data=NULL, upd=? WHERE col=? AND id=?').bind(t, col, idd).run();
      return json({ ok: true, upd: t });
    }
  }

  // Importação de backup (exportado do app antigo)
  if (p === '/api/importar' && m === 'POST') {
    const neg = soAdmin(); if (neg) return neg;
    const { colecoes } = await corpo();
    if (!colecoes || typeof colecoes !== 'object') return erro('invalid', 'Arquivo de backup inválido.');
    const t = agora(); const stmts = []; let n = 0;
    for (const [col, lista] of Object.entries(colecoes)) {
      if (!COLS.includes(col) || !Array.isArray(lista)) continue;
      for (const item of lista) {
        if (!item || !item.id) continue;
        const { id, ...data } = item;
        stmts.push(env.DB.prepare('INSERT INTO docs (col,id,data,upd) VALUES (?,?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, upd=excluded.upd').bind(col, String(id), JSON.stringify(data), t));
        n++;
      }
    }
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    return json({ ok: true, importados: n });
  }

  // Arquivos (PDF de contratos e relatórios)
  if (p === '/api/arquivo' && m === 'POST') {
    const form = await req.formData();
    const f = form.get('arquivo');
    if (!f || typeof f === 'string') return erro('invalid', 'Arquivo ausente.');
    if (f.size > 20 * 1024 * 1024) return erro('quota_exceeded', 'Arquivo maior que 20 MB.', 413);
    const id = 'arq_' + aleatorio(12);
    const tipo = ['application/pdf', 'image/png', 'image/jpeg'].includes(f.type) ? f.type : 'application/octet-stream';
    await env.ARQ.put(id, await f.arrayBuffer(), { metadata: { nome: String(f.name || id).slice(0, 200), tipo, por: u.email, em: agora() } });
    return json({ id });
  }

  // Link temporário e público de um arquivo (para enviar por WhatsApp)
  if (p === '/api/link' && m === 'POST') {
    const { id, dias } = await corpo();
    if (!/^arq_[a-f0-9]+$/.test(String(id || ''))) return erro('invalid', 'Arquivo inválido.');
    const meta = await env.ARQ.getWithMetadata(id, 'stream');
    if (!meta.value) return erro('not_found', 'Arquivo não encontrado.', 404);
    await meta.value.cancel?.();
    const d = Math.min(30, Math.max(1, +dias || 7));
    const token = aleatorio(16);
    await env.ARQ.put('lnk_' + token, id, { expirationTtl: d * 86400, metadata: { por: u.email, em: agora() } });
    return json({ url: `${url.origin}/d/${token}`, dias: d });
  }

  // IA
  if (p === '/api/ia' && m === 'GET') {
    const chave = await ajuste(env, 'claude_chave');
    return json({ provedor: chave ? 'claude' : 'gratis', modelo: (await ajuste(env, 'claude_modelo')) || CLAUDE_PADRAO, chaveFinal: chave ? chave.slice(-4) : null });
  }
  if (p === '/api/ia' && m === 'POST') {
    const neg = soAdmin(); if (neg) return neg;
    const { chave, modelo, remover } = await corpo();
    if (remover) await salvarAjuste(env, 'claude_chave', null);
    else if (chave) {
      if (!/^sk-ant-/.test(chave.trim())) return erro('invalid', 'A chave do Claude começa com sk-ant-.');
      await salvarAjuste(env, 'claude_chave', chave.trim());
    }
    if (modelo !== undefined) await salvarAjuste(env, 'claude_modelo', String(modelo).trim() || null);
    return json({ ok: true });
  }
  if (p === '/api/ia/json' && m === 'POST') {
    const { prompt, imagens = [] } = await corpo();
    if (!prompt) return erro('invalid', 'Pedido vazio.');
    const chave = await ajuste(env, 'claude_chave');
    try {
      const r = chave
        ? await iaClaude(chave, await ajuste(env, 'claude_modelo'), prompt, imagens)
        : await iaGratis(env, prompt, imagens);
      return json({ resultado: r, provedor: chave ? 'claude' : 'gratis' });
    } catch (e) {
      return erro(e.code || 'ia_error', e.msg || 'Falha na leitura.', e.code === 'rate_limited' ? 429 : 502);
    }
  }

  // Índices
  if (p === '/api/indices/atualizar' && m === 'POST') return json(await atualizarIndices(env));
  // O Banco Central às vezes recusa o Cloudflare: o navegador busca e envia para cá
  if (p === '/api/indices' && m === 'POST') {
    const { series } = await corpo();
    const res = {};
    for (const nome of Object.keys(SERIES)) if (Array.isArray(series?.[nome])) res[nome] = await gravarIndice(env, nome, series[nome]);
    return json(res);
  }

  // Usuários
  if (p === '/api/usuarios' && m === 'GET') {
    const neg = soAdmin(); if (neg) return neg;
    const { results } = await env.DB.prepare('SELECT email,nome,admin,proprietario,criado FROM usuarios ORDER BY criado').all();
    return json({ usuarios: results });
  }
  if (p === '/api/usuarios' && m === 'POST') {
    const neg = soAdmin(); if (neg) return neg;
    const { nome, email, senha, admin, proprietario } = await corpo();
    const prop = proprietario ? String(proprietario).slice(0, 200) : null;
    const e = String(email || '').trim().toLowerCase();
    if (!e.includes('@') || String(senha || '').length < 8) return erro('invalid', 'Informe um e-mail válido e uma senha com pelo menos 8 caracteres.');
    const salt = aleatorio(16);
    if (e === u.email && prop) return erro('invalid', 'Você não pode transformar o próprio acesso em acesso de proprietário.');
    await env.DB.prepare('INSERT INTO usuarios (email,nome,hash,salt,admin,criado,proprietario) VALUES (?,?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET nome=excluded.nome, hash=excluded.hash, salt=excluded.salt, admin=excluded.admin, proprietario=excluded.proprietario')
      .bind(e, nome || e, await hashSenha(senha, salt), salt, admin && !prop ? 1 : 0, agora(), prop).run();
    await env.DB.prepare('DELETE FROM sessoes WHERE email=?').bind(e).run();
    return json({ ok: true });
  }
  mm = p.match(/^\/api\/usuarios\/(.+)$/);
  if (mm && m === 'DELETE') {
    const neg = soAdmin(); if (neg) return neg;
    const e = decodeURIComponent(mm[1]).toLowerCase();
    if (e === u.email) return erro('invalid', 'Você não pode remover o próprio acesso.');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM usuarios WHERE email=?').bind(e),
      env.DB.prepare('DELETE FROM sessoes WHERE email=?').bind(e),
    ]);
    return json({ ok: true });
  }

  return erro('not_found', 'Rota não encontrada.', 404);
}


/* ---------- portal do proprietário ---------- */
async function dadosPortal(env, pid) {
  const { results } = await env.DB.prepare("SELECT col,id,data FROM docs WHERE data IS NOT NULL AND col IN ('clientes','imoveis','contratos','lancamentos','config')").all();
  const by = {}; for (const r of results) { (by[r.col] ??= new Map()).set(r.id, JSON.parse(r.data)); }
  const get = (c, id) => by[c]?.get(id);
  const lista = c => [...(by[c] || new Map()).entries()].map(([id, d]) => ({ id, ...d }));
  const dono = get('clientes', pid);
  const imoveis = lista('imoveis').filter(i => i.proprietarioId === pid);
  const ims = new Set(imoveis.map(i => i.id));
  const contratos = lista('contratos').filter(c => ims.has(c.imovelId));
  const cts = new Set(contratos.map(c => c.id));
  const REP = 'Repasse ao proprietário';
  const lanc = lista('lancamentos').filter(l => cts.has(l.contratoId) || (l.imovelId && ims.has(l.imovelId)) || (l.cat === REP && l.clienteId === pid))
    .filter(l => l.tipo === 'despesa' || l.cat === 'Aluguel')
    .map(l => ({ id: l.id, tipo: l.tipo, cat: l.cat, desc: l.desc, contratoId: l.contratoId || null, imovelId: l.imovelId || null, origemId: l.origemId || null, comp: l.comp || null, venc: l.venc, valor: l.valor, pago: !!l.pago, dataPag: l.dataPag || null, valorPago: l.valorPago ?? null }));
  const nome = id => get('clientes', id)?.nome || '';
  const e = get('config', 'empresa') || {};
  return {
    proprietario: { id: pid, nome: dono?.nome || '' },
    empresa: { nome: e.nome, cnpj: e.cnpj, creci: e.creci, tel: e.tel, email: e.email, cidade: e.cidade, endereco: e.endereco, cor: e.cor, logo: e.logo },
    imoveis: imoveis.map(i => ({ id: i.id, codigo: i.codigo, endereco: i.endereco, numero: i.numero, compl: i.compl, bairro: i.bairro, cidade: i.cidade, uf: i.uf, tipo: i.tipo, situacao: i.situacao, aluguel: i.aluguel })),
    contratos: contratos.map(c => ({ id: c.id, imovelId: c.imovelId, inquilino: nome(c.inquilinoId), inicio: c.inicio, meses: c.meses, aluguel: c.aluguel, taxaAdm: c.taxaAdm, dia: c.diaVenc, status: c.status || 'ativo', encerradoEm: c.encerradoEm || null, indice: c.indice, pixDestino: c.pixDestino || 'imobiliaria', reajustes: c.reajustes || [] })),
    lancamentos: lanc,
  };
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      await iniciarBanco(env);
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const origem = req.headers.get('origin');
          if (origem && origem !== url.origin) return erro('forbidden', 'Origem não permitida.', 403);
        }
        return await api(req, env, ctx, url);
      }
      if (url.pathname.startsWith('/d/')) {
        const token = url.pathname.slice(3).replace(/[^a-f0-9]/g, '');
        const id = token ? await env.ARQ.get('lnk_' + token) : null;
        if (!id) return new Response('Este link expirou ou não existe. Peça um novo à imobiliária.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        const { value, metadata } = await env.ARQ.getWithMetadata(id, 'arrayBuffer');
        if (!value) return new Response('Arquivo não encontrado.', { status: 404 });
        return new Response(value, { headers: { 'content-type': metadata?.tipo || 'application/octet-stream', 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(metadata?.nome || 'documento')}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' } });
      }
      if (url.pathname.startsWith('/_blob/')) {
        { const us = await usuarioDaSessao(req, env); if (!us || us.proprietario) return new Response('Faça login no LocaFácil para ver este arquivo.', { status: 401 }); }
        const id = decodeURIComponent(url.pathname.slice(7));
        const { value, metadata } = await env.ARQ.getWithMetadata(id, 'arrayBuffer');
        if (!value) return new Response('Arquivo não encontrado.', { status: 404 });
        return new Response(value, {
          headers: {
            'content-type': metadata?.tipo || 'application/octet-stream',
            'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(metadata?.nome || id)}`,
            'cache-control': 'private, max-age=3600',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.error(e);
      return erro('server', 'Erro no servidor: ' + (e?.message || e), 500);
    }
  },
  async scheduled(event, env, ctx) {
    await iniciarBanco(env);
    ctx.waitUntil(atualizarIndices(env).then(r => console.log('Índices', JSON.stringify(r))));
  },
};
