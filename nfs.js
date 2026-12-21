/* DGX · Finanças DGX · Notas Fiscais emitidas
 * Sobe o PDF (bucket privado), lê os dados, o usuário confirma e a nota vira (ou se vincula a)
 * um lançamento de receita: DRE pela competência, caixa só quando marcada como recebida.
 * Tabela e bucket em sql/11_notas_fiscais.sql.
 */
(function () {
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/';
  const BUCKET = 'dgx-nfs';
  let el, ctx, nfs = null, erro = '', fila = [], atual = null, ocupado = false;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const reais = v => 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const br = d => d ? d.split('-').reverse().join('/') : '';
  const mesAno = d => d.slice(5, 7) + '/' + d.slice(0, 4);
  const hoje = () => { const h = new Date(); return new Date(h - h.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const simples = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

  /* ── Leitura do PDF ── */
  // itens: [{s, x, y}] de todas as páginas, com y crescendo para baixo.
  async function itensDoPdf(file) {
    const pdfjs = await import(PDFJS + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
    const tarefa = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
    const doc = await tarefa.promise, out = [];
    for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
      const pag = await doc.getPage(p), alt = pag.getViewport({ scale: 1 }).height;
      (await pag.getTextContent()).items.forEach(i => {
        if (i.str.trim()) out.push({ s: i.str.trim(), x: i.transform[4], y: (p - 1) * 1000 + alt - i.transform[5] });
      });
    }
    await tarefa.destroy();
    return out;
  }

  // Valor de um campo: na mesma linha do rótulo (após ':') ou logo abaixo, na mesma coluna.
  function campo(itens, re, depoisDeY = -1) {
    const r = itens.find(i => i.y > depoisDeY && re.test(simples(i.s)));
    if (!r) return '';
    const mesma = r.s.split(':').slice(1).join(':').trim();
    if (mesma) return mesma;
    const baixo = itens.filter(i => i.y > r.y + 2 && i.y < r.y + 26 && i.x > r.x - 6 && i.x < r.x + 100)
      .sort((a, b) => a.y - b.y || a.x - b.x)[0];
    if (baixo) return baixo.s;
    const lado = itens.filter(i => Math.abs(i.y - r.y) < 3 && i.x > r.x + 5).sort((a, b) => a.x - b.x)[0];
    return lado ? lado.s : '';
  }

  function valorBR(t) {
    const m = String(t).match(/\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}/);
    return m ? Number(m[0].replace(/\./g, '').replace(',', '.')) : null;
  }
  function dataISO(t) {
    const m = String(t).match(/(\d{2})[\/-](\d{2})[\/-](\d{4})/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
    const c = String(t).match(/(?:^|\s)(\d{2})\/(\d{4})/);
    return c ? `${c[2]}-${c[1]}-01` : '';
  }

  // Extrai o que conseguir; o que faltar o usuário preenche na conferência.
  function lerNota(itens) {
    const ordem = [...itens].sort((a, b) => a.y - b.y || a.x - b.x);
    const texto = ordem.map(i => i.s).join(' ');
    const tom = ordem.find(i => /^tomador/.test(simples(i.s)));
    const cliente = tom ? campo(ordem, /^(nome ?\/ ?nome empresarial|nome ?\/ ?razao social|razao social|nome empresarial)/, tom.y) : '';
    const numero = (campo(ordem, /^numero da (nfs-?e|nota)/) || (texto.match(/(?:NFS-?e|Nota)\s*(?:n[ºo°.]+|n[uú]mero)\s*:?\s*(\d+)/i) || [])[1] || '').replace(/\D/g, '');
    const emissao = dataISO(campo(ordem, /(data e hora|data) (da|de) emissao/));
    // O mês citado na descrição ("ref. competência Maio/2026") vale mais que o campo, que o e-GISS às vezes preenche com a data de emissão.
    const MES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
    const dm = simples(texto).match(/competencia (janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro) ?\/ ?(\d{4})/);
    const comp = dm ? `${dm[2]}-${String(MES.indexOf(dm[1]) + 1).padStart(2, '0')}-01` : dataISO(campo(ordem, /^(data de )?competencia/)) || emissao;
    const valor = valorBR(campo(ordem, /^valor da operacao/)) || valorBR(campo(ordem, /^valor (do servico|dos servicos|total (do|dos) servico|total da nota)/)) ||
      valorBR(campo(ordem, /^valor liquido/)) ||
      valorBR((texto.match(/valor\s+(?:total|do servi[cç]o|dos servi[cç]os|l[ií]quido)[^\d]{0,40}(\d[\d.]*,\d{2})/i) || [])[1] || '');
    const chave = (texto.match(/(?<!\d)\d{50}(?!\d)/) || [''])[0];
    return { numero, cliente, emissao, competencia: comp ? comp.slice(0, 7) : '', valor, chave };
  }

  // Linha de receita: repete a de uma nota anterior do mesmo cliente; senão, pelo nome.
  function codigoDe(cliente) {
    const c = simples(cliente), anterior = (nfs || []).find(n => simples(n.cliente) === c);
    if (anterior) return anterior.codigo;
    if (/fnyx|\bblu\b/.test(c)) return 'rec_fnyx';
    if (/hawks|hauks|minas falcao/.test(c)) return 'rec_hawks';
    return '';
  }

  // Receitas já lançadas, com mesma linha e valor e ainda sem nota: candidatas a vínculo.
  function candidatos(codigo, valor) {
    const usados = new Set((nfs || []).map(n => n.lancamento_id));
    return ctx.lanc().filter(l => l.codigo === codigo && Math.abs(Number(l.valor) - valor) < 0.005 && !usados.has(l.id))
      .sort((a, b) => a.competencia.localeCompare(b.competencia));
  }

  /* ── Tela ── */
  function opcoesVinculo() {
    const d = atual.dados;
    const cands = d.codigo && d.valor ? candidatos(d.codigo, d.valor) : [];
    if (d.vinculo === undefined || (d.vinculo && !cands.some(l => l.id === d.vinculo))) {
      const exato = cands.find(l => l.competencia.slice(0, 7) === d.competencia);
      d.vinculo = exato ? exato.id : 0;
    }
    return `<option value="0"${d.vinculo ? '' : ' selected'}>Criar receita nova, a receber</option>` + cands.map(l => `<option value="${l.id}"${d.vinculo === l.id ? ' selected' : ''}>Vincular à receita já lançada: competência ${mesAno(l.competencia)}, ${l.data_caixa ? 'recebida em ' + br(l.data_caixa) : 'a receber'}</option>`).join('');
  }

  function formulario() {
    const d = atual.dados;
    return `<h2 class="fn-h">Confira a nota</h2>
      <p class="fn-nota">${esc(atual.file.name)}${fila.length ? ` · mais ${fila.length} na fila` : ''}${atual.aviso ? ' · ' + esc(atual.aviso) : ''}</p>
      <div class="fn-form" id="fn-nf-form">
        <label>Número da nota<input data-nf="numero" value="${esc(d.numero)}"></label>
        <label>Valor (R$)<input data-nf="valor" inputmode="decimal" value="${d.valor ? d.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : ''}"></label>
        <label>Emissão<input data-nf="emissao" type="date" value="${esc(d.emissao)}"></label>
        <label>Competência<input data-nf="competencia" type="month" value="${esc(d.competencia)}"></label>
        <label class="wide">Cliente<input data-nf="cliente" value="${esc(d.cliente)}"></label>
        <label>Linha da receita<select data-nf="codigo"><option value="">Escolha…</option>${ctx.receitas.map(c => `<option value="${c}"${d.codigo === c ? ' selected' : ''}>${esc(ctx.nome(c, +(d.competencia || hoje()).slice(0, 4)))}</option>`).join('')}</select></label>
        <label class="wide">No DRE e no caixa<select data-nf="vinculo">${opcoesVinculo()}</select></label>
        <div class="wide fn-acoes"><button type="button" class="primary" data-nfok${ocupado ? ' disabled' : ''}>${ocupado ? 'Salvando…' : 'Confirmar'}</button><button type="button" data-nfpular${ocupado ? ' disabled' : ''}>Descartar</button></div>
      </div>`;
  }

  function lista() {
    if (!nfs.length) return '<p class="fn-nota">Nenhuma nota enviada ainda.</p>';
    const porId = new Map(ctx.lanc().map(l => [l.id, l]));
    let receb = 0, aberto = 0;
    const li = nfs.map(n => {
      const l = porId.get(n.lancamento_id);
      let sit, acao = '';
      if (!l) { sit = '<b class="nf-pend">Fora do DRE</b> (a receita foi excluída)'; acao = `<button type="button" data-nflancar="${n.id}">Lançar receita</button>`; }
      else if (l.data_caixa) { receb += +n.valor; sit = `<b class="nf-ok">Recebida em ${br(l.data_caixa)}</b>`; acao = `<button type="button" data-nfdesfaz="${n.id}">Desfazer</button>`; }
      else { aberto += +n.valor; sit = '<b class="nf-pend">A receber</b>'; acao = `<input type="date" aria-label="Data do recebimento" data-nfdata="${n.id}" value="${hoje()}"><button type="button" class="primary" data-nfreceb="${n.id}">Recebida</button>`; }
      return `<li><div><strong>NF ${esc(n.numero)} · ${esc(n.cliente)}</strong> · ${reais(n.valor)}<span>Competência ${mesAno(n.competencia)}${n.emissao ? ' · emitida em ' + br(n.emissao) : ''} · ${sit}</span></div>${acao}<button type="button" data-nfpdf="${n.id}">PDF</button><button type="button" data-nfdel="${n.id}">Excluir</button></li>`;
    }).join('');
    return `<p class="fn-nota">${nfs.length} nota(s) · recebido ${reais(receb)} · a receber ${reais(aberto)}</p><ul class="fn-lista">${li}</ul>`;
  }

  function desenha() {
    if (!el || !el.isConnected) return;
    if (erro) { el.innerHTML = `<p class="fn-nota">Erro ao carregar as notas: ${esc(erro)}</p>`; return; }
    if (!nfs) { el.innerHTML = '<p class="fn-nota">Carregando…</p>'; return; }
    el.innerHTML = (atual ? formulario() : `<label class="fn-up">Enviar nota fiscal (PDF)<input type="file" accept="application/pdf,.pdf" multiple data-nfarq></label>${ocupado ? '<p class="fn-nota">Lendo…</p>' : ''}`) +
      '<h2 class="fn-h">Notas enviadas</h2>' + lista();
  }

  /* ── Dados ── */
  // Faturamento da página inicial = soma das notas do mês de competência mais recente.
  function sincronizaCom(lista) {
    if (!lista || !lista.length || typeof window.dgxSetFaturamento !== 'function') return;
    const ref = lista.reduce((m, n) => n.competencia > m ? n.competencia : m, '');
    const valor = Math.round(lista.filter(n => n.competencia === ref).reduce((s, n) => s + Number(n.valor), 0) * 100) / 100;
    window.dgxSetFaturamento(valor, ref.slice(0, 7));
  }
  async function sincroniza() {
    try { const { data, error } = await sb.from('dgx_nfs').select('competencia,valor'); if (!error) sincronizaCom(data); } catch (e) { /* o card continua como estava */ }
  }

  async function carrega() {
    const { data, error } = await sb.from('dgx_nfs').select('*').order('competencia', { ascending: false }).order('id', { ascending: false });
    erro = error ? error.message : '';
    if (!error) { nfs = data; sincronizaCom(data); }
    desenha();
  }

  async function proxima() {
    atual = null;
    const file = fila.shift();
    if (!file) return desenha();
    ocupado = true; desenha();
    let dados = { numero: '', cliente: '', emissao: '', competencia: '', valor: null, chave: '' }, aviso = '';
    try {
      dados = lerNota(await itensDoPdf(file));
      if (!dados.numero || !dados.valor || !dados.cliente) aviso = 'preencha os campos que não consegui ler';
    } catch (e) { aviso = 'não consegui ler o PDF, preencha à mão'; }
    dados.codigo = codigoDe(dados.cliente);
    atual = { file, dados, aviso };
    ocupado = false; desenha();
  }

  async function criaReceita(n) {
    const { data, error } = await sb.from('dgx_lancamentos')
      .insert({ codigo: n.codigo, valor: n.valor, competencia: n.competencia, data_caixa: null, descricao: `NF ${n.numero} · ${n.cliente}` })
      .select().single();
    if (error) throw error;
    return data.id;
  }

  async function confirma() {
    const d = atual.dados;
    if (!d.numero.trim() || !d.cliente.trim() || !d.codigo || !d.competencia || !(d.valor > 0))
      return alert('Preencha número, valor, competência, cliente e linha da receita.');
    const competencia = d.competencia + '-01';
    if (nfs.some(n => (d.chave && n.chave === d.chave) || (n.numero === d.numero.trim() && n.competencia === competencia && Math.abs(n.valor - d.valor) < 0.005)))
      return alert('Essa nota já foi enviada.');
    ocupado = true; desenha();
    const arquivo = `${d.competencia}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    let subiu = false, novo = null;
    try {
      const up = await sb.storage.from(BUCKET).upload(arquivo, atual.file, { contentType: 'application/pdf' });
      if (up.error) throw up.error;
      subiu = true;
      const nota = { numero: d.numero.trim(), cliente: d.cliente.trim(), codigo: d.codigo, emissao: d.emissao || null, competencia, valor: d.valor, chave: d.chave || null, arquivo };
      let lancamento_id = d.vinculo;
      if (!lancamento_id) lancamento_id = novo = await criaReceita(nota);
      const { error } = await sb.from('dgx_nfs').insert({ ...nota, lancamento_id, criou_lancamento: !!novo });
      if (error) throw error;
    } catch (e) {
      // Não deixa receita nem arquivo órfãos.
      if (novo) await sb.from('dgx_lancamentos').delete().eq('id', novo);
      if (subiu) await sb.storage.from(BUCKET).remove([arquivo]);
      ocupado = false; desenha();
      return alert('Não foi possível salvar: ' + e.message);
    }
    ocupado = false; atual = null;
    await ctx.recarrega();
    await carrega();
    proxima();
  }

  async function recebimento(n, data_caixa) {
    const { error } = await sb.from('dgx_lancamentos').update({ data_caixa }).eq('id', n.lancamento_id);
    if (error) return alert('Não foi possível salvar: ' + error.message);
    await ctx.recarrega();
  }

  async function clique(ev) {
    const b = ev.target.closest('button');
    if (!b) return;
    const d = b.dataset, de = k => nfs.find(n => n.id === +d[k]);
    if ('nfok' in d) return confirma();
    if ('nfpular' in d) return proxima();
    if (d.nfpdf) {
      const janela = window.open('', '_blank');   // aberta antes do await para o celular não bloquear
      const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(de('nfpdf').arquivo, 120);
      if (error) { if (janela) janela.close(); return alert('Não foi possível abrir: ' + error.message); }
      if (janela) janela.location = data.signedUrl; else location.href = data.signedUrl;
      return;
    }
    if (d.nfreceb) {
      const data = el.querySelector(`[data-nfdata="${d.nfreceb}"]`).value;
      if (!data) return alert('Informe a data do recebimento.');
      return recebimento(de('nfreceb'), data);
    }
    if (d.nfdesfaz) return confirm('Voltar esta nota para "a receber"?') && recebimento(de('nfdesfaz'), null);
    if (d.nflancar) {
      const n = de('nflancar');
      try {
        const id = await criaReceita(n);
        const { error } = await sb.from('dgx_nfs').update({ lancamento_id: id, criou_lancamento: true }).eq('id', n.id);
        if (error) throw error;
      } catch (e) { return alert('Não foi possível lançar: ' + e.message); }
      await ctx.recarrega(); return carrega();
    }
    if (d.nfdel) {
      const n = de('nfdel'), apaga = n.criou_lancamento && n.lancamento_id;
      if (!confirm(`Excluir a NF ${n.numero} e o PDF?` + (apaga ? ' A receita criada por ela também sai do DRE e do caixa.' : ' A receita já lançada continua no DRE.'))) return;
      const { error } = await sb.from('dgx_nfs').delete().eq('id', n.id);
      if (error) return alert('Não foi possível excluir: ' + error.message);
      await sb.storage.from(BUCKET).remove([n.arquivo]);
      if (apaga) await sb.from('dgx_lancamentos').delete().eq('id', n.lancamento_id);
      await ctx.recarrega(); return carrega();
    }
  }

  function mudou(ev) {
    const t = ev.target;
    if ('nfarq' in t.dataset) { fila = [...t.files]; return proxima(); }
    const k = t.dataset.nf;
    if (!k || !atual) return;
    const d = atual.dados;
    if (k === 'valor') d.valor = valorBR(t.value) || Number(t.value.replace(',', '.')) || null;
    else if (k === 'vinculo') d.vinculo = +t.value;
    else d[k] = t.value;
    if (k === 'cliente' && !d.codigo) d.codigo = codigoDe(d.cliente);
    // Atualiza só o que depende do campo, para não tirar o foco de quem está digitando.
    if (['valor', 'codigo', 'competencia', 'cliente'].includes(k)) {
      d.vinculo = undefined;
      el.querySelector('[data-nf="codigo"]').value = d.codigo;
      el.querySelector('[data-nf="vinculo"]').innerHTML = opcoesVinculo();
    }
  }

  window.dgxNfs = {
    // Encaixa a tela em `alvo`; contexto: { lanc(), nome(), receitas, recarrega() }.
    render(alvo, contexto) {
      ctx = contexto;
      if (el !== alvo) {
        el = alvo;
        // Os eventos ficam aqui e não sobem para os da tela de Finanças.
        el.addEventListener('click', ev => { ev.stopPropagation(); clique(ev); });
        el.addEventListener('change', ev => { ev.stopPropagation(); mudou(ev); });
      }
      desenha();
      if (!nfs && !ocupado) carrega();
    },
    recarrega: () => { nfs = null; },
    lerNota,
    sincroniza,
  };
})();
