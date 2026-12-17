/* LocaFácil — ponte entre o app e o servidor no Cloudflare.
   Oferece a mesma interface que o app usava dentro do Claude (window.claude.use('db'|'downloads'|'sample'|'assets')),
   além da tela de login e do menu "Conta" (usuários, IA, backup, índices). */
(() => {
  const COLS = ['clientes', 'imoveis', 'contratos', 'lancamentos', 'config', 'indices', 'leads', 'tarefas', 'analises'];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function req(path, opt = {}) {
    const r = await fetch(path, { credentials: 'same-origin', ...opt, headers: { ...(opt.body && !(opt.body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...(opt.headers || {}) } });
    let d = null; try { d = await r.json(); } catch { }
    if (r.status === 401 && d?.code === 'unauthenticated') { mostrarLogin(); }
    if (!r.ok) throw Object.assign(new Error(d?.error || 'Erro ' + r.status), { code: d?.code || 'http_' + r.status, status: r.status });
    return d;
  }

  /* ---------- estilos ---------- */
  const css = document.createElement('style');
  css.textContent = `
#lf-login{position:fixed;inset:0;z-index:50;background:var(--bg);display:grid;place-items:center;padding:20px}
#lf-login form,.lf-box{width:min(420px,100%);display:grid;gap:14px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:24px}
#lf-login img{height:110px;width:auto;justify-self:center}
#lf-login p{margin:0;font-size:14px;color:var(--mute)}
.lf-err{color:var(--bad);font-size:14px;min-height:1em}
#lf-conta-btn{font-size:14px;min-height:36px;padding:6px 12px}
#lf-dlg{width:min(640px,96vw);border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);padding:0}
#lf-dlg::backdrop{background:#0008}
#lf-dlg .in{padding:20px;display:grid;gap:18px}
#lf-dlg section{display:grid;gap:10px;border-top:1px solid var(--line);padding-top:14px}
#lf-dlg h3{font-size:17px}#lf-dlg .row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}
#lf-dlg .row>label{flex:1 1 180px}#lf-dlg small{color:var(--mute)}
#lf-dlg table{width:100%;border-collapse:collapse;font-size:14px}`;
  document.head.appendChild(css);

  /* botão "mostrar senha" em todos os campos de senha */
  (()=>{const st=document.createElement('style');st.textContent='.lf-pw{position:relative;display:block}.lf-pw input{width:100%;padding-right:42px!important}.lf-pw button{position:absolute;right:4px;top:50%;transform:translateY(-50%);border:0!important;background:transparent!important;padding:4px 8px!important;min-height:0!important;cursor:pointer;color:#5b6478;line-height:0;box-shadow:none!important}.lf-pw button:hover{color:#0b2a55}';document.head.appendChild(st);
  const olho='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const fechado='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>';
  const prep=()=>{for(const i of document.querySelectorAll('input[type=password]:not([data-pw])')){i.dataset.pw='1';const w=document.createElement('span');w.className='lf-pw';i.before(w);w.append(i);const b=document.createElement('button');b.type='button';b.title='Mostrar senha';b.setAttribute('aria-label','Mostrar senha');b.innerHTML=olho;w.append(b);
    b.onclick=e=>{e.preventDefault();const v=i.type==='password';i.type=v?'text':'password';b.innerHTML=v?fechado:olho;b.title=v?'Ocultar senha':'Mostrar senha';b.setAttribute('aria-label',b.title);i.focus()}}};
  new MutationObserver(prep).observe(document.documentElement,{childList:true,subtree:true});prep()})();
  
  /* ---------- login ---------- */
  let logado = null, aoLogar = [];
  const esperarLogin = () => logado ? Promise.resolve(logado) : new Promise(r => aoLogar.push(r));

  async function mostrarLogin() {
    logado = null;
    let me = {}; try { const r = await fetch('/api/me', { credentials: 'same-origin' }); me = await r.json(); } catch { }
    if (me.usuario) return entrou(me.usuario);
    let el = document.getElementById('lf-login');
    if (!el) { el = document.createElement('div'); el.id = 'lf-login'; document.body.appendChild(el); }
    const primeiro = !!me.primeiroAcesso;
    el.innerHTML = `<form autocomplete="on">
      <img src="logo.png" alt="LocaFácil">
      <h2 style="font-size:22px">${primeiro ? 'Primeiro acesso' : 'Entrar'}</h2>
      ${primeiro ? '<p>Crie o acesso do administrador. Depois você cadastra os outros usuários no menu Conta.</p><label>Seu nome<input name="nome" required autocomplete="name"></label>' : ''}
      <label>E-mail<input name="email" type="email" required autocomplete="username"></label>
      <label>Senha<input name="senha" type="password" required minlength="${primeiro ? 8 : 1}" autocomplete="${primeiro ? 'new-password' : 'current-password'}"></label>
      <div class="lf-err" role="alert"></div>
      <button class="p" type="submit">${primeiro ? 'Criar acesso e entrar' : 'Entrar'}</button>
      <small style="text-align:center;color:#6b7280">Desenvolvido por <b>Lucinor Imóveis</b></small></form>`;
    const f = el.querySelector('form');
    f.onsubmit = async ev => {
      ev.preventDefault();
      const b = f.querySelector('button'); b.disabled = true;
      try {
        await req(primeiro ? '/api/setup' : '/api/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(f))) });
        const r = await req('/api/me'); entrou(r.usuario);
      } catch (e) { f.querySelector('.lf-err').textContent = e.message; b.disabled = false; }
    };
    f.querySelector('input').focus();
  }
  function entrou(u) {
    if (u.proprietario) { location.replace('/portal.html'); return; }
    logado = u;
    document.getElementById('lf-login')?.remove();
    botaoConta();
    aoLogar.splice(0).forEach(r => r(u));
    if (sync.iniciado) sync.puxar(true);
  }

  /* ---------- banco (sincronização) ---------- */
  const sync = {
    iniciado: false, since: 0, docs: Object.fromEntries(COLS.map(c => [c, new Map()])), ouvintes: Object.fromEntries(COLS.map(c => [c, []])),
    emitir(cols) {
      for (const c of cols) {
        const docs = [...this.docs[c].entries()].map(([id, data]) => ({ id, data: () => data }));
        for (const o of this.ouvintes[c]) try { o({ docs, metadata: { fromCache: false } }); } catch (e) { console.error(e); }
      }
    },
    async puxar(tudo) {
      try {
        const r = await req('/api/sync?since=' + (tudo ? 0 : this.since));
        const mudou = new Set(tudo ? COLS : []);
        if (tudo) for (const c of COLS) this.docs[c].clear();
        for (const d of r.docs) {
          if (!this.docs[d.col]) continue;
          if (d.data == null) { if (this.docs[d.col].delete(d.id)) mudou.add(d.col); }
          else { this.docs[d.col].set(d.id, d.data); mudou.add(d.col); }
        }
        this.since = r.agora;
        this.emitir(mudou);
        this.falhas = 0;
      } catch (e) { this.falhas = (this.falhas || 0) + 1; if (this.falhas === 3) console.warn('Sem conexão com o servidor', e); }
    },
    iniciar() {
      if (this.iniciado) return; this.iniciado = true;
      this.puxar(true).then(() => setTimeout(conferirIndices, 3000));
      setInterval(() => { if (logado && document.visibilityState === 'visible') this.puxar(); }, 15000);
      document.addEventListener('visibilitychange', () => { if (logado && document.visibilityState === 'visible') this.puxar(); });
    },
  };
  const db = {
    collection(col) {
      return {
        doc(id) {
          return {
            async set(data) {
              await req(`/api/doc/${col}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) });
              sync.docs[col].set(id, data); sync.emitir([col]);
            },
            async delete() {
              await req(`/api/doc/${col}/${encodeURIComponent(id)}`, { method: 'DELETE' });
              sync.docs[col].delete(id); sync.emitir([col]);
            },
          };
        },
        onSnapshot(cb) {
          sync.ouvintes[col].push(cb);
          sync.iniciar();
          return () => { sync.ouvintes[col] = sync.ouvintes[col].filter(x => x !== cb); };
        },
      };
    },
  };

  /* ---------- índices: busca pelo navegador quando o servidor não consegue ---------- */
  const SERIES = { 'IGP-M': 189, 'IPCA': 433, 'INPC': 188 };
  async function indicesPeloNavegador() {
    const series = {};
    for (const [nome, n] of Object.entries(SERIES)) {
      try { const r = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${n}/dados?formato=json&dataInicial=01/01/${new Date().getFullYear() - 3}`); if (r.ok) series[nome] = await r.json(); } catch { }
    }
    if (!Object.keys(series).length) throw new Error('O Banco Central não respondeu. Tente mais tarde.');
    const r = await req('/api/indices', { method: 'POST', body: JSON.stringify({ series }) });
    await sync.puxar();
    return r;
  }
  async function atualizarIndices() {
    let r = await req('/api/indices/atualizar', { method: 'POST' }).catch(() => ({}));
    if (Object.keys(SERIES).some(k => !r[k] || /^erro/.test(r[k]))) r = { ...r, ...(await indicesPeloNavegador()) };
    await sync.puxar();
    return r;
  }
  window.lfAtualizarIndices = () => atualizarIndices();
  // Ao abrir o app, se os índices estão com mais de 7 dias, atualiza em segundo plano
  function conferirIndices() {
    const docs = [...sync.docs.indices.values()];
    const velho = !docs.length || docs.some(d => !d.atualizado || Date.now() - Date.parse(d.atualizado) > 7 * 864e5);
    if (velho) atualizarIndices().catch(e => console.warn('Índices', e));
  }

  /* ---------- downloads ---------- */
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'arquivo';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },
  };

  /* ---------- IA ---------- */
  const paraDataURL = b => new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = falha; r.readAsDataURL(b); });
  const MODO_IA = 'lf_modo_ia';
  // Leitura "pelo meu Claude": o app copia o pedido, a pessoa cola no chat do Claude (assinatura) e cola a resposta de volta.
  function pedirAoMeuClaude(prompt, temImagens, motivo) {
    return new Promise((ok, falha) => {
      let d = document.getElementById('lf-cc');
      if (!d) { d = document.createElement('dialog'); d.id = 'lf-cc'; d.className = ''; d.style.cssText = 'width:min(640px,96vw);border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);padding:20px'; document.body.appendChild(d); }
      d.innerHTML = `<div style="display:grid;gap:12px">
        <h3 style="font-size:18px">Ler com o seu Claude</h3>
        ${motivo ? `<p class="lf-err" style="margin:0">${esc(motivo)}</p>` : ''}
        <ol style="margin:0;padding-left:20px;display:grid;gap:6px;font-size:15px">
          <li>Clique em <b>Copiar pedido</b>.</li>
          <li>Abra <a href="https://claude.ai/new" target="_blank" rel="noopener">o Claude</a>${temImagens ? ', <b>anexe o PDF</b>' : ''} e cole o pedido na conversa.</li>
          <li>Copie a resposta do Claude e cole abaixo.</li></ol>
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="p" data-x="copiar">Copiar pedido</button><a class="btn" style="display:inline-flex;align-items:center;text-decoration:none" href="https://claude.ai/new" target="_blank" rel="noopener">Abrir o Claude</a></div>
        <label>Resposta do Claude<textarea rows="7" data-x="resp" placeholder='{"locadores": ...}'></textarea></label>
        <div class="lf-err" data-x="msg"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" data-x="cancelar">Cancelar</button><button type="button" class="p" data-x="usar">Usar resposta</button></div></div>`;
      const fim = () => { d.close(); };
      d.onclick = async ev => {
        const x = ev.target.dataset.x;
        if (x === 'copiar') {
          try { await navigator.clipboard.writeText(prompt); ev.target.textContent = 'Pedido copiado'; }
          catch { const t = document.createElement('textarea'); t.value = prompt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); ev.target.textContent = 'Pedido copiado'; }
        }
        if (x === 'cancelar') { fim(); falha({ code: 'cancelled' }); }
        if (x === 'usar') {
          const t = d.querySelector('[data-x=resp]').value.replace(/```(?:json)?/gi, '');
          const i = t.indexOf('{'), j = t.lastIndexOf('}');
          try { const r = JSON.parse(t.slice(i, j + 1)); fim(); ok(r); }
          catch { d.querySelector('[data-x=msg]').textContent = 'Não reconheci a resposta. Copie a resposta inteira do Claude (o bloco que começa com { e termina com }).'; }
        }
      };
      d.oncancel = () => falha({ code: 'cancelled' });
      d.showModal();
    });
  }
  const sample = {
    async limits() { return { images: { maxCount: 8 } }; },
    async json(prompt, opt = {}) {
      if (localStorage.getItem(MODO_IA) === 'meu') return pedirAoMeuClaude(prompt, !!(opt.images || []).length);
      const imagens = [];
      for (const b of opt.images || []) imagens.push(typeof b === 'string' ? b : await paraDataURL(b));
      try {
        const r = await req('/api/ia/json', { method: 'POST', body: JSON.stringify({ prompt, imagens }), signal: opt.signal });
        return r.resultado;
      } catch (e) {
        if (e.name === 'AbortError') throw { code: 'cancelled' };
        if (['rate_limited', 'ia_error', 'not_granted', 'invalid_json', 'empty_completion', 'prompt_too_large'].includes(e.code))
          return pedirAoMeuClaude(prompt, !!imagens.length, (['rate_limited', 'not_granted'].includes(e.code) && e.message ? e.message : 'A leitura automática não funcionou desta vez.') + ' Você pode ler com o seu Claude:');
        throw { code: e.code };
      }
    },
  };
  function mostrarAviso(msg) { const t = document.getElementById('toast'); if (t) { t.textContent = msg; t.classList.add('on'); setTimeout(() => t.classList.remove('on'), 6000); } }

  /* ---------- arquivos ---------- */
  const assets = {
    async upload(file) { const fd = new FormData(); fd.append('arquivo', file, file.name || 'arquivo'); return req('/api/arquivo', { method: 'POST', body: fd }); },
  };

  /* ---------- menu Conta ---------- */
  function botaoConta() {
    const top = document.querySelector('header .top');
    if (!top || document.getElementById('lf-conta-btn')) return;
    const b = document.createElement('button'); b.id = 'lf-conta-btn'; b.type = 'button'; b.textContent = 'Conta';
    b.onclick = abrirConta; top.appendChild(b);
  }
  async function abrirConta() {
    let d = document.getElementById('lf-dlg');
    if (!d) { d = document.createElement('dialog'); d.id = 'lf-dlg'; document.body.appendChild(d); }
    const adm = logado?.admin;
    const ia = await req('/api/ia').catch(() => ({}));
    const us = adm ? (await req('/api/usuarios').catch(() => ({ usuarios: [] }))).usuarios : [];
    d.innerHTML = `<div class="in">
      <div class="row" style="justify-content:space-between"><div><b>${esc(logado.nome)}</b><br><small>${esc(logado.email)}${adm ? ' · administrador' : ''}</small></div>
        <div class="row"><button type="button" data-a="sair">Sair</button><button type="button" data-a="fechar">Fechar</button></div></div>
      <section><h3>Trocar senha</h3><form class="row" data-f="senha"><label>Senha atual<input name="atual" type="password" required autocomplete="current-password"></label><label>Nova senha<input name="nova" type="password" minlength="8" required autocomplete="new-password"></label><button>Salvar</button></form></section>
      <section><h3>Leitura de PDF por IA</h3>
        <label>Neste computador, ler PDFs com<select data-x="modo"><option value="auto">Leitura automática (${ia.provedor === 'claude' ? 'Claude pela API' : 'IA grátis do Cloudflare'})</option><option value="meu" ${localStorage.getItem(MODO_IA) === 'meu' ? 'selected' : ''}>Meu Claude (copiar e colar no chat, usa sua assinatura)</option></select></label>
        <small>${ia.provedor === 'claude' ? `Usando o Claude (${esc(ia.modelo)}), chave terminada em ${esc(ia.chaveFinal)}. O custo é cobrado na conta da API da imobiliária.` : 'Usando a IA gratuita do Cloudflare (cota diária). Para usar o Claude, cole uma chave de API criada em console.anthropic.com.'}</small>
        ${adm ? `<form class="row" data-f="ia"><label>Chave do Claude (sk-ant-…)<input name="chave" type="password" autocomplete="off" placeholder="${ia.chaveFinal ? '•••• ' + esc(ia.chaveFinal) : ''}"></label><label>Modelo<input name="modelo" value="${esc(ia.modelo || '')}"></label><button>Salvar</button>${ia.chaveFinal ? '<button type="button" class="d" data-a="semchave">Remover chave</button>' : ''}</form>` : ''}
      </section>
      ${adm ? `<section><h3>Usuários</h3>
        <table><tbody>${us.map(x => `<tr><td>${esc(x.nome)}<br><small>${esc(x.email)}</small></td><td>${x.proprietario ? 'Proprietário: ' + esc(sync.docs.clientes.get(x.proprietario)?.nome || '?') : x.admin ? 'Administrador' : 'Usuário'}</td><td>${x.email === logado.email ? '' : `<button type="button" class="d" data-a="rmuser" data-e="${esc(x.email)}">Remover</button>`}</td></tr>`).join('')}</tbody></table>
        <form class="row" data-f="user"><label>Nome<input name="nome" required></label><label>E-mail<input name="email" type="email" required></label><label>Senha inicial<input name="senha" type="password" minlength="8" required autocomplete="new-password"></label><label>Tipo de acesso<select name="acesso"><option value="usuario">Usuário da imobiliária</option><option value="admin">Administrador</option><option value="prop">Proprietário (só consulta os imóveis dele)</option></select></label><label data-prop hidden>Proprietário<select name="proprietario"><option value="">Escolha…</option>${[...sync.docs.clientes.entries()].filter(([, c]) => c.tipo === 'proprietario').sort((a, b) => String(a[1].nome).localeCompare(b[1].nome)).map(([id, c]) => `<option value="${esc(id)}">${esc(c.nome)}</option>`).join('')}</select></label><button>Adicionar</button></form>
        <small>O proprietário entra com o e-mail e a senha que você criar aqui e vê só os aluguéis, repasses e despesas dos imóveis dele. Ele não consegue alterar nada.</small></section>
      <section><h3>Backup</h3><small>Baixe todos os dados em JSON ou importe um backup (por exemplo, o exportado da versão antiga).</small>
        <div class="row"><button type="button" data-a="backup">Baixar backup</button><label class="btn" style="display:inline-flex;align-items:center;color:var(--ink);font-size:15px">Importar backup<input type="file" accept=".json,application/json" data-a="importar" hidden></label></div></section>
      <section><h3>Índices</h3><small>IGP-M, IPCA e INPC são atualizados sozinhos nos dias 2 e 12.</small><div class="row"><button type="button" data-a="indices">Atualizar agora</button></div></section>` : ''}
      <div class="lf-err" role="status"></div></div>`;
    const msg = t => { d.querySelector('.lf-err').textContent = t; };
    d.onclick = async ev => {
      const a = ev.target.closest('[data-a]')?.dataset.a; if (!a || a === 'importar') return;
      try {
        if (a === 'fechar') d.close();
        if (a === 'sair') { await req('/api/logout', { method: 'POST' }); location.reload(); }
        if (a === 'semchave') { await req('/api/ia', { method: 'POST', body: JSON.stringify({ remover: true }) }); abrirConta(); }
        if (a === 'rmuser') { if (confirm('Remover o acesso de ' + ev.target.dataset.e + '?')) { await req('/api/usuarios/' + encodeURIComponent(ev.target.dataset.e), { method: 'DELETE' }); abrirConta(); } }
        if (a === 'indices') { msg('Atualizando…'); const r = await atualizarIndices(); msg('Últimos meses: ' + Object.entries(r).map(([k, v]) => k + ' ' + v).join(' · ')); }
        if (a === 'backup') {
          const colecoes = Object.fromEntries(COLS.map(c => [c, [...sync.docs[c].entries()].map(([id, x]) => ({ id, ...x }))]));
          downloads.save({ filename: 'locafacil-backup-' + new Date().toISOString().slice(0, 10) + '.json', data: new Blob([JSON.stringify({ app: 'LocaFácil', exportado: new Date().toISOString(), colecoes }, null, 1)], { type: 'application/json' }) });
        }
      } catch (e) { msg(e.message); }
    };
    d.onchange = async ev => {
      if (ev.target.name === 'acesso') { const pr = d.querySelector('[data-prop]'); pr.hidden = ev.target.value !== 'prop'; pr.querySelector('select').required = !pr.hidden; return; }
      if (ev.target.dataset.x === 'modo') { localStorage.setItem(MODO_IA, ev.target.value); msg('Preferência salva neste computador.'); return; }
      if (ev.target.dataset.a !== 'importar' || !ev.target.files[0]) return;
      try {
        const j = JSON.parse(await ev.target.files[0].text());
        const colecoes = j.colecoes || j;
        const n = Object.values(colecoes).reduce((s, l) => s + (Array.isArray(l) ? l.length : 0), 0);
        if (!confirm(`Importar ${n} registros? Registros com o mesmo código serão substituídos.`)) return;
        msg('Importando…'); const r = await req('/api/importar', { method: 'POST', body: JSON.stringify({ colecoes }) });
        await sync.puxar(true); msg(r.importados + ' registros importados.');
      } catch (e) { msg('Não foi possível importar: ' + e.message); }
    };
    d.onsubmit = async ev => {
      ev.preventDefault(); const f = ev.target; const v = Object.fromEntries(new FormData(f));
      try {
        if (f.dataset.f === 'senha') { await req('/api/senha', { method: 'POST', body: JSON.stringify(v) }); f.reset(); msg('Senha alterada.'); }
        if (f.dataset.f === 'ia') { await req('/api/ia', { method: 'POST', body: JSON.stringify({ chave: v.chave || undefined, modelo: v.modelo }) }); abrirConta(); }
        if (f.dataset.f === 'user') { await req('/api/usuarios', { method: 'POST', body: JSON.stringify({ nome: v.nome, email: v.email, senha: v.senha, admin: v.acesso === 'admin', proprietario: v.acesso === 'prop' ? v.proprietario : null }) }); abrirConta(); }
      } catch (e) { msg(e.message); }
    };
    if (!d.open) d.showModal();
  }

  /* ---------- interface usada pelo app ---------- */
  window.claude = {
    async use(nome) {
      if (nome === 'db') { await esperarLogin(); return db; }
      if (nome === 'downloads') return downloads;
      if (nome === 'sample') return sample;
      if (nome === 'assets') return assets;
      throw { code: 'not_granted' };
    },
  };
  // Aviso de nova versão publicada (confere a cada 5 minutos)
  (() => {
    const assinatura = async () => { const t = await (await fetch('/index.html', { cache: 'no-store' })).text(); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return h; };
    let inicial = null;
    assinatura().then(h => { inicial = h; }).catch(() => { });
    setInterval(async () => {
      if (inicial == null || document.getElementById('lf-nova')) return;
      try {
        if (await assinatura() !== inicial) {
          const b = document.createElement('div'); b.id = 'lf-nova';
          b.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:60;background:var(--acc);color:light-dark(#fff,#08101f);padding:10px 14px;border-radius:10px;display:flex;gap:12px;align-items:center;font-size:15px;box-shadow:0 4px 16px #0004';
          b.innerHTML = 'Há uma versão nova do LocaFácil. <button type="button" class="p" style="min-height:36px;background:var(--gold);border-color:var(--gold);color:#0b2a55">Atualizar</button>';
          b.querySelector('button').onclick = () => location.reload();
          document.body.appendChild(b);
        }
      } catch { }
    }, 5 * 60 * 1000);
  })();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mostrarLogin); else mostrarLogin();
})();
