/* DGX · Área Pessoal · Finanças DGX (DRE, Fluxo de Caixa e Orçamento)
 * Depende do cliente Supabase `sb` de personal.html e das tabelas de sql/10_financas_dgx.sql.
 * Uso: window.renderFinancas(containerEl)
 */
(function () {
  const MESES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  const ANO_ORC = 2027;
  const RECEITAS = ['rec_hawks','rec_fnyx','rec_outros'];
  const DESPESAS = [
    ['prolabore','Pró-labore (líquido)'], ['inss','INSS'], ['contador','Contador'], ['ferramentas','Ferramentas e assinaturas'],
    ['deslocamento','Deslocamento e viagens'], ['marketing','Marketing'], ['tarifas','Tarifas bancárias'], ['outras','Outras despesas'],
  ];
  const nome = (c, ano) => ({
    rec_hawks: ano >= 2027 ? 'Hauks' : 'Hawks', rec_fnyx: ano >= 2027 ? 'BLU' : 'Fnyx', rec_outros: 'Outros',
    simples: 'Simples Nacional', aporte: 'Aporte do sócio', distribuicao: 'Distribuição de lucros',
  }[c] || (DESPESAS.find(d => d[0] === c) || [c, c])[1]);

  /* ── Cálculos ── */
  const zeros = () => Array(12).fill(0);
  const soma = (...l) => zeros().map((_, i) => l.reduce((s, a) => s + a[i], 0));
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const total = a => a.reduce((s, v) => s + v, 0);
  const cent = v => Math.round(v * 100) / 100;

  // Soma lançamentos por código e mês, usando competência (DRE) ou data de caixa (fluxo).
  function agrega(lanc, campo, ano) {
    const m = {};
    [...RECEITAS, 'simples', ...DESPESAS.map(d => d[0]), 'aporte', 'distribuicao'].forEach(c => m[c] = zeros());
    lanc.forEach(l => {
      const d = l[campo];
      if (!d || +d.slice(0, 4) !== ano || !m[l.codigo]) return;
      m[l.codigo][+d.slice(5, 7) - 1] += Number(l.valor);
    });
    return m;
  }

  // Orçamento: o cenário 2 herda o 1 em toda célula que não foi editada.
  function orcado(orc, cenario, aliquota) {
    const m = {};
    [...RECEITAS, ...DESPESAS.map(d => d[0]), 'distribuicao'].forEach(c => {
      m[c] = zeros().map((_, i) => {
        const k = c + '|' + (i + 1);
        if (cenario === 2 && orc[2][k] != null) return orc[2][k];
        return orc[1][k] != null ? orc[1][k] : 0;
      });
    });
    m.simples = soma(...RECEITAS.map(c => m[c])).map(v => cent(v * aliquota / 100));
    return m;
  }

  function dre(m) {
    const bruta = soma(...RECEITAS.map(c => m[c]));
    const liquida = sub(bruta, m.simples);
    const despesas = soma(...DESPESAS.map(d => m[d[0]]));
    return { bruta, liquida, despesas, resultado: sub(liquida, despesas) };
  }

  function fluxo(m, saldoAbertura, simplesPago) {
    const entradas = soma(...RECEITAS.map(c => m[c]), m.aporte || zeros());
    const imposto = simplesPago || m.simples;
    const saidas = soma(imposto, ...DESPESAS.map(d => m[d[0]]), m.distribuicao);
    const geracao = sub(entradas, saidas);
    const inicial = zeros(), final = zeros();
    let s = saldoAbertura;
    geracao.forEach((g, i) => { inicial[i] = s; s += g; final[i] = s; });
    return { entradas, imposto, saidas, geracao, inicial, final };
  }

  /* ── Estado ── */
  let root, lanc = [], orc = { 1: {}, 2: {} }, par = {}, aba = 'dre', subaba = 'o1', cenFluxo = 1, ano = 2026, editId = null, notas = '';
  const fechado = {};   // grupos recolhidos: rec, desp
  const aliquota = () => par.aliquota != null ? par.aliquota : 6;

  // Saldo de abertura do realizado: parâmetro de 01/01/2026 + movimentos dos anos anteriores.
  function saldoReal(a) {
    let s = par.saldo_2026 || 0;
    for (let y = 2026; y < a; y++) s = fluxo(agrega(lanc, 'data_caixa', y), s).final[11];
    return s;
  }
  // Fluxo orçado: a nota sai no fim do mês do serviço; recebimento e Simples caem no mês seguinte.
  // Janeiro usa o dezembro anterior realizado; sem lançamento, repete o valor de janeiro.
  function fluxoOrcado(cen) {
    const m = orcado(orc, cen, aliquota());
    const real = agrega(lanc, 'competencia', ANO_ORC - 1);
    const caixa = { ...m };
    RECEITAS.forEach(c => caixa[c] = [real[c][11] || m[c][0], ...m[c].slice(0, 11)]);
    const dez = cent(RECEITAS.reduce((s, c) => s + caixa[c][0], 0) * aliquota() / 100);
    const pago = [dez, ...m.simples.slice(0, 11)];
    const abertura = par.saldo_orc_2027 != null ? par.saldo_orc_2027 : saldoReal(ANO_ORC);
    return { m: caixa, f: fluxo(caixa, abertura, pago) };
  }

  /* ── Formatação ── */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = v => Math.abs(v) < 0.005 ? '–' : v.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  const dec = v => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  function parseBR(t) {
    let s = String(t).replace(/[R$\s]/g, '');
    if (s === '' || s === '–' || s === '-') return 0;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    const n = Number(s);
    return isFinite(n) ? cent(n) : NaN;
  }

  /* ── Tabelas ── */
  function linha(rotulo, vals, o = {}) {
    const cls = [o.cls || '', o.indent ? 'ind' : ''].join(' ');
    const tds = vals.map((v, i) => {
      if (o.edit) {
        const alt = o.cen === 2 && orc[2][o.edit + '|' + (i + 1)] != null;
        return `<td><input class="fn-cel${alt ? ' alt' : ''}" inputmode="decimal" data-c="${o.edit}" data-m="${i + 1}" data-cen="${o.cen}" value="${v ? dec(v) : ''}" placeholder="–" aria-label="${esc(rotulo)} ${MESES[i]}"></td>`;
      }
      return `<td class="${v < -0.004 ? 'neg' : ''}">${o.pct ? (v == null ? '–' : v.toFixed(0) + '%') : num(v)}</td>`;
    }).join('');
    const t = o.total !== undefined ? o.total : total(vals);
    const tt = o.pct ? (t == null ? '–' : t.toFixed(0) + '%') : num(t);
    const th = o.grupo
      ? `<button type="button" class="fn-grp" data-grupo="${o.grupo}" aria-expanded="${!fechado[o.grupo]}"><span aria-hidden="true">${fechado[o.grupo] ? '▸' : '▾'}</span> ${esc(rotulo)}</button>`
      : esc(rotulo);
    return `<tr class="${cls}"><th scope="row">${th}</th>${tds}<td class="tot${t < -0.004 ? ' neg' : ''}">${tt}</td></tr>`;
  }
  // Linhas-filhas de um grupo: somem quando ele está recolhido.
  const filhas = (grupo, html) => fechado[grupo] ? '' : html;
  const tabela = corpo => `<div class="fn-scroll"><table class="fn-t"><thead><tr><th></th>${MESES.map(m => `<th>${m}</th>`).join('')}<th>Total</th></tr></thead><tbody>${corpo}</tbody></table></div>`;

  function tabelaDre(m, a, cen, retiradas) {
    const d = dre(m);
    const ed = c => cen ? { indent: true, edit: c, cen } : { indent: true };
    const margem = d.bruta.map((b, i) => b ? d.resultado[i] / b * 100 : null);
    const tb = total(d.bruta);
    return tabela(
      linha('Receita bruta', d.bruta, { cls: 'grp', grupo: 'rec' }) +
      filhas('rec', RECEITAS.map(c => linha(nome(c, a), m[c], ed(c))).join('')) +
      linha(`(−) ${nome('simples')}`, m.simples) +
      linha('Receita líquida', d.liquida, { cls: 'grp' }) +
      linha('(−) Despesas', d.despesas, { cls: 'grp', grupo: 'desp' }) +
      filhas('desp', DESPESAS.map(x => linha(x[1], m[x[0]], ed(x[0]))).join('')) +
      linha('Resultado', d.resultado, { cls: 'res' }) +
      linha('Margem', margem, { pct: true, total: tb ? total(d.resultado) / tb * 100 : null }) +
      // Informativa: não altera o resultado; é a mesma retirada que sai no fluxo de caixa.
      linha('Retiradas (lucros)', retiradas || m.distribuicao, cen ? { cls: 'ret', edit: 'distribuicao', cen } : { cls: 'ret' }));
  }

  function tabelaFluxo(m, f, a, cen) {
    return tabela(
      linha('Saldo inicial', f.inicial, { cls: 'grp', total: f.inicial[0] }) +
      linha('Entradas', f.entradas, { cls: 'grp', grupo: 'rec' }) +
      filhas('rec', RECEITAS.map(c => linha(nome(c, a), m[c], { indent: true })).join('') +
        (m.aporte ? linha(nome('aporte'), m.aporte, { indent: true }) : '')) +
      linha('(−) Saídas', f.saidas, { cls: 'grp', grupo: 'desp' }) +
      filhas('desp', linha(nome('simples'), f.imposto, { indent: true }) +
        DESPESAS.map(x => linha(x[1], m[x[0]], { indent: true })).join('') +
        linha(nome('distribuicao'), m.distribuicao, cen ? { indent: true, edit: 'distribuicao', cen } : { indent: true })) +
      linha('Geração de caixa', f.geracao, { cls: 'grp' }) +
      linha('Saldo final', f.final, { cls: 'res', total: f.final[11] }));
  }

  /* ── Gráficos (SVG, um eixo só) ── */
  const curto = v => Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : num(v).replace('–', '0');
  const reais = v => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // barras: [{nome, cor, vals}]  linhas: [{nome, cor, vals}]
  function grafico(titulo, barras, linhas) {
    const W = Math.max(300, Math.min((root.clientWidth || 700) - 2, 1100)), H = 230, L = 52, R = 14, T = 22, B = 24;
    const todos = [0, ...[...barras, ...linhas].flatMap(x => x.vals)];
    const bruto = (Math.max(...todos) - Math.min(...todos)) / 4 || 250;
    const base = Math.pow(10, Math.floor(Math.log10(bruto)));
    const passo = [1, 2, 2.5, 5, 10].map(f => f * base).find(v => v >= bruto);
    const min = Math.floor(Math.min(...todos) / passo) * passo;
    const max = Math.max(Math.ceil(Math.max(...todos) / passo) * passo, min + passo);
    const col = (W - L - R) / 12, x = i => L + col * (i + .5), y = v => T + (max - v) / (max - min) * (H - T - B);
    let g = '';
    for (let v = min; v <= max + passo / 2; v += passo) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="${Math.abs(v) < .01 ? 'zero' : 'grade'}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${curto(v)}</text>`;
    MESES.forEach((m, i) => g += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${W < 500 ? m[0] : m}</text>`);
    const bw = Math.min(16, (col - 6) / (barras.length || 1));
    barras.forEach((b, k) => b.vals.forEach((v, i) => {
      if (Math.abs(v) < .005) return;
      const bx = x(i) - (bw * barras.length + 2 * (barras.length - 1)) / 2 + k * (bw + 2);
      const h = Math.abs(y(v) - y(0)), r = Math.min(4, h, bw / 2);
      g += `<path fill="${b.cor}" d="M${bx},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>`;
    }));
    linhas.forEach(l => {
      g += `<polyline fill="none" stroke="${l.cor}" stroke-width="2" points="${l.vals.map((v, i) => x(i) + ',' + y(v)).join(' ')}"/>`;
      l.vals.forEach((v, i) => g += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${l.cor}" stroke="var(--bg2)" stroke-width="2"/>`);
      g += `<text class="rot" x="${W - R}" y="${y(l.vals[11]) - 9}" text-anchor="end">${curto(l.vals[11])}</text>`;
    });
    const series = [...barras, ...linhas];
    MESES.forEach((m, i) => g += `<rect class="alvo" x="${L + col * i}" y="${T}" width="${col}" height="${H - T - B}" data-dica="${esc(m + ' · ' + series.map(s => s.nome + ': ' + reais(s.vals[i])).join(' · '))}"><title>${esc(m + '\n' + series.map(s => s.nome + ': ' + reais(s.vals[i])).join('\n'))}</title></rect>`);
    return `<figure class="fn-graf"><figcaption>${titulo}</figcaption>${series.length > 1 ? `<div class="fn-leg">${series.map(s => `<span><i style="background:${s.cor}"></i>${s.nome}</span>`).join('')}</div>` : ''}<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${titulo}">${g}</svg><div class="fn-dica" role="status">Toque em um mês para ver os valores.</div></figure>`;
  }
  const grafResultado = m => grafico('Resultado por mês', [], [{ nome: 'Resultado', cor: '#3987e5', vals: dre(m).resultado }]);
  const grafCaixa = f => grafico('Caixa: entradas, saídas e saldo', [{ nome: 'Entradas', cor: '#3987e5', vals: f.entradas }, { nome: 'Saídas', cor: '#d95926', vals: f.saidas }], [{ nome: 'Saldo', cor: '#199e70', vals: f.final }]);

  /* ── Telas ── */
  const botoes = (attr, lista, ativo) => lista.map(([id, r]) => `<button type="button" data-${attr}="${id}" class="${String(ativo) === String(id) ? 'on' : ''}">${r}</button>`).join('');
  const campo = (chave, rotulo, valor, dica) => `<label class="fn-par">${rotulo}<input data-par="${chave}" inputmode="decimal" value="${valor == null ? '' : dec(valor)}" placeholder="${dica || '0'}"></label>`;

  function blocoLancamentos() {
    const doAno = lanc.filter(l => l.competencia.slice(0, 4) == ano || (l.data_caixa || '').slice(0, 4) == ano)
      .sort((a, b) => b.competencia.localeCompare(a.competencia) || b.id - a.id);
    const e = lanc.find(l => l.id === editId);
    const hoje = new Date(), iso = new Date(hoje - hoje.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const cats = [...RECEITAS, 'simples', ...DESPESAS.map(d => d[0]), 'aporte', 'distribuicao'];
    const br = d => d ? d.split('-').reverse().join('/') : 'em aberto';
    return `
      <h2 class="fn-h">${e ? 'Editar lançamento' : 'Novo lançamento'}</h2>
      <form class="fn-form" id="fn-form">
        <label>Categoria<select name="codigo">${cats.map(c => `<option value="${c}"${e && e.codigo === c ? ' selected' : ''}>${esc(nome(c, ano))}</option>`).join('')}</select></label>
        <label>Valor (R$)<input name="valor" inputmode="decimal" required value="${e ? dec(e.valor) : ''}"></label>
        <label>Competência<input name="competencia" type="month" required value="${e ? e.competencia.slice(0, 7) : iso.slice(0, 7)}"></label>
        <label>Pago/recebido em<input name="data_caixa" type="date" value="${e ? e.data_caixa || '' : iso}"></label>
        <label class="wide">Descrição<input name="descricao" value="${e ? esc(e.descricao) : ''}"></label>
        <div class="wide fn-acoes"><button class="primary" type="submit">${e ? 'Salvar' : 'Lançar'}</button>${e ? '<button type="button" data-cancel>Cancelar</button>' : ''}</div>
      </form>
      <h2 class="fn-h">Lançamentos de ${ano}</h2>
      ${doAno.length ? `<ul class="fn-lista">${doAno.map(l => `<li><div><strong>${esc(nome(l.codigo, +l.competencia.slice(0, 4)))}</strong> · R$ ${dec(l.valor)}<span>${l.competencia.slice(5, 7)}/${l.competencia.slice(0, 4)} · caixa: ${br(l.data_caixa)}${l.descricao ? ' · ' + esc(l.descricao) : ''}</span></div><button type="button" data-edit="${l.id}">Editar</button><button type="button" data-del="${l.id}">Excluir</button></li>`).join('')}</ul>` : '<p class="fn-nota">Nenhum lançamento ainda.</p>'}`;
  }

  function desenha() {
    let h = `<div class="fn-tabs">${botoes('aba', [['dre', 'DRE'], ['fluxo', 'Fluxo de Caixa'], ['orc', 'Orçamento'], ['nfs', '🧾 Notas Fiscais'], ['notas', '📝 Notas']], aba)}</div>`;
    if (aba === 'notas') {
      h += `<label class="fn-notas">Premissas e anotações<textarea id="fn-notas" rows="22">${esc(notas)}</textarea></label>
        <div class="fn-acoes"><button type="button" class="primary" data-salvarnotas>Salvar</button><span class="fn-nota" id="fn-notas-status" role="status"></span></div>`;
    } else if (aba === 'nfs') {
      h += '<div id="fn-nfs"></div>';
    } else if (aba !== 'orc') {
      h += `<div class="fn-barra"><div class="fn-tabs sm">${botoes('ano', [[2026, '2026'], [2027, '2027']], ano)}</div>${aba === 'fluxo' ? campo('saldo_2026', 'Saldo em 01/01/2026', par.saldo_2026) : ''}</div>`;
      if (aba === 'dre') h += tabelaDre(agrega(lanc, 'competencia', ano), ano, null, agrega(lanc, 'data_caixa', ano).distribuicao) + '<p class="fn-nota">Realizado por competência.</p>' + grafResultado(agrega(lanc, 'competencia', ano));
      else { const m = agrega(lanc, 'data_caixa', ano); h += tabelaFluxo(m, fluxo(m, saldoReal(ano)), ano) + '<p class="fn-nota">Realizado pela data em que o dinheiro entrou ou saiu. Saídas incluem a distribuição de lucros.</p>' + grafCaixa(fluxo(m, saldoReal(ano))); }
      h += blocoLancamentos();
    } else {
      h += `<div class="fn-tabs sm">${botoes('sub', [['o1', 'DRE Orçado 1'], ['o2', 'DRE Orçado 2 (estresse)'], ['of', 'Fluxo Orçado']], subaba)}</div>`;
      if (subaba === 'of') {
        const { m, f } = fluxoOrcado(cenFluxo);
        h += `<div class="fn-barra"><div class="fn-tabs sm">${botoes('cen', [[1, 'Cenário 1'], [2, 'Cenário 2']], cenFluxo)}</div>${campo('saldo_orc_2027', 'Saldo em 01/01/2027', par.saldo_orc_2027, 'do realizado')}</div>` +
          tabelaFluxo(m, f, ANO_ORC, cenFluxo) + '<p class="fn-nota">Recebimento e Simples no mês seguinte ao serviço. A retirada de lucros é editável aqui e no DRE orçado.</p>' + grafCaixa(f);
      } else {
        const cen = subaba === 'o2' ? 2 : 1;
        h += `<div class="fn-barra">${campo('aliquota', 'Simples (%)', aliquota())}${cen === 2 && Object.keys(orc[2]).length ? '<button type="button" data-reset>Voltar ao cenário 1</button>' : ''}</div>` +
          tabelaDre(orcado(orc, cen, aliquota()), ANO_ORC, cen) + grafResultado(orcado(orc, cen, aliquota())) +
          `<p class="fn-nota">Orçamento ${ANO_ORC}. ${cen === 2 ? 'Segue o cenário 1 até você editar; células alteradas ficam destacadas.' : 'Edite qualquer mês; o Simples é calculado sozinho.'}</p>`;
      }
    }
    const x = root.querySelector('.fn-scroll'), sx = x ? x.scrollLeft : 0;
    root.innerHTML = h;
    const n = root.querySelector('.fn-scroll'); if (n) n.scrollLeft = sx;
    if (aba === 'nfs' && window.dgxNfs) window.dgxNfs.render(root.querySelector('#fn-nfs'), { lanc: () => lanc, nome, receitas: RECEITAS, recarrega: carrega });
  }

  /* ── Dados ── */
  const aviso = e => alert('Não foi possível salvar: ' + e.message);

  async function tudo(tab) {
    let out = [], de = 0;
    for (;;) {
      let q = sb.from(tab).select('*');
      q = tab === 'dgx_lancamentos' ? q.order('id') : tab === 'dgx_orcamento' ? q.order('ano').order('cenario').order('mes').order('codigo') : q.order('chave');
      const { data, error } = await q.range(de, de + 999);
      if (error) throw error;
      out = out.concat(data);
      if (data.length < 1000) return out;
      de += 1000;
    }
  }

  async function carrega() {
    try {
      const [l, o, p] = await Promise.all(['dgx_lancamentos', 'dgx_orcamento', 'dgx_parametros'].map(tudo));
      const n = await sb.from('dgx_notas').select('*');
      if (n.error) throw n.error;
      notas = n.data.length ? n.data[0].texto : '';
      lanc = l; orc = { 1: {}, 2: {} }; par = {};
      o.filter(r => r.ano === ANO_ORC).forEach(r => orc[r.cenario][r.codigo + '|' + r.mes] = Number(r.valor));
      p.forEach(r => par[r.chave] = Number(r.valor));
      desenha();
    } catch (e) {
      root.innerHTML = `<p class="fn-nota">Erro ao carregar: ${esc(e.message)}</p>`;
    }
  }

  async function salvaCelula(i) {
    const v = parseBR(i.value), cen = +i.dataset.cen, mes = +i.dataset.m, codigo = i.dataset.c;
    if (isNaN(v) || v < 0) { alert('Valor inválido.'); return desenha(); }
    const atual = orcado(orc, cen, aliquota())[codigo][mes - 1];
    if (v === atual) return;
    const { error } = await sb.from('dgx_orcamento').upsert({ ano: ANO_ORC, cenario: cen, mes, codigo, valor: v }, { onConflict: 'ano,cenario,mes,codigo' });
    if (error) return aviso(error);
    orc[cen][codigo + '|' + mes] = v;
    redesenhaMantendoFoco();
  }

  function redesenhaMantendoFoco() {
    const a = document.activeElement;
    const sel = a && a.classList.contains('fn-cel') ? `.fn-cel[data-c="${a.dataset.c}"][data-m="${a.dataset.m}"]` : null;
    const digitado = sel ? a.value : null;
    desenha();
    if (sel) { const n = root.querySelector(sel); if (n) { n.value = digitado; n.focus({ preventScroll: true }); } }
  }

  async function salvaPar(i) {
    const chave = i.dataset.par;
    if (i.value.trim() === '') {
      const { error } = await sb.from('dgx_parametros').delete().eq('chave', chave);
      if (error) return aviso(error);
      delete par[chave];
    } else {
      const valor = parseBR(i.value);
      if (isNaN(valor)) { alert('Valor inválido.'); return desenha(); }
      const { error } = await sb.from('dgx_parametros').upsert({ chave, valor }, { onConflict: 'chave' });
      if (error) return aviso(error);
      par[chave] = valor;
    }
    desenha();
  }

  async function salvaLancamento(form) {
    const f = Object.fromEntries(new FormData(form));
    const valor = parseBR(f.valor);
    if (!(valor > 0)) return alert('Informe um valor maior que zero.');
    const reg = { codigo: f.codigo, valor, competencia: f.competencia + '-01', data_caixa: f.data_caixa || null, descricao: f.descricao.trim() || null };
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    const q = editId ? sb.from('dgx_lancamentos').update(reg).eq('id', editId) : sb.from('dgx_lancamentos').insert(reg);
    const { error } = await q;
    if (error) { btn.disabled = false; return aviso(error); }
    editId = null;
    await carrega();
  }

  async function clique(ev) {
    const b = ev.target.closest('button');
    if (!b || b.type === 'submit') return;
    const d = b.dataset;
    if ('salvarnotas' in d) {
      const texto = root.querySelector('#fn-notas').value;
      const { error } = await sb.from('dgx_notas').upsert({ id: 1, texto, updated_at: new Date().toISOString() }, { onConflict: 'id' });
      if (error) return aviso(error);
      notas = texto;
      root.querySelector('#fn-notas-status').textContent = 'Salvo';
      return;
    }
    if (d.grupo) fechado[d.grupo] = !fechado[d.grupo];
    else if (d.aba) aba = d.aba;
    else if (d.ano) { ano = +d.ano; editId = null; }
    else if (d.sub) subaba = d.sub;
    else if (d.cen) cenFluxo = +d.cen;
    else if (d.edit) { editId = +d.edit; desenha(); return root.querySelector('#fn-form').scrollIntoView({ block: 'center' }); }
    else if ('cancel' in d) editId = null;
    else if (d.del) {
      if (!confirm('Excluir este lançamento?')) return;
      const { error } = await sb.from('dgx_lancamentos').delete().eq('id', +d.del);
      if (error) return aviso(error);
      return carrega();
    } else if ('reset' in d) {
      if (!confirm('Apagar as alterações do cenário 2 e voltar ao cenário 1?')) return;
      const { error } = await sb.from('dgx_orcamento').delete().eq('cenario', 2).eq('ano', ANO_ORC);
      if (error) return aviso(error);
      orc[2] = {};
    } else return;
    desenha();
  }

  function estilo() {
    if (document.getElementById('fn-style')) return;
    const st = document.createElement('style');
    st.id = 'fn-style';
    st.textContent = `
#financas-container button{font-family:var(--body);font-size:13px;padding:7px 14px;border-radius:9px;border:1px solid var(--border);background:var(--bg2);color:var(--text);cursor:pointer}
#financas-container button.primary,#financas-container .fn-tabs button.on{background:var(--accent-deep);border-color:var(--accent-deep);color:#fff}
.fn-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.fn-tabs.sm{margin:6px 0}
.fn-barra{display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;margin-bottom:8px}
.fn-par{font-size:12.5px;color:var(--text2);display:flex;gap:8px;align-items:center}
#financas-container input,#financas-container select{font-family:var(--body);font-size:14px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 10px;min-width:0}
.fn-par input{width:120px}
#financas-container .fn-grp{background:none;border:0;padding:0;border-radius:0;font:inherit;color:inherit;text-align:left;cursor:pointer}
.fn-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg2)}
.fn-t{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.fn-t th,.fn-t td{padding:6px 8px;text-align:right;border-bottom:1px solid var(--border)}
.fn-t tr>th:first-child{text-align:left;position:sticky;left:0;background:var(--bg2);font-weight:400;z-index:1}
.fn-t thead th{color:var(--text2);font-weight:600}
.fn-t tr.grp>*{font-weight:600}.fn-t tr.grp>th:first-child{font-weight:600}
.fn-t tr.ind>th:first-child{padding-left:20px;color:var(--text2)}
.fn-t tr.res>*{background:var(--bg3)}.fn-t tr.res>th:first-child{background:var(--bg3);font-weight:700}.fn-t tr.res td{font-weight:700}
.fn-t tr.ret>*{border-top:2px solid var(--border2)}
.fn-t td.tot{font-weight:600;border-left:1px solid var(--border2)}.fn-t td.neg{color:#f87171}
#financas-container .fn-cel{width:70px;text-align:right;padding:3px 6px;font-size:12.5px}
#financas-container .fn-cel.alt{border-color:#facc15;color:#facc15}
.fn-notas{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text2);margin-bottom:10px}
#financas-container textarea{width:100%;font-family:var(--body);font-size:14px;line-height:1.6;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:12px;resize:vertical}
.fn-graf{margin-top:18px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);padding:12px 0 10px;overflow:hidden}
.fn-graf figcaption{font-size:14px;font-weight:600;padding:0 12px}
.fn-graf svg{display:block;max-width:100%;height:auto}.fn-graf text{fill:var(--text2);font-size:11px}.fn-graf text.rot{fill:var(--text);font-weight:600}
.fn-graf .grade{stroke:var(--border)}.fn-graf .zero{stroke:var(--border2);stroke-width:1.5}.fn-graf .alvo{fill:transparent;cursor:pointer}
.fn-graf .alvo:hover{fill:rgba(255,255,255,.05)}
.fn-leg{display:flex;flex-wrap:wrap;gap:12px;padding:4px 12px 0;font-size:12px;color:var(--text2)}.fn-leg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px}
.fn-dica{font-size:12px;color:var(--text2);padding:4px 12px 0}
.fn-nota{font-size:12px;color:var(--text2);margin-top:8px}
.fn-up{display:flex;flex-direction:column;gap:8px;font-size:13px;color:var(--text2);border:1px dashed var(--border2);border-radius:var(--radius);padding:14px}
.nf-ok{color:#4ade80}.nf-pend{color:#facc15}
#fn-nfs .fn-lista input[type=date]{font-size:12.5px;padding:5px 8px}
.fn-h{font-family:var(--display);font-size:18px;margin:24px 0 10px}
.fn-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.fn-form label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--text2)}
.fn-form .wide{grid-column:1/-1}.fn-acoes{display:flex;gap:8px}
.fn-lista{list-style:none}.fn-lista li{display:flex;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);font-size:13.5px}
.fn-lista li div{flex:1;min-width:0}.fn-lista span{display:block;font-size:12px;color:var(--text2)}
@media(max-width:600px){.fn-t tr>th:first-child{max-width:132px;white-space:normal}.fn-lista li{flex-wrap:wrap}.fn-lista li div{flex-basis:100%}}
`;
    document.head.appendChild(st);
  }

  window.renderFinancas = function (container) {
    estilo();
    if (root !== container) {
      root = container;
      root.addEventListener('click', clique);
      root.addEventListener('change', ev => {
        if (ev.target.classList.contains('fn-cel')) salvaCelula(ev.target);
        else if (ev.target.dataset.par) salvaPar(ev.target);
      });
      root.addEventListener('input', ev => { if (ev.target.id === 'fn-notas') notas = ev.target.value; });
      root.addEventListener('click', ev => { const a = ev.target.closest('.alvo'); if (a) a.closest('figure').querySelector('.fn-dica').textContent = a.dataset.dica; });
      root.addEventListener('submit', ev => { ev.preventDefault(); salvaLancamento(ev.target); });
      root.innerHTML = '<p class="fn-nota">Carregando…</p>';
    }
    if (window.dgxNfs) window.dgxNfs.recarrega();
    carrega();
  };
  window.__financas = { agrega, orcado, dre, fluxo, parseBR };
})();
