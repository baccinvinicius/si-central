"use strict";
// Painel da Central SI Digital. Texto vindo do banco entra sempre como texto (textContent), nunca como HTML.

const $ = (s, root = document) => root.querySelector(s);
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const state = { clients: [], busca: "", id: null, sec: "resumo", client: null, query: {}, sort2: {}, openNav: new Set(), crPlat: "meta", crFiltro: "todos", live: [] };

// ---------- Utilidades ----------
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.erro || "Não foi possível concluir. Tente de novo.");
  return body;
}
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2800);
}
const nf = new Intl.NumberFormat("pt-BR");
const brl = (n, dec = 2) => (n === null || n === undefined ? "sem dado" : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: dec, maximumFractionDigits: dec }));
const pct = (n) => (Number.isFinite(n) ? n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%" : "sem dado");
const dataBR = (d) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
const STATUS = { ativo: "Ativo", pausado: "Pausado", encerrado: "Encerrado" };
function adStatus(s) {
  if (s === "ACTIVE") return ["Ativo", "on"];
  if (s === "ACTIVE_SEM_ANUNCIO") return ["Ativo, sem anúncio ativo", "warn"];
  if (s === "CAMPAIGN_PAUSED") return ["Campanha pausada", ""];
  if (s === "ADSET_PAUSED") return ["Conjunto pausado", ""];
  if (s === "WITH_ISSUES" || s === "PENDING_REVIEW" || s === "IN_PROCESS" || s === "PENDING_BILLING_INFO") return ["Com pendência", "warn"];
  if (s === "DISAPPROVED") return ["Reprovado", "warn"];
  if (s === "ARCHIVED" || s === "DELETED") return ["Arquivado", ""];
  return ["Pausado", ""];
}
const RESULT = { "Website contacts": "contatos no site", "Messaging conversations started": "conversas iniciadas", Leads: "cadastros", "Link clicks": "cliques no link" };
const resultName = (t) => RESULT[t] || (t ? t.toLowerCase() : "resultados");
const ctrOf = (a) => (a.impressions ? (a.clicks / a.impressions) * 100 : NaN);
const cpmOf = (a) => (a.impressions ? (a.spend / a.impressions) * 1000 : null);
const isOn = (s) => s === "ACTIVE" || s === "ENABLED";
function stopLive() { for (const f of state.live) f(); state.live = []; }

// ---------- Insight: leitura dos números da tela ----------
function mdBlock(text) {
  const out = el("div", { class: "md" });
  let ul = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { ul = null; continue; }
    if (/^#{1,4}\s/.test(line)) { ul = null; out.append(el("h4", {}, line.replace(/^#+\s*/, ""))); continue; }
    if (/^([-*•]|\d+[.)])\s/.test(line)) { if (!ul) { ul = el("ul"); out.append(ul); } ul.append(el("li", {}, line.replace(/^([-*•]|\d+[.)])\s*/, "").replace(/\*\*/g, ""))); continue; }
    ul = null; out.append(el("p", {}, line.replace(/\*\*/g, "")));
  }
  return out;
}
const slim = (r) => { const o = { nome: r.name, status: r.status ? adStatus(r.status)[0] : undefined, investimento: +(r.spend || 0).toFixed(2), impressoes: r.impressions || 0, cliques: r.clicks || 0, resultados: +(r.conversions || 0).toFixed(1) };
  if (r.conversions) o.custo_por_resultado = +(r.spend / r.conversions).toFixed(2); if (r.impressions) o.ctr = +((r.clicks / r.impressions) * 100).toFixed(2);
  if (r.camp && r.camp !== r) o.campanha = r.camp.name; if (r.set && r.set !== r) o.conjunto = r.set.name; if (r.extraInfo) Object.assign(o, r.extraInfo); return o; };
function insightBox(contexto, getDados, clienteId = state.id) {
  const out = el("div", { class: "insight-out", hidden: true });
  const btn = el("button", { class: "btn insight", type: "button", onclick: async () => {
    btn.disabled = true; btn.textContent = "Analisando os números…"; out.hidden = false;
    out.replaceChildren(el("p", { class: "dim" }, "Lendo os dados desta tela. Leva uns 10 segundos."));
    try {
      const dados = await getDados();
      const r = await api("/api/insight", { method: "POST", body: JSON.stringify({ cliente: clienteId && clienteId !== "novo" ? clienteId : undefined, contexto, periodo: `${dataBR(state.per.since)} a ${dataBR(state.per.until)}`, dados }) });
      out.replaceChildren(el("div", { class: "insight-head" }, el("b", {}, "Insight"), el("small", {}, `${contexto}, ${dataBR(state.per.since)} a ${dataBR(state.per.until)}`)), mdBlock(r.texto));
    } catch (e) { out.replaceChildren(el("p", { class: "over" }, e.message)); }
    btn.disabled = false; btn.textContent = "Tirar insight de novo";
  } }, "Tirar insight");
  return el("div", { class: "insight-box" }, btn, out);
}

// ---------- Período ----------
const iso = (d) => d.toISOString().slice(0, 10);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return iso(d); };
const addDays = (s, n) => iso(new Date(Date.parse(s) + n * 86400000));
const PRESETS = [["hoje", "Hoje"], ["ontem", "Ontem"], ["7", "7 dias"], ["14", "14 dias"], ["30", "30 dias"], ["90", "90 dias"], ["mes", "Este mês"], ["mespassado", "Mês passado"], ["total", "Total"]];
function presetRange(k) {
  const t = today(), y = addDays(t, -1);
  if (k === "hoje") return { since: t, until: t };
  if (k === "ontem") return { since: y, until: y };
  if (k === "total") return { since: "2018-01-01", until: t };
  if (k === "mes") return { since: t.slice(0, 8) + "01", until: t };
  if (k === "mespassado") { const first = t.slice(0, 8) + "01"; const end = addDays(first, -1); return { since: end.slice(0, 8) + "01", until: end }; }
  return { since: addDays(y, -(Number(k) - 1)), until: y };
}
state.per = { k: "30", ...presetRange("30") };
function periodBar(onChange) {
  const ini = el("input", { type: "date", value: state.per.since, max: today(), "aria-label": "Início do período" });
  const fim = el("input", { type: "date", value: state.per.until, max: today(), "aria-label": "Fim do período" });
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Período" },
    PRESETS.map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.per.k === k), onclick: () => { state.per = { k, ...presetRange(k) }; onChange(); } }, t)));
  const custom = () => { if (ini.value && fim.value && ini.value <= fim.value) { state.per = { k: "custom", since: ini.value, until: fim.value }; onChange(); } };
  ini.addEventListener("change", custom); fim.addEventListener("change", custom);
  return el("div", { class: "period" }, seg, el("div", { class: "range" }, ini, el("span", {}, "até"), fim));
}
const qs = (extra = {}) => new URLSearchParams({ since: state.per.since, until: state.per.until, ...extra }).toString();
const delta = (cur, prev, invert) => {
  if (!prev || !Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  const d = ((cur - prev) / prev) * 100;
  const good = invert ? d < 0 : d > 0;
  return el("em", { class: good ? "" : "over" }, `${d > 0 ? "+" : ""}${d.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%`);
};
const PLAT = { meta: "Meta", google: "Google" };
const SIT = { validado: "Validado", em_teste: "Em teste", reprovado: "Reprovado", sem_teto: "Sem teto" };

// ---------- Contas e navegação (estilo gerenciador de anúncios) ----------
async function loadClients() { state.clients = await api("/api/clients"); drawPicker(); }
const NAV_CLIENT = [
  ["geral", "Visão geral"],
  ["meta", "Meta Ads", [["meta/campanhas", "Campanhas"], ["meta/conjuntos", "Conjuntos de anúncios"], ["meta/anuncios", "Anúncios"], ["meta/criativos", "Criativos"],
    ["meta/publicos", "Públicos", [["meta/publico-idade", "Idade e gênero"], ["meta/publico-posicionamento", "Posicionamento"], ["meta/publico-regiao", "Região"]]]]],
  ["google", "Google Ads", [["google/campanhas", "Campanhas"], ["google/grupos", "Grupos de anúncios"], ["google/anuncios", "Anúncios"], ["google/palavras", "Palavras-chave"], ["google/termos", "Termos de pesquisa"], ["google/titulos", "Títulos e descrições"],
    ["google/publicos", "Públicos", [["google/publico-idade", "Idade"], ["google/publico-genero", "Gênero"], ["google/publico-dispositivo", "Dispositivo"], ["google/publico-horario", "Horário"], ["google/publico-regiao", "Região"]]]]],
  ["intel", "Inteligência", [["inteligencia", "Diagnóstico geral"],
    ["intel-meta", "Diagnóstico Meta", [["intel/meta", "Visão do Meta"], ["intel/meta-criativos", "Criativos"], ["intel/meta-publicos", "Públicos"]]],
    ["intel-google", "Diagnóstico Google", [["intel/google", "Visão do Google"], ["intel/google-palavras", "Palavras-chave"], ["intel/google-termos", "Termos de busca"], ["intel/google-titulos", "Títulos e descrições"], ["intel/google-planejador", "Planejador de palavras-chave"]]],
    ["concorrentes", "Concorrentes"], ["mercado", "Criativos do mercado"]]],
  ["ficha", "Ficha e integrações"],
];
const NAV_AGENCY = [["comando", "Comando"], ["resumo", "Resumo da agência"], ["clientes", "Clientes"], ["alertas", "Alertas"], ["conexoes", "Conexões"]];
function go(id, tab) { location.hash = id ? `#/c/${id}/${tab === "criativos" ? "meta/criativos" : tab || "geral"}` : "#/"; }
const navTo = (sec, params) => { location.hash = `#/c/${state.id}/${sec}${params ? "?" + new URLSearchParams(params) : ""}`; };

function drawPicker() {
  const cur = state.id ? state.clients.find((c) => c.id === state.id) : null;
  $("#conta-nome").textContent = state.id === "novo" ? "Novo cliente" : cur ? cur.name : "Todas as contas";
  $("#conta-sub").textContent = cur ? (cur.segment || "") : `${state.clients.length} clientes`;
  const ul = $("#conta-lista"); ul.replaceChildren();
  const b = (state.busca || "").toLowerCase();
  ul.append(el("li", {}, el("button", { type: "button", "aria-current": !state.id ? "page" : null, onclick: () => { closePicker(); location.hash = "#/"; } }, el("b", {}, "Todas as contas"), el("small", {}, "Resumo da SI Digital"))));
  for (const c of state.clients.filter((c) => !b || c.name.toLowerCase().includes(b) || (c.segment || "").toLowerCase().includes(b)))
    ul.append(el("li", {}, el("button", { type: "button", "aria-current": state.id === c.id ? "page" : null, onclick: () => { closePicker(); go(c.id, "geral"); } },
      el("span", { class: `orb ${c.status}` }), el("b", {}, c.name), c.segment ? el("small", {}, c.segment) : null)));
}
function closePicker() { $("#conta-painel").hidden = true; $("#conta").setAttribute("aria-expanded", "false"); }

function drawNav() {
  const nav = $("#side"); nav.replaceChildren();
  const sec = state.sec;
  const item = ([k, t, kids], depth) => {
    if (!kids) {
      const href = state.id ? `#/c/${state.id}/${k}` : `#/a/${k}`;
      return el("li", {}, el("a", { href, class: `d${depth}`, "aria-current": sec === k ? "page" : null }, t));
    }
    const open = kids.some(function has(x) { return x[0] === sec || (x[2] && x[2].some(has)); }) || state.openNav.has(k);
    const btn = el("button", { type: "button", class: `grp d${depth}`, "aria-expanded": String(open), onclick: () => { open ? state.openNav.delete(k) : state.openNav.add(k); drawNav(); } }, t);
    return el("li", {}, btn, open ? el("ul", {}, kids.map((x) => item(x, depth + 1))) : null);
  };
  nav.append(el("ul", { class: "nav" }, (state.id ? NAV_CLIENT : NAV_AGENCY).map((x) => item(x, 0))));
}

async function route() {
  stopLive(); closePicker();
  const h = location.hash;
  const [path, query] = h.split("?");
  state.query = Object.fromEntries(new URLSearchParams(query || ""));
  const stage = $("#stage");
  let m = path.match(/^#\/c\/([0-9a-f-]{36}|novo)\/?(.*)$/);
  if (m && m[1] === "novo") { state.id = "novo"; state.sec = "ficha"; state.client = { status: "ativo" }; drawPicker(); $("#side").replaceChildren(); return renderClient(); }
  if (!m) {
    state.id = null; state.client = null;
    const a = path.match(/^#\/a\/(\w+)/);
    state.sec = a ? a[1] : "comando";
    drawPicker(); drawNav();
    return renderAgency();
  }
  const changed = state.id !== m[1];
  state.id = m[1]; state.sec = m[2] || "geral";
  drawPicker(); drawNav();
  try {
    if (changed || !state.client || state.client.id !== state.id) state.client = await api(`/api/clients/${state.id}`);
    renderClient();
  } catch (e) { stage.replaceChildren(el("div", { class: "empty" }, el("strong", {}, "Cliente não encontrado"), e.message)); }
}
function drawClient() { renderClient(); }

const SEC_TITLE = {};
(function walk(list, parent) { for (const [k, t, kids] of list) { SEC_TITLE[k] = parent ? `${parent} · ${t}` : t; if (kids) walk(kids, parent ? `${parent} · ${t}` : t); } })(NAV_CLIENT, "");

function renderClient() {
  stopLive();
  const c = state.client, stage = $("#stage"), sec = state.sec;
  const view = el("div", { class: "view" });
  const noPeriod = ["ficha", "concorrentes", "mercado"].includes(sec) || state.id === "novo";
  const crumbs = (SEC_TITLE[sec] || "Visão geral").split(" · ");
  stage.replaceChildren(
    el("header", { class: "head" },
      el("div", {}, el("div", { class: "crumbs" }, crumbs.join(" / ")), el("h1", {}, state.id === "novo" ? "Novo cliente" : crumbs[crumbs.length - 1] === "Visão geral" ? c.name : crumbs[crumbs.length - 1])),
      noPeriod ? null : periodBar(() => renderClient())),
    view);
  if (state.id === "novo" || sec === "ficha") return drawFicha(view);
  if (sec === "concorrentes") return drawRivals(view);
  if (sec === "geral") return drawOverview(view);
  if (sec === "inteligencia") return drawIntel(view, "geral");
  if (sec.startsWith("intel/")) return drawIntel(view, sec.slice(6));
  if (sec === "mercado") return drawMarket(view);
  if (sec === "meta/criativos") { state.crPlat = "meta"; return drawCreatives(view); }
  const [plat, sub] = sec.split("/");
  if (["campanhas", "conjuntos", "grupos", "anuncios"].includes(sub)) return drawTree(view, plat, sub);
  if (DIMS[sec]) return drawDim(view, plat, DIMS[sec]);
  view.append(el("div", { class: "empty" }, el("strong", {}, "Selecione um item no menu")));
}

// ---------- Tabela no estilo gerenciador ----------
const ctr = (r) => (r.impressions ? (r.clicks / r.impressions) * 100 : NaN);
function dataTable(cols, rows, opts = {}) {
  const st = state.sort2[opts.id] || { k: opts.sortDefault || "spend", d: -1 };
  const wrap = el("div", { class: "sheet" });
  const draw = () => {
    const sorted = [...rows].sort((a, b) => { const k = st.k; const va = a[k] ?? -Infinity, vb = b[k] ?? -Infinity; return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * st.d; });
    const tot = opts.total ? opts.total(rows) : null;
    wrap.replaceChildren(el("table", {},
      el("thead", {}, el("tr", {}, cols.map((c) => el("th", { class: c.num ? "num" : "", "aria-sort": st.k === c.k ? (st.d < 0 ? "descending" : "ascending") : null },
        c.sort === false ? c.t : el("button", { type: "button", onclick: () => { st.d = st.k === c.k ? -st.d : -1; st.k = c.k; state.sort2[opts.id] = st; draw(); } }, c.t))))),
      el("tbody", {}, sorted.length ? sorted.map((r) => el("tr", { class: opts.rowClass ? opts.rowClass(r) : "" }, cols.map((c) => el("td", { class: c.num ? "num" : "" }, c.f ? c.f(r) : r[c.k] ?? ""))))
        : el("tr", {}, el("td", { colspan: cols.length, class: "none" }, opts.empty || "Nada no período."))),
      tot ? el("tfoot", {}, el("tr", {}, cols.map((c, i) => el("td", { class: c.num ? "num" : "" }, i === 0 ? "Total" : c.tot ? c.tot(tot) : "")))) : null));
  };
  draw();
  return wrap;
}
const metricCols = (resLabel = "Resultados") => [
  { k: "spend", t: "Investimento", num: true, f: (r) => brl(r.spend || 0), tot: (t) => brl(t.spend) },
  { k: "impressions", t: "Impressões", num: true, f: (r) => nf.format(r.impressions || 0), tot: (t) => nf.format(t.impressions) },
  { k: "clicks", t: "Cliques", num: true, f: (r) => nf.format(r.clicks || 0), tot: (t) => nf.format(t.clicks) },
  { k: "ctr", t: "CTR", num: true, f: (r) => pct(r.ctr), tot: (t) => pct(ctr(t)) },
  { k: "cpc", t: "CPC", num: true, f: (r) => (r.cpc ? brl(r.cpc) : "sem dado"), tot: (t) => (t.clicks ? brl(t.spend / t.clicks) : "") },
  { k: "conversions", t: resLabel, num: true, f: (r) => nf.format(Math.round((r.conversions || 0) * 10) / 10), tot: (t) => nf.format(Math.round(t.conversions)) },
  { k: "cpa", t: "Custo por resultado", num: true, f: (r) => (r.cpa ? el("span", { class: r.over ? "over" : "" }, brl(r.cpa)) : r.spend > 0 ? el("span", { class: "over" }, "sem resultado") : "sem dado"), tot: (t) => (t.conversions ? brl(t.spend / t.conversions) : "") },
];
const sumRows = (rows) => rows.reduce((t, r) => ({ spend: t.spend + (r.spend || 0), impressions: t.impressions + (r.impressions || 0), clicks: t.clicks + (r.clicks || 0), conversions: t.conversions + (r.conversions || 0) }), { spend: 0, impressions: 0, clicks: 0, conversions: 0 });
const derive = (r) => Object.assign(r, { ctr: ctr(r), cpc: r.clicks ? r.spend / r.clicks : null, cpa: r.conversions ? r.spend / r.conversions : null });
function statusCell(s) { const [t, cls] = adStatus(s === "ENABLED" ? "ACTIVE" : s); return el("span", { class: `st ${cls}` }, t); }

// ---------- Estrutura: campanhas, conjuntos ou grupos, anúncios ----------
async function loadTree(plat) {
  const t = await api(`/api/clients/${state.id}/tree?${qs({ platform: plat })}`);
  const ents = { campaign: new Map(), adset: new Map(), ad: new Map() };
  for (const e of t.entidades) ents[e.level].set(e.id, { ...e, spend: 0, impressions: 0, clicks: 0, conversions: 0, l_spend: 0, l_conv: 0 });
  const adStats = new Map(t.anuncios.map((r) => [r.id, r]));
  const life = new Map(t.historico.map((r) => [r.id, r]));
  for (const ad of ents.ad.values()) {
    Object.assign(ad, adStats.get(ad.id) || {}, { l_spend: life.get(ad.id)?.spend || 0, l_conv: life.get(ad.id)?.conversions || 0 });
    const set = ents.adset.get(ad.parent); ad.set = set; ad.camp = set ? ents.campaign.get(set.parent) : null;
    if (set) for (const k of ["spend", "impressions", "clicks", "conversions"]) set[k] += ad[k] || 0;
    if (set) set.n = (set.n || 0) + 1;
  }
  const campStats = new Map(t.campanhas.map((r) => [r.id, r]));
  for (const c of ents.campaign.values()) {
    const s = campStats.get(c.id);
    if (s) Object.assign(c, { spend: s.spend, impressions: s.impressions, clicks: s.clicks, conversions: s.conversions });
    else for (const set of ents.adset.values()) if (set.parent === c.id) for (const k of ["spend", "impressions", "clicks", "conversions"]) c[k] += set[k] || 0;
  }
  for (const set of ents.adset.values()) set.camp = ents.campaign.get(set.parent);
  for (const map of Object.values(ents)) for (const r of map.values()) derive(r);
  // referência de custo: custo por resultado da campanha
  for (const map of [ents.adset, ents.ad]) for (const r of map.values()) { const camp = r.camp; if (camp && camp.cpa && r.cpa) r.over = r.cpa > camp.cpa * 1.3; }
  return ents;
}
async function drawTree(view, plat, sub) {
  const holder = el("div"); view.append(holder);
  let ents;
  try { ents = await loadTree(plat); } catch (e) { holder.append(el("div", { class: "empty" }, el("strong", {}, "Não foi possível carregar"), e.message)); return; }
  if (!ents.campaign.size) { holder.append(emptyPlat(plat)); return; }
  const level = sub === "campanhas" ? "campaign" : sub === "anuncios" ? "ad" : "adset";
  const fc = state.query.c, fs = state.query.s;
  const onlySpend = state.onlySpend !== false;
  let rows = [...ents[level].values()];
  if (fc) rows = rows.filter((r) => (level === "adset" ? r.parent : r.camp?.id) === fc);
  if (fs && level === "ad") rows = rows.filter((r) => r.parent === fs);
  const live = (r) => isOn(r.status) && (level !== "ad" || ((!r.set || isOn(r.set.status) || !r.set.status) && (!r.camp || isOn(r.camp.status) || !r.camp.status)));
  const ativos = rows.filter(live);
  let parados = rows.filter((r) => !live(r));
  if (onlySpend) parados = parados.filter((r) => r.spend > 0);
  const setName = plat === "google" ? "Grupos" : "Conjuntos", setSec = plat === "google" ? "grupos" : "conjuntos";
  const crumbs = [];
  if (fc) crumbs.push(el("a", { href: `#/c/${state.id}/${plat}/campanhas` }, "Todas as campanhas"), el("span", {}, ents.campaign.get(fc)?.name || "Campanha"));
  if (fs) { const s = ents.adset.get(fs); crumbs.push(el("a", { href: `#/c/${state.id}/${plat}/${setSec}?c=${s?.parent || ""}` }, s?.camp?.name || "Campanha"), el("span", {}, s?.name || "Conjunto")); }
  const toggle = el("label", { class: "chk" }, el("input", { type: "checkbox", checked: onlySpend ? true : null, onchange: (e) => { state.onlySpend = e.target.checked; renderClient(); } }), "Pausados: só os que gastaram no período");
  const noun = level === "campaign" ? "campanhas" : level === "adset" ? setName.toLowerCase() : "anúncios";
  const lvlName = level === "campaign" ? "Campanhas" : level === "adset" ? setName : "Anúncios";
  holder.append(el("div", { class: "bar" }, crumbs.length ? el("nav", { class: "trail" }, crumbs) : null, toggle, el("span", { class: "count" }, `${ativos.length} ${noun} ativos, ${parados.length} pausados`)));
  holder.append(insightBox(`${PLAT[plat]} Ads, ${lvlName}${fc ? `, dentro de ${ents.campaign.get(fc)?.name || "campanha"}` : ""}${fs ? `, dentro de ${ents.adset.get(fs)?.name || "conjunto"}` : ""}`,
    () => ({ ativos_com_investimento: ativos.filter((r) => r.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 60).map(slim), ativos_sem_entrega_no_periodo: ativos.filter((r) => !r.spend).map((r) => r.name).slice(0, 40), pausados_que_gastaram: parados.filter((r) => r.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 30).map(slim), total: slim({ name: "Total", ...sumRows(rows) }) })));
  const nameCol = { k: "name", t: level === "campaign" ? "Campanha" : level === "adset" ? setName.replace(/s$/, "") : "Anúncio", f: (r) => {
    const sub2 = level === "campaign" ? el("span", { class: "cp" }, `${[...ents.adset.values()].filter((s) => s.parent === r.id).length} ${setName.toLowerCase()}`) : el("span", { class: "cp" }, level === "adset" ? r.camp?.name || "" : `${r.camp?.name || ""} / ${r.set?.name || ""}`);
    const link = level === "campaign" ? `#/c/${state.id}/${plat}/${setSec}?c=${r.id}` : level === "adset" ? `#/c/${state.id}/${plat}/anuncios?s=${r.id}` : null;
    const thumb = level === "ad" && plat === "meta" && r.has_thumb ? el("img", { class: "mini", src: `/media/${state.id}/meta/${encodeURIComponent(r.k)}`, alt: "", loading: "lazy" }) : null;
    return el("div", { class: "namecell" }, thumb, el("div", {}, link ? el("a", { href: link, class: "nm" }, r.name) : el("span", { class: "nm" }, r.name), sub2));
  } };
  const cols = [nameCol, { k: "status", t: "Status", f: (r) => statusCell(r.status) }, ...metricCols(plat === "google" ? "Conversões" : "Resultados")];
  const rc = (r) => (r.spend > 0 && !r.conversions ? "warnrow" : "");
  holder.append(el("section", { class: "split on" }, el("h2", {}, el("span", { class: "dot on" }), `Ativos agora`, el("small", {}, `${ativos.length}`)),
    dataTable(cols, ativos, { id: `${plat}-${level}-on`, total: sumRows, rowClass: rc, empty: `Nenhum ${noun.replace(/s$/, "")} rodando agora.` })));
  holder.append(el("section", { class: "split off" }, el("h2", {}, el("span", { class: "dot" }), `Pausados e encerrados`, el("small", {}, `${parados.length}`)),
    dataTable(cols, parados, { id: `${plat}-${level}-off`, total: sumRows, rowClass: rc, empty: onlySpend ? "Nenhum pausado gastou neste período." : "Nada pausado." })));
}
function emptyPlat(plat) {
  return el("div", { class: "empty" }, el("strong", {}, `Sem dados do ${plat === "google" ? "Google Ads" : "Meta"} para este cliente`),
    plat === "google" ? "Conecte o Google Ads na Ficha e integrações: gere o script e cole na conta do cliente." : "Preencha a conta de anúncios Meta na Ficha. Os dados chegam pela conexão do Meta.");
}

// ---------- Análises por dimensão ----------
const AGE = { AGE_RANGE_18_24: "18 a 24", AGE_RANGE_25_34: "25 a 34", AGE_RANGE_35_44: "35 a 44", AGE_RANGE_45_54: "45 a 54", AGE_RANGE_55_64: "55 a 64", AGE_RANGE_65_UP: "65 ou mais", AGE_RANGE_UNDETERMINED: "Indefinida" };
const GENDER = { MALE: "Homens", FEMALE: "Mulheres", UNDETERMINED: "Indefinido", male: "homens", female: "mulheres", unknown: "indefinido" };
const DEVICE = { MOBILE: "Celular", DESKTOP: "Computador", TABLET: "Tablet", CONNECTED_TV: "TV", OTHER: "Outros" };
const MATCH = { EXACT: "Exata", PHRASE: "Frase", BROAD: "Ampla" };
const PERF = { BEST: "Melhor", GOOD: "Boa", LOW: "Baixa", LEARNING: "Aprendendo", PENDING: "Pendente", UNKNOWN: "Sem nota", UNSPECIFIED: "Sem nota" };
const TERMST = { ADDED: "Adicionado como palavra", EXCLUDED: "Negativado", ADDED_EXCLUDED: "Adicionado e negativado", NONE: "Não adicionado" };
const ext = (r) => { try { return r.extra ? JSON.parse(r.extra) : {}; } catch { return {}; } };
const DIMS = {
  "meta/publico-idade": { dim: "age_gender", t: "Idade e gênero", label: (r) => { const [a, g] = r.key.split("|"); return `${a} anos, ${GENDER[g] || g}`; } },
  "meta/publico-posicionamento": { dim: "placement", t: "Posicionamento", label: (r) => r.label.replace(/_/g, " ") },
  "meta/publico-regiao": { dim: "region", t: "Região" },
  "google/palavras": { dim: "keyword", t: "Palavras-chave", extraCols: [
    { k: "match", t: "Correspondência", f: (r) => MATCH[ext(r).m] || ext(r).m || "" },
    { k: "qs", t: "Índice de qualidade", num: true, f: (r) => (ext(r).q ? el("span", { class: ext(r).q <= 4 ? "over" : "" }, String(ext(r).q)) : "sem nota") },
    { k: "grp", t: "Grupo", f: (r) => ext(r).g || "" }] },
  "google/termos": { dim: "search_term", t: "Termos de pesquisa", extraCols: [{ k: "tst", t: "Situação", f: (r) => TERMST[ext(r).s] || ext(r).s || "" }, { k: "grp", t: "Grupo", f: (r) => ext(r).g || "" }] },
  "google/titulos": { dim: "asset", t: "Títulos e descrições", extraCols: [{ k: "tipo", t: "Tipo", f: (r) => (ext(r).t === "HEADLINE" ? "Título" : ext(r).t === "DESCRIPTION" ? "Descrição" : ext(r).t || "") }, { k: "perf", t: "Desempenho no Google", f: (r) => PERF[ext(r).p] || ext(r).p || "" }] },
  "google/publico-idade": { dim: "age", t: "Idade", label: (r) => AGE[r.key] || r.key },
  "google/publico-genero": { dim: "gender", t: "Gênero", label: (r) => GENDER[r.key] || r.key },
  "google/publico-dispositivo": { dim: "device", t: "Dispositivo", label: (r) => DEVICE[r.key] || r.key },
  "google/publico-horario": { dim: "hour", t: "Horário", label: (r) => `${String(r.key).padStart(2, "0")}h`, sortDefault: "hourk" },
  "google/publico-regiao": { dim: "region", t: "Região", label: (r) => r.label.split(",")[0] },
};
async function drawDim(view, plat, cfg) {
  const holder = el("div"); view.append(holder);
  let r;
  try { r = await api(`/api/clients/${state.id}/dims?${qs({ platform: plat, dim: cfg.dim })}`); } catch (e) { holder.append(el("div", { class: "empty" }, e.message)); return; }
  if (!r.linhas.length) {
    const tem = r.disponiveis.length;
    holder.append(el("div", { class: "empty" }, el("strong", {}, `${cfg.t}: sem dados ainda`),
      plat === "google" ? (tem ? "Nada no período escolhido." : "Chega na próxima execução do script do Google Ads, depois de colar a versão nova (Ficha e integrações).") : "Chega com a conexão do Meta. Enquanto isso, eu carrego manualmente quando você pedir."));
    return;
  }
  const rows = r.linhas.map((x) => derive({ ...x, name: cfg.label ? cfg.label(x) : x.label, hourk: Number(x.key) }));
  const tot = sumRows(rows), avgCpa = tot.conversions ? tot.spend / tot.conversions : null;
  for (const x of rows) { x.share = tot.spend ? x.spend / tot.spend : 0; x.over = avgCpa && x.cpa ? x.cpa > avgCpa * 1.3 : false; }
  const semDado = rows.some((x) => ext(x).sem_resultado);
  const janela = rows.map((x) => ext(x).janela).find(Boolean);
  const semRes = semDado ? [] : rows.filter((x) => x.spend > 0 && !x.conversions);
  const gasto = semRes.reduce((t, x) => t + x.spend, 0);
  holder.append(el("div", { class: "bar" },
    el("span", { class: "count" }, `${rows.length} itens no período`),
    gasto > 0 ? el("span", { class: "alert" }, `${brl(gasto)} em ${semRes.length} itens sem nenhum resultado`) : null,
    avgCpa ? el("span", { class: "count" }, `Custo médio por resultado ${brl(avgCpa)}`) : null));
  if (janela || semDado) holder.append(el("p", { class: "rule" }, [janela ? `Recorte dos últimos ${janela}, carregado manualmente. Com a conexão do Meta ativa, passa a seguir o período escolhido.` : "", semDado ? " O Meta não informa conversas e cadastros por região, então aqui vale olhar investimento, alcance e cliques." : ""].join("")));
  holder.append(insightBox(`${PLAT[plat]} Ads, ${cfg.t}`, () => ({ itens: [...rows].sort((a, b) => b.spend - a.spend).slice(0, 80).map((x) => ({ ...slim(x), ...(semDado ? { resultados: "não informado pelo Meta" } : {}), ...(cfg.extraCols ? Object.fromEntries(cfg.extraCols.map((c) => [c.t, String(c.f(x)?.textContent ?? c.f(x))])) : {}) })), total: slim({ name: "Total", ...tot }) })));
  const nameCol = { k: "name", t: cfg.t.replace(/s$/, ""), f: (x) => el("div", { class: "namecell" }, el("div", {}, el("span", { class: "nm" }, x.name), (() => { const u = el("u", { class: "share" }); u.style.setProperty("--w", `${Math.max(1, x.share * 100)}%`); return u; })())) };
  const mcols = metricCols(plat === "google" ? "Conversões" : "Resultados").map((c) => (semDado && (c.k === "conversions" || c.k === "cpa") ? { ...c, f: () => "n/d", tot: () => "" } : c));
  holder.append(dataTable([nameCol, ...(cfg.extraCols || []), ...mcols], rows, { id: `dim-${plat}-${cfg.dim}`, total: sumRows, sortDefault: cfg.sortDefault, rowClass: (x) => (!semDado && x.spend > 0 && !x.conversions ? "warnrow" : "") }));
}

// ---------- Inteligência: diagnóstico da conta ----------
const INTEL_T = { geral: "Diagnóstico geral", meta: "Diagnóstico do Meta", "meta-criativos": "Criativos do Meta", "meta-publicos": "Públicos do Meta", google: "Diagnóstico do Google",
  "google-palavras": "Palavras-chave", "google-termos": "Termos de busca", "google-titulos": "Títulos e descrições", "google-planejador": "Planejador de palavras-chave" };
async function drawIntel(view, focus) {
  const holder = el("div", { class: "intel" }); view.append(holder);
  holder.append(el("p", { class: "dim" }, "Carregando…"));
  const want = (k) => focus === "geral" || focus === k || focus.startsWith(k + "-");
  const dim = (plat, d) => api(`/api/clients/${state.id}/dims?${qs({ platform: plat, dim: d })}`).then((r) => r.linhas.map((x) => derive({ ...x, name: x.label }))).catch(() => []);
  const [meta, google, crs, kw, terms, assets, age, place, region] = await Promise.all([
    want("meta") ? loadTree("meta").catch(() => null) : null, want("google") ? loadTree("google").catch(() => null) : null,
    want("meta") ? api(`/api/clients/${state.id}/creatives?${qs({ platform: "meta" })}`).catch(() => null) : null,
    want("google") ? dim("google", "keyword") : [], want("google") ? dim("google", "search_term") : [], want("google") ? dim("google", "asset") : [],
    want("meta") ? dim("meta", "age_gender") : [], want("meta") ? dim("meta", "placement") : [], want("meta") ? dim("meta", "region") : []]);
  holder.replaceChildren();
  const blocks = [], dados = {};
  const card = (title, note, rows, cols, id) => el("section", { class: "diag" }, el("h2", {}, title), el("p", { class: "note" }, note), dataTable(cols, rows, { id, total: sumRows, empty: "Nada aqui no período. Bom sinal." }));
  const adName = (plat) => ({ k: "name", t: "Anúncio", f: (r) => el("div", { class: "namecell" }, plat === "meta" && r.has_thumb ? el("img", { class: "mini", src: `/media/${state.id}/meta/${encodeURIComponent(r.k)}`, alt: "", loading: "lazy" }) : null, el("div", {}, el("span", { class: "nm" }, r.name), el("span", { class: "cp" }, `${r.camp?.name || ""} / ${r.set?.name || ""}`))) });
  const nm = (t) => ({ k: "name", t, f: (r) => el("span", { class: "nm" }, r.name) });
  const show = (k) => focus === "geral" || focus === k;

  for (const [plat, ents] of [["meta", meta], ["google", google]]) {
    if (!ents || !ents.ad.size || !(show(plat))) continue;
    const ads = [...ents.ad.values()].filter((a) => a.spend > 0);
    const ref = (a) => a.camp?.cpa || null;
    const waste = ads.filter((a) => !a.conversions && a.spend >= Math.max(30, (ref(a) || 0) * 1.5)).sort((a, b) => b.spend - a.spend);
    const expensive = ads.filter((a) => a.conversions && ref(a) && a.cpa > ref(a) * 1.5 && a.spend >= 50).sort((a, b) => b.spend - a.spend);
    const best = ads.filter((a) => a.conversions >= 3 && ref(a) && a.cpa <= ref(a) * 0.8).sort((a, b) => a.cpa - b.cpa);
    const camps = [...ents.campaign.values()].filter((c) => c.spend > 0).sort((a, b) => b.spend - a.spend);
    const nome = PLAT[plat];
    const sc = [adName(plat), { k: "status", t: "Status", f: (r) => statusCell(r.status) }, ...metricCols(plat === "google" ? "Conversões" : "Resultados")];
    blocks.push(card(`${nome}: campanhas no período`, "Onde a verba foi e o que voltou.", camps, [nm("Campanha"), { k: "status", t: "Status", f: (r) => statusCell(r.status) }, ...metricCols(plat === "google" ? "Conversões" : "Resultados")], `c-${plat}`));
    blocks.push(card(`${nome}: anúncios consumindo sem resultado`, `${brl(waste.reduce((t, a) => t + a.spend, 0))} no período sem nenhum resultado. Critério: gastou pelo menos R$ 30 e mais de 1,5 vez o custo por resultado da própria campanha.`, waste, sc, `w-${plat}`));
    blocks.push(card(`${nome}: anúncios com custo bem acima da campanha`, "Custo por resultado mais de 50% acima da média da campanha onde rodam.", expensive, sc, `e-${plat}`));
    blocks.push(card(`${nome}: anúncios que puxam o resultado`, "3 resultados ou mais e custo pelo menos 20% abaixo da média da campanha. Candidatos a receber mais verba.", best, sc, `b-${plat}`));
    dados[plat] = { campanhas: camps.slice(0, 25).map(slim), sem_resultado: waste.slice(0, 20).map(slim), caros: expensive.slice(0, 15).map(slim), melhores: best.slice(0, 15).map(slim) };
  }

  if (crs && crs.criativos.length && (show("meta") || show("meta-criativos"))) {
    const L = crs.criativos, cnt = (k) => L.filter((x) => x.situacao === k).length;
    const val = L.filter((x) => x.situacao === "validado"), rep = L.filter((x) => x.situacao === "reprovado");
    blocks.push(el("section", { class: "diag" }, el("h2", {}, "Meta: criativos testados e validados"),
      el("div", { class: "kpis" }, [["Testados", L.length], ["Validados", cnt("validado")], ["Em teste", cnt("em_teste")], ["Reprovados", cnt("reprovado")], ["Ativos agora", L.filter((x) => x.active).length]].map(([t, n]) => el("div", {}, el("b", {}, nf.format(n)), el("span", {}, t)))),
      el("p", { class: "note" }, `Taxa de validação: ${L.length ? Math.round((cnt("validado") / L.length) * 100) : 0}%. Validado: 10 dias ou mais com gasto, investimento de 3 vezes o teto (mínimo R$ 150), 5 resultados ou mais e custo dentro do teto.`),
      val.length ? el("div", { class: "grid-cr small" }, val.slice(0, 12).map((x) => creativeCard(x, "meta", crs.teto))) : el("p", { class: "dim" }, "Nenhum validado ainda.")));
    if (focus === "meta-criativos" && rep.length) blocks.push(el("section", { class: "diag" }, el("h2", {}, `Meta: ${rep.length} criativos reprovados`), el("p", { class: "note" }, "Gastaram duas vezes a referência e ficaram 30% acima do custo. Não repetir a mesma abordagem."), el("div", { class: "grid-cr small" }, rep.slice(0, 12).map((x) => creativeCard(x, "meta", crs.teto)))));
    dados.criativos = { testados: L.length, validados: cnt("validado"), em_teste: cnt("em_teste"), reprovados: cnt("reprovado"),
      lista: L.slice(0, 40).map((x) => ({ nome: x.name, texto: (x.body || "").slice(0, 200), situacao: SIT[x.situacao], dias_no_ar: x.days, investimento_periodo: +x.spend.toFixed(2), resultados_periodo: x.conversions, investimento_total: +x.l_spend.toFixed(2), resultados_total: x.l_conv, ativo: !!x.active })) };
  }

  if ((show("meta") || show("meta-publicos")) && (age.length || place.length || region.length)) {
    const pub = (title, rows, t, id, semRes) => {
      const tot = sumRows(rows), avg = tot.conversions ? tot.spend / tot.conversions : null;
      for (const x of rows) x.over = avg && x.cpa ? x.cpa > avg * 1.3 : false;
      const cols = [nm(t), ...metricCols().map((c) => (semRes && (c.k === "conversions" || c.k === "cpa") ? { ...c, f: () => "n/d", tot: () => "" } : c))];
      return card(title, semRes ? "O Meta não informa resultado por região. Compare investimento e cliques." : avg ? `Custo médio por resultado ${brl(avg)}. Em vermelho, 30% acima da média.` : "", [...rows].sort((a, b) => b.spend - a.spend).slice(0, focus === "geral" ? 8 : 40), cols, id);
    };
    if (age.length) blocks.push(pub("Meta: idade e gênero", age.map((x) => Object.assign(x, { name: (() => { const [a, g] = x.key.split("|"); return `${a} anos, ${GENDER[g] || g}`; })() })), "Público", "p-age"));
    if (place.length && focus !== "geral") blocks.push(pub("Meta: posicionamento", place, "Posicionamento", "p-pl"));
    if (region.length && focus !== "geral") blocks.push(pub("Meta: região", region, "Região", "p-rg", true));
    dados.publicos = { idade_genero: age.slice(0, 30).map(slim), posicionamento: place.slice(0, 30).map(slim), regiao: region.slice(0, 30).map((x) => ({ nome: x.name, investimento: x.spend, cliques: x.clicks, impressoes: x.impressions })) };
  }

  if (show("google") || show("google-termos")) {
    const neg = terms.filter((x) => !x.conversions && x.clicks >= 3 && ext(x).s === "NONE").sort((a, b) => b.spend - a.spend);
    if (terms.length) blocks.push(card("Google: termos de busca para negativar", "3 cliques ou mais, nenhuma conversão e ainda não viraram palavra nem negativa.", neg, [nm("Termo"), { k: "grp", t: "Grupo", f: (r) => ext(r).g || "" }, ...metricCols("Conversões")], "neg"));
    if (focus === "google-termos") { const conv = terms.filter((x) => x.conversions > 0).sort((a, b) => b.conversions - a.conversions); blocks.push(card("Google: termos que convertem", "Os termos que as pessoas pesquisaram antes de converter.", conv, [nm("Termo"), { k: "tst", t: "Situação", f: (r) => TERMST[ext(r).s] || "" }, ...metricCols("Conversões")], "tconv")); }
    dados.termos = { negativar: neg.slice(0, 30).map(slim), convertem: terms.filter((x) => x.conversions > 0).slice(0, 30).map(slim) };
  }
  if (show("google") || show("google-palavras")) {
    const low = kw.filter((x) => ext(x).q && ext(x).q <= 4 && x.spend > 0).sort((a, b) => b.spend - a.spend);
    const semConv = kw.filter((x) => !x.conversions && x.spend >= 30).sort((a, b) => b.spend - a.spend);
    if (kw.length) blocks.push(card("Google: palavras-chave com índice de qualidade baixo", "Nota 4 ou menor: o Google cobra mais caro por clique. Revisar anúncio e página de destino.", low, [nm("Palavra-chave"), { k: "qs", t: "Índice", num: true, f: (r) => String(ext(r).q) }, ...metricCols("Conversões")], "qs"));
    if (kw.length && focus !== "geral") blocks.push(card("Google: palavras-chave gastando sem converter", "R$ 30 ou mais no período sem nenhuma conversão.", semConv, [nm("Palavra-chave"), { k: "match", t: "Correspondência", f: (r) => MATCH[ext(r).m] || "" }, ...metricCols("Conversões")], "kwz"));
    dados.palavras = { indice_baixo: low.slice(0, 25).map((x) => ({ ...slim(x), indice: ext(x).q })), sem_conversao: semConv.slice(0, 25).map(slim), todas: kw.slice(0, 40).map((x) => ({ ...slim(x), indice: ext(x).q, correspondencia: ext(x).m })) };
  }
  if (show("google-titulos") || (focus === "geral" && assets.length)) {
    const byP = (p) => assets.filter((x) => ext(x).p === p);
    if (assets.length) blocks.push(card("Google: títulos e descrições", "Desempenho que o próprio Google atribui a cada texto. Troque os de desempenho baixo.", [...assets].sort((a, b) => (ext(a).p === "LOW" ? -1 : 1) - (ext(b).p === "LOW" ? -1 : 1)), [nm("Texto"), { k: "tipo", t: "Tipo", f: (r) => (ext(r).t === "HEADLINE" ? "Título" : "Descrição") }, { k: "perf", t: "Desempenho", f: (r) => PERF[ext(r).p] || "" }, ...metricCols("Conversões")], "ast"));
    dados.titulos = { baixo: byP("LOW").map((x) => x.name), melhor: byP("BEST").map((x) => x.name), bom: byP("GOOD").map((x) => x.name) };
  }
  if (focus === "google-planejador") {
    const kwSet = new Set(kw.map((x) => x.name.toLowerCase().replace(/[\[\]"+]/g, "")));
    const ideas = terms.filter((x) => x.conversions > 0 && !kwSet.has(x.name.toLowerCase()) && ext(x).s !== "ADDED").sort((a, b) => b.conversions - a.conversions);
    blocks.push(el("section", { class: "diag" }, el("h2", {}, "Planejador de palavras-chave"),
      el("p", { class: "note" }, "Ideias tiradas da própria conta: termos que já trouxeram conversão e ainda não são palavra-chave. Volume de busca e lance sugerido dependem da API do Google Ads (token de desenvolvedor), que o script não alcança."),
      dataTable([nm("Termo que converteu"), { k: "grp", t: "Grupo", f: (r) => ext(r).g || "" }, ...metricCols("Conversões")], ideas, { id: "plan", total: sumRows, empty: "Nenhum termo novo convertendo no período." })));
    dados.planejador = { ideias: ideas.slice(0, 40).map(slim), palavras_atuais: kw.slice(0, 40).map((x) => x.name) };
  }
  if (focus.startsWith("google") && !kw.length && !terms.length && !assets.length && !(google && google.ad.size)) blocks.push(el("div", { class: "empty" }, el("strong", {}, "Sem dados do Google para esta análise"), "Chegam na próxima execução do script novo do Google Ads (Ficha e integrações, Gerar nova chave, colar no Google Ads)."));

  if (!blocks.length) { holder.append(el("div", { class: "empty" }, el("strong", {}, "Sem dados para diagnosticar"), "Conecte as contas de anúncio na Ficha.")); return; }
  holder.append(insightBox(INTEL_T[focus] || "Diagnóstico", () => dados), ...blocks);
}

// ---------- Visão da agência (todas as contas) ----------
async function renderAgency() {
  stopLive();
  const stage = $("#stage"), view = el("div", { class: "view" });
  const titles = { resumo: "Resumo da agência", clientes: "Clientes", alertas: "Alertas", conexoes: "Conexões" };
  if (state.sec === "comando") return drawCommand(stage);
  if (state.sec === "conexoes") { stage.replaceChildren(el("header", { class: "head" }, el("div", {}, el("div", { class: "crumbs" }, "SI Digital / Todas as contas"), el("h1", {}, "Conexões"))), view); return drawConnections(view); }
  stage.replaceChildren(el("header", { class: "head" }, el("div", {}, el("div", { class: "crumbs" }, "SI Digital / Todas as contas"), el("h1", {}, titles[state.sec] || "Resumo da agência")), periodBar(() => renderAgency())), view);
  let d;
  try { d = await api(`/api/overview?${qs()}`); } catch (e) { view.append(el("div", { class: "empty" }, e.message)); return; }
  const byC = new Map(d.clientes.map((c) => [c.id, { ...c, meta: null, google: null, prev: { spend: 0, conversions: 0 }, spend: 0, impressions: 0, clicks: 0, conversions: 0, ativos: 0 }]));
  for (const r of d.atual) { const c = byC.get(r.client_id); if (!c) continue; c[r.platform] = r; for (const k of ["spend", "impressions", "clicks", "conversions"]) c[k] += r[k] || 0; }
  for (const r of d.anterior) { const c = byC.get(r.client_id); if (!c) continue; c.prev.spend += r.spend || 0; c.prev.conversions += r.conversions || 0; }
  for (const r of d.anuncios) { const c = byC.get(r.client_id); if (c) c.ativos += r.ativos || 0; }
  const rows = [...byC.values()].map((c) => derive(Object.assign(c, { var: c.prev.spend ? (c.spend - c.prev.spend) / c.prev.spend : null, pcpa: c.prev.conversions ? c.prev.spend / c.prev.conversions : null })));
  for (const c of rows) c.over = c.cpa && c.pcpa ? c.cpa > c.pcpa * 1.3 : false;
  const tot = sumRows(rows), ptot = rows.reduce((t, c) => ({ spend: t.spend + c.prev.spend, conversions: t.conversions + c.prev.conversions }), { spend: 0, conversions: 0 });
  const ativos = d.clientes.filter((c) => c.status === "ativo");
  const fee = ativos.reduce((t, c) => t + (c.monthly_fee || 0), 0);
  const clientCol = { k: "name", t: "Cliente", f: (c) => el("div", {}, el("a", { class: "nm", href: `#/c/${c.id}/geral` }, c.name), el("span", { class: "cp" }, [c.meta ? "Meta" : null, c.google ? "Google" : null].filter(Boolean).join(" e ") || "sem dados no período")) };
  const table = dataTable([clientCol, { k: "ativos", t: "Anúncios ativos", num: true, f: (c) => nf.format(c.ativos) }, ...metricCols(),
    { k: "var", t: "Investimento x anterior", num: true, f: (c) => (c.var === null ? "" : el("span", { class: c.var > 0 ? "" : "over" }, `${c.var > 0 ? "+" : ""}${Math.round(c.var * 100)}%`)) },
    { k: "monthly_fee", t: "Fee mensal", num: true, f: (c) => (c.monthly_fee ? brl(c.monthly_fee, 0) : "sem fee") }], rows, { id: "agencia", total: sumRows, rowClass: (c) => (c.spend > 0 && !c.conversions ? "warnrow" : "") });
  if (state.sec === "clientes") { view.append(table); return; }
  if (state.sec === "alertas") {
    const al = [];
    for (const c of rows) {
      if (c.status !== "ativo") continue;
      if (!c.meta && !c.google) al.push([c, "Sem dados de anúncio no período. Verifique a conexão das contas ou se as campanhas estão rodando."]);
      if (c.spend > 0 && !c.conversions) al.push([c, `Investiu ${brl(c.spend)} sem nenhum resultado no período.`]);
      if (c.over) al.push([c, `Custo por resultado subiu de ${brl(c.pcpa)} para ${brl(c.cpa)} em relação ao período anterior.`]);
      if (!c.monthly_fee) al.push([c, "Fee mensal não preenchido na Ficha."]);
    }
    view.append(al.length ? el("ul", { class: "alerts" }, al.map(([c, t]) => el("li", {}, el("a", { href: `#/c/${c.id}/geral` }, c.name), el("span", {}, t)))) : el("div", { class: "empty" }, el("strong", {}, "Nenhum alerta"), "Tudo dentro do esperado no período."));
    return;
  }
  view.append(insightBox("Resumo da agência, todas as contas", () => ({ contas: rows.filter((c) => c.spend > 0 || c.status === "ativo").map((c) => ({ ...slim(c), fee_mensal: c.monthly_fee || null, investimento_periodo_anterior: +c.prev.spend.toFixed(2), resultados_periodo_anterior: c.prev.conversions, anuncios_ativos: c.ativos, plataformas: [c.meta ? "Meta" : null, c.google ? "Google" : null].filter(Boolean) })) }), null));
  view.append(el("section", { class: "totals" },
    el("div", { class: "fig" }, el("div", { class: "v big" }, brl(tot.spend, 0)), el("div", { class: "k" }, "investidos em todas as contas ", delta(tot.spend, ptot.spend))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, nf.format(Math.round(tot.conversions))), el("div", { class: "k" }, "resultados ", delta(tot.conversions, ptot.conversions))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, brl(fee, 0)), el("div", { class: "k" }, `fee mensal de ${ativos.length} clientes ativos`))),
    el("section", { class: "block" }, el("h2", {}, "Contas no período"), table));
}

// ---------- Conexões: de onde vêm os dados de cada conta ----------
async function drawConnections(view) {
  let d;
  try { d = await api("/api/agency/connections"); } catch (e) { view.append(el("div", { class: "empty" }, e.message)); return; }
  const last = new Map(d.sincronizado.map((r) => [`${r.client_id}|${r.platform}`, r.at]));
  const box = el("textarea", { class: "integ-code", readonly: true, hidden: true, spellcheck: "false", "aria-label": "Script da MCC" });
  const gen = el("button", { class: "btn", type: "button", onclick: async () => {
    if (d.google_mcc && !gen.dataset.confirm) { gen.dataset.confirm = "1"; gen.textContent = "Gerar nova chave? A antiga para de funcionar"; return; }
    try {
      const r = await api("/api/agency/connections", { method: "POST", body: "{}" });
      box.value = r.script; delete gen.dataset.confirm; gen.textContent = "Gerar nova chave";
      try { await navigator.clipboard.writeText(r.script); toast("Script copiado. Cole na MCC do Google Ads."); } catch { box.hidden = false; box.select(); toast("Copie o script selecionado."); }
    } catch (e) { toast(e.message); }
  } }, d.google_mcc ? "Gerar nova chave" : "Gerar e copiar script da MCC");
  const quando = (at) => (at ? `${dataBR(at)} às ${at.slice(11, 16)} (UTC)` : "nunca");
  view.append(el("section", { class: "integ" }, el("h2", {}, "Google Ads: um script para todas as contas"),
    el("p", { class: "integ-how" }, "Na conta de administrador (MCC): Ferramentas, Ações em massa, Scripts. Crie um script, cole, autorize e programe para rodar a cada hora. Ele lê todas as contas que têm o ID do Google Ads preenchido na Ficha."),
    el("p", { class: "integ-st" }, d.google_mcc ? `Chave criada em ${dataBR(d.google_mcc.created_at)}. Última leitura da MCC: ${quando(d.google_mcc.last_used)}.` : "Ainda não conectado."),
    el("div", { class: "integ-acts" }, gen), box));
  view.append(el("section", { class: "integ" }, el("h2", {}, "Meta Ads"),
    el("p", { class: "integ-st" }, d.meta_token ? "Conectado. Atualiza 2 contas a cada 5 minutos e todas de madrugada." : "Sem token. Os números do Meta estão em carga manual e não atualizam sozinhos.")));
  const rows = d.clientes.filter((c) => c.status === "ativo").map((c) => ({ ...c, gl: last.get(`${c.id}|google`), ml: last.get(`${c.id}|meta`) }));
  if (d.erros?.length) view.append(el("section", { class: "block" }, el("h2", {}, "Avisos dos scripts do Google (últimos 2 dias)"), el("ul", { class: "alerts" }, d.erros.map((e) => el("li", {}, el("span", {}, `${d.clientes.find((c) => c.id === e.client_id)?.name || "Cliente"}, ${quando(e.at)}`), el("span", {}, e.msg))))));
  view.append(el("section", { class: "block" }, el("h2", {}, "Situação por cliente"), dataTable([
    { k: "name", t: "Cliente", f: (c) => el("a", { class: "nm", href: `#/c/${c.id}/ficha` }, c.name) },
    { k: "meta_ad_account", t: "Conta Meta", f: (c) => c.meta_ad_account || el("span", { class: "over" }, "não preenchida") },
    { k: "ml", t: "Meta atualizado", f: (c) => (c.ml ? quando(c.ml) : "nunca") },
    { k: "google_ads_id", t: "ID Google Ads", f: (c) => c.google_ads_id || "sem Google" },
    { k: "gl", t: "Google atualizado", f: (c) => (c.google_ads_id ? (c.gl ? quando(c.gl) : el("span", { class: "over" }, "nunca")) : "") },
  ], rows, { id: "conex", sortDefault: "name" })));
}

// ---------- Visão geral ----------
async function drawOverview(view) {
  const body = el("div");
  view.append(body);
  let d, crs;
  try {
    [d, crs] = await Promise.all([api(`/api/clients/${state.id}/overview?${qs()}`), api(`/api/clients/${state.id}/creatives?${qs({ platform: "meta" })}`).catch(() => null)]);
  } catch (e) { body.append(el("div", { class: "empty" }, el("strong", {}, "Não foi possível carregar"), e.message)); return; }
  const by = (arr) => Object.fromEntries(arr.map((r) => [r.platform, r]));
  const cur = by(d.atual), prev = by(d.anterior);
  const plats = ["meta", "google"].filter((p) => cur[p] || prev[p]);
  if (!plats.length) {
    body.append(el("div", { class: "empty" }, el("strong", {}, "Sem dados no período"), "Conecte as contas de anúncio na Ficha ou escolha outro período."));
    return;
  }
  body.append(insightBox("Visão geral do cliente", async () => {
    const out = { plataformas: plats.map((p) => ({ plataforma: PLAT[p], atual: slim({ name: PLAT[p], ...(cur[p] || {}) }), periodo_anterior: slim({ name: PLAT[p], ...(prev[p] || {}) }) })) };
    for (const p of plats) { const t = await loadTree(p).catch(() => null); if (t) out[`campanhas_${p}`] = [...t.campaign.values()].filter((c) => c.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 20).map(slim); }
    if (crs) out.criativos = { testados: crs.criativos.length, validados: crs.criativos.filter((x) => x.situacao === "validado").length };
    return out;
  }));
  const all = plats.reduce((a, p) => ({ spend: a.spend + (cur[p]?.spend || 0), conv: a.conv + (cur[p]?.conversions || 0) }), { spend: 0, conv: 0 });
  const allPrev = plats.reduce((a, p) => ({ spend: a.spend + (prev[p]?.spend || 0), conv: a.conv + (prev[p]?.conversions || 0) }), { spend: 0, conv: 0 });
  body.append(el("section", { class: "totals" },
    el("div", { class: "fig" }, el("div", { class: "v big" }, brl(all.spend, 0)), el("div", { class: "k" }, "investidos no período ", delta(all.spend, allPrev.spend))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, nf.format(Math.round(all.conv))), el("div", { class: "k" }, "resultados ", delta(all.conv, allPrev.conv))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, all.conv ? brl(all.spend / all.conv) : "sem dado"), el("div", { class: "k" }, "custo por resultado ", all.conv && allPrev.conv ? delta(all.spend / all.conv, allPrev.spend / allPrev.conv, true) : null))));

  body.append(el("section", { class: "plats" }, plats.map((p) => {
    const c = cur[p] || { spend: 0, impressions: 0, clicks: 0, conversions: 0 }, v = prev[p] || {};
    const cpa = c.conversions ? c.spend / c.conversions : null, vcpa = v.conversions ? v.spend / v.conversions : null;
    const sync = d.sincronizado.find((s) => s.platform === p);
    return el("div", { class: "plat" },
      el("h3", {}, PLAT[p], el("small", {}, sync ? `atualizado em ${dataBR(sync.at)}` : "")),
      el("dl", {},
        el("div", {}, el("dt", {}, "Investimento"), el("dd", {}, brl(c.spend)), el("small", {}, delta(c.spend, v.spend))),
        el("div", {}, el("dt", {}, p === "google" ? "Conversões" : "Resultados"), el("dd", {}, nf.format(Math.round(c.conversions))), el("small", {}, delta(c.conversions, v.conversions))),
        el("div", {}, el("dt", {}, "Custo por resultado"), el("dd", {}, cpa ? brl(cpa) : "sem dado"), el("small", {}, cpa && vcpa ? delta(cpa, vcpa, true) : null)),
        el("div", {}, el("dt", {}, "Taxa de clique"), el("dd", {}, pct(c.impressions ? (c.clicks / c.impressions) * 100 : NaN)))));
  })));

  // Série diária somando as plataformas, com dias sem veiculação
  const map = new Map();
  for (const r of d.serie) { const x = map.get(r.date) || { date: r.date, spend: 0, clicks: 0, conversions: 0 }; x.spend += r.spend; x.clicks += r.clicks; x.conversions += r.conversions; map.set(r.date, x); }
  const days = [];
  for (let s = state.per.since; s <= state.per.until; s = addDays(s, 1)) days.push(map.get(s) || { date: s, spend: 0, clicks: 0, conversions: 0 });
  const cv = el("canvas", { "aria-label": "Investimento por dia" }), stip = el("div", { class: "tip" });
  body.append(el("section", { class: "block" }, el("h2", {}, "Dia a dia"), el("div", { class: "series" }, cv, stip)));
  if (days.length > 1) state.live.push(mountSeries(cv, stip, days));

  if (crs && crs.criativos.length) {
    const top = crs.criativos.filter((x) => x.spend > 0).slice(0, 6);
    if (top.length) body.append(el("section", { class: "block" },
      el("div", { class: "block-head" }, el("h2", {}, "Criativos que mais investiram no Meta"), el("button", { class: "link", type: "button", onclick: () => navTo("meta/criativos") }, "Ver todos os criativos")),
      el("div", { class: "grid-cr small" }, top.map((x) => creativeCard(x, "meta", crs.teto)))));
  }
}

function mountSeries(cv, tip, days) {
  const ctx = cv.getContext("2d");
  let W = 0, H = 0, hover = -1;
  const max = Math.max(1, ...days.map((d) => d.spend));
  const padL = 4, padB = 26, padT = 12, n = Math.max(1, days.length - 1);
  const X = (i) => padL + (i / n) * (W - padL * 2);
  const Y = (v) => padT + (1 - v / max) * (H - padT - padB);
  const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  function draw() {
    const r = cv.getBoundingClientRect(), dp = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height; cv.width = W * dp; cv.height = H * dp; ctx.setTransform(dp, 0, 0, dp, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = "300 12px Poppins, sans-serif"; ctx.fillStyle = "#5d6679";
    const step = days.length > 60 ? 0 : days.length > 20 ? 7 : 1;
    days.forEach((dd, i) => {
      const mark = step === 0 ? dd.date.slice(8) === "01" : i % step === 0;
      if (mark) {
        ctx.strokeStyle = "rgba(240,235,232,.08)"; ctx.beginPath(); ctx.moveTo(X(i), padT); ctx.lineTo(X(i), H - padB); ctx.stroke();
        ctx.fillText(step === 0 ? MES[+dd.date.slice(5, 7) - 1] : dd.date.slice(8) + "/" + dd.date.slice(5, 7), X(i) + 4, H - 8);
      }
    });
    ctx.strokeStyle = "rgba(240,235,232,.28)"; ctx.beginPath(); ctx.moveTo(0, H - padB); ctx.lineTo(W, H - padB); ctx.stroke();
    const g = ctx.createLinearGradient(0, padT, 0, H - padB);
    g.addColorStop(0, "rgba(254,57,4,.34)"); g.addColorStop(1, "rgba(254,57,4,0)");
    ctx.beginPath(); ctx.moveTo(X(0), H - padB); days.forEach((dd, i) => ctx.lineTo(X(i), Y(dd.spend)));
    ctx.lineTo(X(days.length - 1), H - padB); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); days.forEach((dd, i) => (i ? ctx.lineTo(X(i), Y(dd.spend)) : ctx.moveTo(X(i), Y(dd.spend))));
    ctx.strokeStyle = "#fe3904"; ctx.lineWidth = 1.5; ctx.shadowColor = "#fe3904"; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
    if (hover >= 0) {
      const x = X(hover), y = Y(days[hover].spend);
      ctx.strokeStyle = "rgba(240,235,232,.4)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke();
      ctx.fillStyle = "#f0ebe8"; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 6.283); ctx.fill();
    }
  }
  const ro = new ResizeObserver(draw); ro.observe(cv);
  cv.addEventListener("pointermove", (e) => {
    const r = cv.getBoundingClientRect();
    hover = Math.max(0, Math.min(days.length - 1, Math.round(((e.clientX - r.left - padL) / (W - padL * 2)) * n)));
    const dd = days[hover];
    tip.replaceChildren(el("b", {}, dataBR(dd.date)), el("span", {}, `${brl(dd.spend)} investidos`), el("span", {}, `${nf.format(Math.round(dd.conversions || 0))} resultados, ${nf.format(dd.clicks || 0)} cliques`));
    tip.style.transform = `translate(${Math.max(0, Math.min(X(hover) + 14, W - 240))}px, 6px)`;
    tip.classList.add("on"); draw();
  });
  cv.addEventListener("pointerleave", () => { hover = -1; tip.classList.remove("on"); draw(); });
  return () => ro.disconnect();
}

// ---------- Criativos ----------
function thumbOf(x, plat) {
  if (x.has_thumb) return el("img", { src: `/media/${state.id}/${plat}/${encodeURIComponent(x.k)}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.target.replaceWith(textThumb(x)) });
  return textThumb(x);
}
function textThumb(x) { return el("div", { class: "tthumb" }, el("span", {}, (x.name || x.body || "Anúncio").replace(/\{Keyword:([^}]*)\}/g, "$1"))); }
function creativeCard(x, plat, teto) {
  const lcpa = x.l_conv ? x.l_spend / x.l_conv : null, t = x.teto_criativo || teto;
  return el("button", { class: `cr ${x.situacao}`, type: "button", onclick: () => openCreative(x, plat) },
    el("div", { class: "thumb" }, thumbOf(x, plat), el("span", { class: `sit ${x.situacao}` }, SIT[x.situacao]), x.active ? el("span", { class: "live", title: "Ativo agora" }) : null),
    el("div", { class: "meta" },
      el("div", { class: "nums" }, el("b", {}, brl(x.l_spend, 0)), el("span", {}, `${nf.format(Math.round(x.l_conv))} res.`), el("span", { class: t && lcpa > t ? "over" : "" }, lcpa ? brl(lcpa) : "sem resultado")),
      el("div", { class: "where" }, `${x.ndays || 0} dias com gasto${x.spend > 0 ? `, ${brl(x.spend, 0)} no período` : ", sem gasto no período"}`),
      el("div", { class: "where" }, x.campaigns.length > 1 ? `${x.campaigns.length} campanhas, ${x.n_ads} anúncios` : (x.campaigns[0] || "Sem campanha"))));
}

async function drawCreatives(view) {
  state.crPlat = state.crPlat || "meta";
  state.crFiltro = state.crFiltro || "todos";
  const holder = el("div");
  const platSeg = el("div", { class: "seg", role: "group", "aria-label": "Plataforma" },
    ["meta", "google"].map((p) => el("button", { type: "button", "aria-pressed": String(state.crPlat === p), onclick: () => { state.crPlat = p; drawClient("criativos"); } }, PLAT[p])));
  view.append(holder);
  let r;
  try { r = await api(`/api/clients/${state.id}/creatives?${qs({ platform: state.crPlat })}`); }
  catch (e) { holder.append(el("div", { class: "empty" }, el("strong", {}, "Não foi possível carregar"), e.message)); return; }
  const list = r.criativos;
  if (!list.length) { holder.append(el("div", { class: "empty" }, el("strong", {}, `Nenhum criativo do ${PLAT[state.crPlat]} ainda`), state.crPlat === "meta" ? "Os criativos aparecem quando a conta do Meta estiver conectada à central." : "Os anúncios aparecem depois do primeiro envio do script do Google Ads.")); return; }
  const count = (s) => list.filter((x) => x.situacao === s).length;
  const ativos = list.filter((x) => x.active).length;
  const filtros = [["todos", `Todos ${list.length}`], ["ativos", `Ativos ${ativos}`], ["validado", `Validados ${count("validado")}`], ["em_teste", `Em teste ${count("em_teste")}`], ["reprovado", `Reprovados ${count("reprovado")}`]];
  const grid = el("div", { class: "grid-cr" });
  const fill = () => {
    const f = state.crFiltro;
    const items = list.filter((x) => f === "todos" || (f === "ativos" ? x.active : x.situacao === f));
    grid.replaceChildren(...(items.length ? items.map((x) => creativeCard(x, state.crPlat, r.teto)) : [el("div", { class: "empty" }, "Nenhum criativo neste filtro.")]));
  };
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Situação" }, filtros.map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.crFiltro === k), onclick: (e) => { state.crFiltro = k; [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); fill(); } }, t)));
  holder.append(insightBox(`Criativos do ${PLAT[state.crPlat]}`, () => ({ criativos: list.slice(0, 60).map((x) => ({ nome: x.name, texto: (x.body || "").slice(0, 200), formato: x.kind, situacao: SIT[x.situacao], ativo: !!x.active, dias_no_ar: x.days, investimento_periodo: +x.spend.toFixed(2), resultados_periodo: x.conversions, investimento_total: +x.l_spend.toFixed(2), resultados_total: x.l_conv, campanhas: x.campaigns })) })));
  holder.append(el("div", { class: "bar" }, seg,
    el("span", { class: "count" }, r.teto && !r.teto_estimado ? `Teto por resultado ${brl(r.teto)}` : "Teto por campanha (defina um teto na Ficha para fixar)")),
    el("p", { class: "rule" }, "Os números do card são do criativo inteiro (90 dias guardados). Validado: 10 dias ou mais com gasto, investiu pelo menos 3 vezes o teto (no mínimo R$ 150), 5 resultados ou mais e custo dentro do teto. Reprovado: 5 dias ou mais com gasto, investiu 2 vezes o teto (no mínimo R$ 50) e o custo ficou 30% acima dele. O resto está em teste: ainda falta tempo, verba ou resultado para concluir. Sem teto na Ficha, a referência é o custo médio das campanhas onde ele rodou, mais 20%."),
    grid);
  fill();
}

async function openCreative(x, plat) {
  const close = () => { layer.remove(); document.removeEventListener("keydown", esc); };
  const esc = (e) => { if (e.key === "Escape") close(); };
  const body = el("div", { class: "drawer-body" }, el("p", { class: "dim" }, "Carregando…"));
  const layer = el("div", { class: "layer", onclick: (e) => { if (e.target === layer) close(); } },
    el("aside", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": "Criativo" },
      el("button", { class: "x", type: "button", onclick: close, "aria-label": "Fechar" }, "Fechar"),
      el("div", { class: "drawer-media" }, thumbOf(x, plat)),
      body));
  document.body.append(layer); document.addEventListener("keydown", esc);
  layer.querySelector(".x").focus();
  let r;
  try { r = await api(`/api/clients/${state.id}/creative?${qs({ platform: plat, k: x.k })}`); }
  catch (e) { body.replaceChildren(el("p", {}, e.message)); return; }
  const lcpa = x.l_conv ? x.l_spend / x.l_conv : null;
  const camps = new Map();
  for (const a of r.anuncios) { const k = a.campaign || "Sem campanha"; if (!camps.has(k)) camps.set(k, new Map()); const sets = camps.get(k); const s = a.adset || "Sem conjunto"; if (!sets.has(s)) sets.set(s, []); sets.get(s).push(a); }
  const cv = el("canvas"), tip = el("div", { class: "tip" });
  body.replaceChildren(
    el("div", { class: "drawer-sit" }, el("span", { class: `sit ${x.situacao}` }, SIT[x.situacao]), x.active ? el("span", { class: "st on" }, "Ativo agora") : el("span", { class: "st" }, "Parado")),
    x.body ? el("p", { class: "copy" }, x.body) : null,
    el("dl", { class: "kv" },
      el("div", {}, el("dt", {}, "No período"), el("dd", {}, brl(x.spend)), el("small", {}, `${nf.format(Math.round(x.conversions))} resultados`)),
      el("div", {}, el("dt", {}, "Desde o início"), el("dd", {}, brl(x.l_spend)), el("small", {}, `${nf.format(Math.round(x.l_conv))} resultados, ${lcpa ? brl(lcpa) + " cada" : "sem resultado"}`)),
      el("div", {}, el("dt", {}, "Dias no ar"), el("dd", {}, nf.format(x.days)), el("small", {}, x.first ? `de ${dataBR(x.first)} a ${dataBR(x.last)}` : "")),
      el("div", {}, el("dt", {}, "Teto do cliente"), el("dd", {}, r.teto ? brl(r.teto) : "sem teto"), el("small", {}, r.teto_estimado ? "estimado pela média da conta" : ""))),
    r.diario.length > 1 ? el("div", { class: "series sm" }, cv, tip) : null,
    el("h3", {}, "Onde ele roda"),
    el("div", { class: "tree" }, [...camps].map(([c, sets]) => el("details", { open: true },
      el("summary", {}, el("span", {}, c)),
      [...sets].map(([s, ads]) => el("details", { open: true, class: "set" },
        el("summary", {}, el("span", {}, s)),
        el("ul", {}, ads.map((a) => { const [t, cls] = adStatus(a.status === "ENABLED" ? "ACTIVE" : a.status); return el("li", {},
          el("span", { class: `st ${cls}` }, a.name),
          el("span", { class: "n" }, `${brl(a.spend, 0)} no período, ${nf.format(Math.round(a.conversions))} res.`)); }))))))));
  if (r.diario.length > 1) {
    const days = []; const m = new Map(r.diario.map((d) => [d.date, d]));
    for (let s = r.diario[0].date; s <= r.diario.at(-1).date; s = addDays(s, 1)) days.push(m.get(s) || { date: s, spend: 0, clicks: 0, conversions: 0 });
    mountSeries(cv, tip, days);
  }
}

function drawRivals(view) {
  const c = state.client, list = c.concorrentes || [];
  const wrap = el("div", { class: "rivals" });
  const reload = async () => { state.client = await api(`/api/clients/${c.id}`); await loadClients(); drawClient("concorrentes"); };
  const url = (u) => (/^https?:\/\//.test(u) ? u : null);
  const insta = (h) => (h ? `https://www.instagram.com/${encodeURIComponent(h.replace(/^@/, ""))}/` : null);
  function editor(k, row) {
    const f = (name, label, full) => { const i = name === "notes" ? el("textarea", { name }) : el("input", { name }); i.value = k[name] || ""; return el("label", { class: full ? "full" : "" }, label, i); };
    const kind = el("select", { name: "kind" }, el("option", { value: "direto" }, "Concorrente direto"), el("option", { value: "referencia" }, "Referência do nicho"));
    kind.value = k.kind || "direto";
    const form = el("form", { onsubmit: async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        if (k.id) await api(`/api/competitors/${k.id}`, { method: "PUT", body: JSON.stringify(body) });
        else await api(`/api/clients/${c.id}/competitors`, { method: "POST", body: JSON.stringify(body) });
        toast("Concorrente salvo"); await reload();
      } catch (err) { toast(err.message); }
    } },
      el("div", { class: "grid" }, f("name", "Nome"), el("label", {}, "Tipo", kind), f("website", "Site"), f("instagram", "Instagram"), f("facebook_page", "Link dos anúncios na Biblioteca da Meta", true), f("notes", "O que este concorrente está fazendo", true)),
      el("div", { class: "acts" },
        k.id ? el("button", { class: "link", type: "button", onclick: async () => { try { await api(`/api/competitors/${k.id}`, { method: "DELETE" }); toast("Concorrente removido"); await reload(); } catch (err) { toast(err.message); } } }, "Remover concorrente") : null,
        el("button", { class: "btn", type: "submit" }, "Salvar concorrente")));
    row.append(form);
    form.querySelector("input").focus();
  }
  for (const k of list) {
    const row = el("div", { class: "rival" });
    row.append(...[el("div", { class: "rival-top" },
      el("span", { class: "nm" }, k.name), el("span", { class: "kd" }, k.kind === "referencia" ? "referência do nicho" : "concorrente direto"),
      el("span", { class: "lk" },
        url(k.website) ? el("a", { class: "link", href: k.website, target: "_blank", rel: "noopener" }, "Site") : null,
        insta(k.instagram) ? el("a", { class: "link", href: insta(k.instagram), target: "_blank", rel: "noopener" }, k.instagram) : null,
        url(k.facebook_page) ? el("a", { class: "link", href: k.facebook_page, target: "_blank", rel: "noopener" }, "Anúncios ativos") : null,
        el("a", { class: "link", href: `#/c/${c.id}/mercado?k=${k.id}` }, "Criativos"),
        el("button", { class: "link", type: "button", onclick: (e) => { e.currentTarget.hidden = true; editor(k, row); } }, "Editar"))),
      k.notes ? el("p", { class: "nt" }, k.notes) : null].filter(Boolean));
    wrap.append(row);
  }
  const diretos = list.filter((k) => k.kind !== "referencia").length;
  const addRow = el("div", { class: "rival" });
  view.append(el("div", { class: "rivals-head" },
    el("p", {}, list.length ? `${diretos} ${diretos === 1 ? "concorrente direto" : "concorrentes diretos"} e ${list.length - diretos} ${list.length - diretos === 1 ? "referência" : "referências"} do nicho.` : "Nenhum concorrente cadastrado para este cliente."),
    el("div", { class: "acts" }, el("a", { class: "btn", href: `#/c/${c.id}/mercado` }, "Criativos do mercado"),
    list.length < 15 ? el("button", { class: "btn ghost", type: "button", onclick: (e) => { e.currentTarget.hidden = true; wrap.prepend(addRow); editor({}, addRow); } }, "Adicionar concorrente") : null)), wrap);
}

// ---------- Criativos do mercado (Biblioteca de Anúncios) ----------
const GOAL = { mensagem: "Mensagem", cadastro: "Cadastro", venda: "Venda", trafego: "Site", reconhecimento: "Marca" };
async function drawMarket(view) {
  const c = state.client, comps = c.concorrentes || [];
  const holder = el("div", { class: "market" }); view.append(holder);
  let r;
  try { r = await api(`/api/clients/${state.id}/market`); } catch (e) { holder.append(el("div", { class: "empty" }, e.message)); return; }
  const f = state.mk || (state.mk = { comp: state.query.k || "todos", fmt: "todos", min: 0, so: "validados" });
  if (state.query.k) f.comp = state.query.k;
  const ads = r.anuncios.map((a) => ({ ...a, validado: a.active && a.days_running >= 21 }));
  const pend = r.pedidos.find((p) => p.status === "pendente" || p.status === "processando");
  const last = r.pedidos.find((p) => p.status === "pronto");
  const pedir = el("button", { class: "btn", type: "button", disabled: pend ? true : null, onclick: async () => {
    try { await api(`/api/clients/${state.id}/market/request`, { method: "POST", body: JSON.stringify({ competitor_id: f.comp !== "todos" && f.comp !== "mercado" ? f.comp : null }) }); toast("Relatório pedido. Entrou na fila de varredura."); renderClient(); } catch (e) { toast(e.message); }
  } }, pend ? "Relatório na fila" : "Gerar relatório");
  holder.append(el("div", { class: "rivals-head" },
    el("p", {}, pend ? `Pedido feito em ${dataBR(pend.requested_at)} às ${pend.requested_at.slice(11, 16)} (UTC). A varredura lê a Biblioteca de Anúncios da Meta, separa o que roda há mais tempo e faz a engenharia reversa de cada um.`
      : last ? `Última varredura em ${dataBR(last.done_at)}. ${last.note || ""}` : "Nenhuma varredura feita ainda. O relatório busca na Biblioteca de Anúncios os concorrentes cadastrados e os maiores anunciantes do nicho."),
    pedir));
  const val = ads.filter((a) => a.validado);
  holder.append(el("div", { class: "kpis" }, [["Criativos lidos", ads.length], ["Validados (21 dias ou mais no ar)", val.length], ["Anunciantes", new Set(ads.map((a) => a.page_name)).size], ["Rodando agora", ads.filter((a) => a.active).length]].map(([t, n]) => el("div", {}, el("b", {}, nf.format(n)), el("span", {}, t)))));
  if (!ads.length) { holder.append(el("div", { class: "empty" }, el("strong", {}, "Sem criativos do mercado ainda"), "Clique em Gerar relatório.")); return; }
  const sel = (k, opts, label) => { const s = el("select", { "aria-label": label, onchange: (e) => { f[k] = e.target.value; fill(); } }, opts.map(([v, t]) => el("option", { value: v }, t))); s.value = f[k]; return el("label", { class: "flt" }, label, s); };
  const compOpts = [["todos", "Todos"], ["mercado", "Maiores do nicho (não cadastrados)"], ...comps.map((k) => [k.id, k.name])];
  const grid = el("div", { class: "grid-cr" });
  holder.append(el("div", { class: "bar" },
    sel("so", [["validados", "Top 10 validados"], ["todos", "Todos"]], "Mostrar"), sel("comp", compOpts, "Anunciante"),
    sel("fmt", [["todos", "Todos"], ["video", "Vídeo"], ["imagem", "Imagem"], ["carrossel", "Carrossel"]], "Formato"),
    sel("goal", [["todos", "Todos"], ...Object.entries(GOAL)], "Objetivo")));
  holder.append(insightBox("Criativos do mercado, engenharia reversa", () => ({ anuncios: ads.slice(0, 40).map((a) => ({ anunciante: a.page_name, dias_no_ar: a.days_running, ativo: !!a.active, variacoes: a.variations, formato: a.media_type, objetivo: a.goal, texto: (a.body || "").slice(0, 300), gancho: a.hook })) })));
  holder.append(grid);
  function fill() {
    let L = ads.filter((a) => (f.comp === "todos" || (f.comp === "mercado" ? !a.competitor_id : a.competitor_id === f.comp)) && (f.fmt === "todos" || a.media_type === f.fmt) && (!f.goal || f.goal === "todos" || a.goal === f.goal));
    if (f.so === "validados") L = L.filter((a) => a.validado).slice(0, 10);
    grid.replaceChildren(...(L.length ? L.map((a, i) => marketCard(a, f.so === "validados" ? i + 1 : null)) : [el("div", { class: "empty" }, "Nada neste filtro.")]));
  }
  fill();
}
function marketThumb(a) {
  if (a.media_url) return el("img", { src: `/mkt/${state.id}/${a.source}/${encodeURIComponent(a.ad_id)}`, alt: "", loading: "lazy", onerror: (e) => e.target.replaceWith(el("div", { class: "tthumb" }, el("span", {}, a.hook || a.body || a.page_name))) });
  return el("div", { class: "tthumb" }, el("span", {}, (a.hook || a.body || a.page_name || "").slice(0, 160)));
}
function marketCard(a, rank) {
  return el("button", { class: `cr ${a.validado ? "validado" : "em_teste"}`, type: "button", onclick: () => openMarket(a) },
    el("div", { class: "thumb" }, marketThumb(a), rank ? el("span", { class: "rank" }, String(rank)) : null, el("span", { class: `sit ${a.validado ? "validado" : "em_teste"}` }, `${a.days_running} dias no ar`), a.active ? el("span", { class: "live", title: "Rodando agora" }) : null),
    el("div", { class: "meta" }, el("div", { class: "nums" }, el("b", {}, a.page_name || "Anunciante"), el("span", {}, [a.media_type, GOAL[a.goal]].filter(Boolean).join(", "))),
      el("div", { class: "where" }, a.variations > 1 ? `${a.variations} variações rodando` : a.competitor_name || "maior do nicho")));
}
function openMarket(a) {
  const close = () => { layer.remove(); document.removeEventListener("keydown", esc); };
  const esc = (e) => { if (e.key === "Escape") close(); };
  const roteiro = el("div", { class: "insight-out", hidden: true });
  const gen = el("button", { class: "btn", type: "button", onclick: async () => {
    gen.disabled = true; gen.textContent = "Escrevendo o roteiro…"; roteiro.hidden = false; roteiro.replaceChildren(el("p", { class: "dim" }, "Cruzando a estrutura do anúncio com a ficha do cliente."));
    try { const r = await api(`/api/clients/${state.id}/market/script`, { method: "POST", body: JSON.stringify({ ad_id: a.ad_id }) }); roteiro.replaceChildren(mdBlock(r.texto)); }
    catch (e) { roteiro.replaceChildren(el("p", { class: "over" }, e.message)); }
    gen.disabled = false; gen.textContent = "Gerar outro roteiro";
  } }, "Gerar roteiro de vídeo para o cliente");
  const layer = el("div", { class: "layer", onclick: (e) => { if (e.target === layer) close(); } },
    el("aside", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": "Criativo do mercado" },
      el("button", { class: "x", type: "button", onclick: close, "aria-label": "Fechar" }, "Fechar"),
      el("div", { class: "drawer-media" }, marketThumb(a)),
      el("div", { class: "drawer-body" },
        el("div", { class: "drawer-sit" }, el("span", { class: `sit ${a.validado ? "validado" : "em_teste"}` }, a.validado ? "Validado pelo tempo no ar" : "Em teste"), a.active ? el("span", { class: "st on" }, "Rodando agora") : el("span", { class: "st" }, "Parado")),
        el("dl", { class: "kv" },
          el("div", {}, el("dt", {}, "Anunciante"), el("dd", {}, a.page_name || ""), el("small", {}, a.competitor_name ? (a.competitor_kind === "referencia" ? "referência cadastrada" : "concorrente cadastrado") : "maior do nicho")),
          el("div", {}, el("dt", {}, "No ar desde"), el("dd", {}, dataBR(a.started)), el("small", {}, `${a.days_running} dias`)),
          el("div", {}, el("dt", {}, "Variações"), el("dd", {}, String(a.variations)), el("small", {}, a.platforms || "")),
          el("div", {}, el("dt", {}, "Objetivo"), el("dd", {}, GOAL[a.goal] || "não identificado"), el("small", {}, a.media_type || ""))),
        a.snapshot_url ? el("p", {}, el("a", { class: "link", href: a.snapshot_url, target: "_blank", rel: "noopener" }, a.media_type === "video" ? "Assistir ao vídeo na Biblioteca de Anúncios" : "Abrir o anúncio na Biblioteca de Anúncios")) : null,
        a.hook ? el("div", { class: "hookq" }, el("h3", {}, "Gancho"), el("p", {}, a.hook)) : null,
        a.body ? el("div", {}, el("h3", {}, "Texto do anúncio"), el("p", { class: "copy" }, a.body)) : null,
        a.analysis ? el("div", {}, el("h3", {}, "Por que funciona (engenharia reversa)"), mdBlock(a.analysis)) : null,
        el("div", { class: "insight-box" }, gen, roteiro))));
  document.body.append(layer); document.addEventListener("keydown", esc);
  layer.querySelector(".x").focus();
}

// ---------- Ficha ----------
const SECOES = [
  ["Empresa", [["name", "Nome do cliente"], ["legal_name", "Razão social"], ["cnpj", "CNPJ"], ["segment", "Nicho ou segmento"], ["city", "Cidade"], ["state", "UF", { maxlength: 2 }], ["service_area", "Região de atendimento", { full: true }]]],
  ["Contrato", [["status", "Situação", { select: STATUS }], ["start_date", "Data de entrada", { type: "date" }], ["end_date", "Data de saída", { type: "date" }], ["monthly_fee", "Fee mensal (R$)", { type: "number", step: "0.01" }], ["services", "Serviços contratados", { full: true }]]],
  ["Contato e presença", [["contact_name", "Responsável"], ["contact_phone", "Telefone"], ["contact_email", "E-mail", { type: "email" }], ["website", "Site"], ["instagram", "Instagram"], ["gmb_url", "Google Meu Negócio"]]],
  ["Contas de anúncio", [["meta_ad_account", "Conta de anúncios Meta"], ["google_ads_id", "ID do Google Ads"], ["cost_ceiling", "Teto de custo por resultado (R$)", { type: "number", step: "0.01" }]]],
  ["Negócio", [["avg_ticket", "Ticket médio (R$)", { type: "number", step: "0.01" }], ["audience", "Quem compra", { area: true }], ["pains", "Principais dores do público", { area: true }], ["objections", "Objeções mais comuns", { area: true }], ["differentials", "Diferenciais", { area: true }], ["proofs", "Provas: depoimentos, números, casos, tempo de mercado", { area: true }], ["restrictions", "O que não pode ser dito e regras do setor", { area: true }], ["notes", "Observações internas", { area: true }]]],
];
function drawFicha(view) {
  const c = state.client, novo = !c.id;
  const field = ([k, label, o = {}]) => {
    let i;
    if (o.select) { i = el("select", { name: k }, Object.entries(o.select).map(([v, t]) => el("option", { value: v }, t))); i.value = c[k] || "ativo"; }
    else if (o.area) { i = el("textarea", { name: k }); i.value = c[k] ?? ""; }
    else { i = el("input", { name: k, type: o.type || "text", step: o.step, maxlength: o.maxlength, required: k === "name" }); i.value = c[k] ?? ""; }
    return el("label", { class: o.full || o.area ? "full" : "" }, label, i);
  };
  const form = el("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      if (novo) { const r = await api("/api/clients", { method: "POST", body: JSON.stringify(body) }); toast("Cliente cadastrado"); await loadClients(); go(r.id, "ficha"); }
      else { await api(`/api/clients/${c.id}`, { method: "PUT", body: JSON.stringify(body) }); state.client = await api(`/api/clients/${c.id}`); toast("Ficha salva"); await loadClients(); drawClient("ficha"); }
    } catch (err) { toast(err.message); }
  } },
    SECOES.map(([t, fields]) => el("section", {}, el("h2", {}, t), el("div", { class: "grid" }, fields.map(field)))),
    el("div", { class: "form-acts" }, el("button", { class: "btn", type: "submit" }, novo ? "Cadastrar cliente" : "Salvar ficha")));
  if (!novo) view.append(googleLink(c));
  view.append(form);
}

// Conexão do Google Ads: a chave vem dentro do script e vai direto para a área de transferência
function googleLink(c) {
  const status = el("p", { class: "integ-st" }, "Verificando conexão…");
  const box = el("textarea", { class: "integ-code", readonly: true, hidden: true, spellcheck: "false", "aria-label": "Script do Google Ads" });
  const show = el("button", { class: "btn ghost", type: "button", hidden: true, onclick: () => { box.hidden = !box.hidden; show.textContent = box.hidden ? "Mostrar script" : "Esconder script"; } }, "Mostrar script");
  const gen = el("button", { class: "btn", type: "button", onclick: async () => {
    if (gen.dataset.ok && !gen.dataset.confirm) { gen.dataset.confirm = "1"; gen.textContent = "Gerar nova chave? A antiga para de funcionar"; return; }
    try {
      const r = await api(`/api/clients/${c.id}/integrations/google`, { method: "POST", body: "{}" });
      box.value = r.script; show.hidden = false; delete gen.dataset.confirm; gen.textContent = "Gerar nova chave";
      try { await navigator.clipboard.writeText(r.script); toast("Script copiado. Cole no Google Ads."); }
      catch { box.hidden = false; box.select(); toast("Copie o script selecionado."); }
      status.textContent = "Chave nova gerada. Aguardando o primeiro envio do Google Ads.";
    } catch (e) { toast(e.message); }
  } }, "Gerar e copiar script");
  api(`/api/clients/${c.id}/integrations/google`).then((r) => {
    if (!r.conectado) { status.textContent = "Ainda não conectado."; return; }
    gen.dataset.ok = "1"; gen.textContent = "Gerar nova chave";
    status.textContent = r.last_used ? `Conectado${r.account ? `, conta ${r.account}` : ""}. Último envio em ${dataBR(r.last_used)} às ${r.last_used.slice(11, 16)} (UTC).` : "Chave gerada. Aguardando o primeiro envio do Google Ads.";
  }).catch(() => { status.textContent = "Não foi possível ver a conexão."; });
  return el("section", { class: "integ" },
    el("h2", {}, "Google Ads"),
    el("p", { class: "integ-how" }, "No Google Ads: Ferramentas, Ações em massa, Scripts. Crie um script, cole, autorize e programe para rodar diariamente."),
    status, el("div", { class: "integ-acts" }, gen, show), box);
}

// ---------- Início ----------
document.addEventListener("DOMContentLoaded", async () => {
  try { const me = await api("/api/me"); $("#who").textContent = me.email; }
  catch { $("#stage").replaceChildren(el("div", { class: "empty" }, el("strong", {}, "Sem acesso"), "Sua sessão expirou. Recarregue a página para entrar de novo.")); return; }
  $("#conta").addEventListener("click", () => { const p = $("#conta-painel"); p.hidden = !p.hidden; $("#conta").setAttribute("aria-expanded", String(!p.hidden)); if (!p.hidden) $("#busca").focus(); });
  $("#busca").addEventListener("input", (e) => { state.busca = e.target.value; drawPicker(); });
  $("#novo").addEventListener("click", () => { closePicker(); location.hash = "#/c/novo"; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePicker(); });
  document.addEventListener("click", (e) => { if (!$("#conta-painel").hidden && !e.target.closest(".picker")) closePicker(); });
  window.addEventListener("hashchange", route);
  await loadClients();
  route();
});


// ---------- Comando: esfera de voz, números do dia e clientes ----------
const COMANDO = { hist: [], mudo: (() => { try { return localStorage.getItem("si-mudo") === "1"; } catch { return false; } })() };
function drawCommand(stage) {
  stopLive();
  const iso = (d) => d.toISOString().slice(0, 10);
  const hoje = iso(new Date(Date.now() - 3 * 3600000));
  const d7 = iso(new Date(Date.parse(hoje) - 6 * 86400000));
  const left = el("aside", { class: "cmd-side cmd-left" }, el("p", { class: "cmd-load" }, "Carregando números"));
  const right = el("aside", { class: "cmd-side cmd-right" }, el("p", { class: "cmd-load" }, "Carregando clientes"));
  const cv = el("canvas", { class: "cmd-orb", "aria-hidden": "true" });
  const estado = el("div", { class: "cmd-state", role: "status" }, "Toque na esfera ou no microfone e fale");
  const resposta = el("div", { class: "cmd-answer", "aria-live": "polite" });
  const input = el("textarea", { rows: "1", placeholder: "Pergunte sobre qualquer conta", "aria-label": "Mensagem para o assistente" });
  const mic = el("button", { type: "button", class: "cmd-mic", "aria-label": "Gravar áudio", title: "Gravar áudio" }, el("span", {}));
  const enviar = el("button", { type: "button", class: "cmd-send" }, "Enviar");
  const som = el("button", { type: "button", class: "cmd-sound", "aria-pressed": String(!COMANDO.mudo) }, COMANDO.mudo ? "Voz desligada" : "Voz ligada");
  const center = el("section", { class: "cmd-center" },
    el("button", { type: "button", class: "cmd-orbwrap", "aria-label": "Falar com o assistente", onclick: () => toggleRec() }, cv),
    estado, resposta);
  const bar = el("div", { class: "cmd-bar" }, mic, input, enviar, som);
  stage.replaceChildren(el("div", { class: "cmd" }, left, center, right, bar));

  // Esfera: pontos numa casca que gira e pulsa com a voz
  const ctx = cv.getContext("2d");
  const N = 1100, pts = [];
  for (let i = 0; i < N; i++) { const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), t = i * 2.39996; pts.push([Math.cos(t) * r, y, Math.sin(t) * r, Math.random() * 6.28]); }
  let level = 0, target = 0, mode = "idle", raf = 0, an = null, buf = null, t0 = performance.now();
  function frame(now) {
    const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const t = (now - t0) / 1000;
    if (an) { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); target = Math.min(1, m / 60); }
    else if (mode === "falando") target = 0.35 + 0.3 * Math.abs(Math.sin(t * 7)) * Math.abs(Math.sin(t * 2.3));
    else if (mode === "pensando") target = 0.2 + 0.15 * Math.sin(t * 4);
    else target = 0.06 + 0.04 * Math.sin(t * 1.2);
    level += (target - level) * 0.18;
    const R = Math.min(W, H) * 0.34, cx = W / 2, cy = H / 2, ry = t * (calm ? 0.05 : 0.25), cs = Math.cos(ry), sn = Math.sin(ry);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * (1.1 + level));
    g.addColorStop(0, `rgba(254,57,4,${0.18 + level * 0.35})`); g.addColorStop(0.45, "rgba(0,22,57,.35)"); g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.6, 0, 6.29); ctx.fill();
    for (const [x, y, z, ph] of pts) {
      const wob = 1 + level * 0.35 * Math.sin(ph + t * 5 + y * 3);
      const X = (x * cs - z * sn) * wob, Z = (x * sn + z * cs) * wob, Y = y * wob;
      const d = (Z + 1.4) / 2.4;
      const hot = Math.max(0, 1 - Math.hypot(X, Y) * 1.2) * level;
      ctx.fillStyle = `rgba(${240 + 14 * hot | 0},${235 - 170 * hot | 0},${232 - 220 * hot | 0},${0.12 + d * 0.75})`;
      ctx.fillRect(cx + X * R, cy + Y * R, 0.6 + d * 1.6, 0.6 + d * 1.6);
    }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  const setMode = (m, txt) => { mode = m; estado.textContent = txt; center.dataset.mode = m; };

  // Voz de saída
  const falar = (texto) => {
    if (COMANDO.mudo || !("speechSynthesis" in window)) return setMode("idle", "Pronto");
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(texto.replace(/[#*_`>]/g, "").replace(/R\$\s?/g, "reais ").slice(0, 1800));
    u.lang = "pt-BR"; const v = speechSynthesis.getVoices().find((x) => x.lang === "pt-BR"); if (v) u.voice = v;
    u.onend = u.onerror = () => setMode("idle", "Pronto");
    setMode("falando", "Respondendo"); speechSynthesis.speak(u);
  };
  som.addEventListener("click", () => {
    COMANDO.mudo = !COMANDO.mudo; try { localStorage.setItem("si-mudo", COMANDO.mudo ? "1" : "0"); } catch {}
    som.textContent = COMANDO.mudo ? "Voz desligada" : "Voz ligada"; som.setAttribute("aria-pressed", String(!COMANDO.mudo));
    if (COMANDO.mudo && "speechSynthesis" in window) { speechSynthesis.cancel(); setMode("idle", "Pronto"); }
  });

  // Pergunta ao assistente
  async function perguntar(texto) {
    texto = texto.trim(); if (!texto) return;
    resposta.replaceChildren(el("p", { class: "cmd-q" }, texto));
    setMode("pensando", "Analisando as contas");
    try {
      const r = await api("/api/assistente", { method: "POST", body: JSON.stringify({ texto, historico: COMANDO.hist }) });
      COMANDO.hist.push({ q: texto, a: r.texto }); COMANDO.hist = COMANDO.hist.slice(-6);
      resposta.replaceChildren(el("p", { class: "cmd-q" }, texto), mdBlock(r.texto));
      falar(r.texto);
    } catch (e) { setMode("idle", e.message); }
  }
  const sendText = () => { const t = input.value; input.value = ""; perguntar(t); };
  enviar.addEventListener("click", sendText);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendText(); } });

  // Gravação: até 60 segundos, convertida em WAV 16 kHz para a transcrição
  let rec = null, stream = null, chunks = [], timer = 0, actx = null;
  async function toggleRec() {
    if (rec) { rec.stop(); return; }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { return setMode("idle", "Libere o microfone no navegador para falar"); }
    actx = new AudioContext(); an = actx.createAnalyser(); an.fftSize = 512; buf = new Uint8Array(an.fftSize);
    actx.createMediaStreamSource(stream).connect(an);
    chunks = []; rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      clearTimeout(timer); stream.getTracks().forEach((t) => t.stop()); an = null; rec = null; mic.classList.remove("on");
      setMode("pensando", "Transcrevendo");
      try {
        const audio = await wav16k(new Blob(chunks), actx); actx.close();
        const r = await api("/api/voz", { method: "POST", body: JSON.stringify({ audio }) });
        if (!r.texto) return setMode("idle", "Não ouvi nada. Tente de novo.");
        perguntar(r.texto);
      } catch (e) { setMode("idle", e.message || "Falha ao transcrever"); }
    };
    rec.start(); mic.classList.add("on"); setMode("ouvindo", "Ouvindo. Toque de novo para enviar");
    timer = setTimeout(() => rec && rec.stop(), 60000);
  }
  mic.addEventListener("click", toggleRec);
  state.live.push(() => { cancelAnimationFrame(raf); if (rec) { rec.onstop = null; rec.stop(); } if (stream) stream.getTracks().forEach((t) => t.stop()); if ("speechSynthesis" in window) speechSynthesis.cancel(); });

  // Painéis: números de hoje e dos últimos 7 dias, e clientes ordenados por investimento
  (async () => {
    let dh, d7r;
    try { [dh, d7r] = await Promise.all([api(`/api/overview?since=${hoje}&until=${hoje}`), api(`/api/overview?since=${d7}&until=${hoje}`)]); }
    catch (e) { left.replaceChildren(el("p", { class: "cmd-load" }, e.message)); right.replaceChildren(); return; }
    const soma = (list) => list.reduce((t, r) => ({ spend: t.spend + (r.spend || 0), conv: t.conv + (r.conversions || 0) }), { spend: 0, conv: 0 });
    const H = soma(dh.atual), S = soma(d7r.atual), A = soma(d7r.anterior);
    const cpl = (x) => (x.conv ? x.spend / x.conv : null);
    const stat = (label, value, sub, bad) => el("div", { class: "cmd-stat" }, el("small", {}, label), el("b", { class: bad ? "over" : "" }, value), sub ? el("span", {}, sub) : null);
    const varTxt = (a, b) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / b) * 100)}% x semana anterior` : "");
    const por = new Map();
    for (const c of d7r.clientes) por.set(c.id, { ...c, s: 0, v: 0, ps: 0, pv: 0, hs: 0 });
    for (const r of d7r.atual) { const c = por.get(r.client_id); if (c) { c.s += r.spend || 0; c.v += r.conversions || 0; } }
    for (const r of d7r.anterior) { const c = por.get(r.client_id); if (c) { c.ps += r.spend || 0; c.pv += r.conversions || 0; } }
    for (const r of dh.atual) { const c = por.get(r.client_id); if (c) c.hs += r.spend || 0; }
    const lista = [...por.values()].filter((c) => c.status === "ativo").sort((a, b) => b.s - a.s);
    const alertas = [];
    for (const c of lista) {
      if (c.s > 0 && !c.v) alertas.push(`${c.name}: ${brl(c.s, 0)} em 7 dias sem resultado`);
      const a = c.v ? c.s / c.v : null, b = c.pv ? c.ps / c.pv : null;
      if (a && b && a > b * 1.3) alertas.push(`${c.name}: custo por resultado subiu de ${brl(b)} para ${brl(a)}`);
    }
    left.replaceChildren(
      el("h3", {}, "Hoje"),
      stat("Investido", brl(H.spend, 0)), stat("Resultados", nf.format(Math.round(H.conv))), stat("Custo por resultado", cpl(H) ? brl(cpl(H)) : "sem resultado"),
      el("h3", {}, "Últimos 7 dias"),
      stat("Investido", brl(S.spend, 0), varTxt(S.spend, A.spend)), stat("Resultados", nf.format(Math.round(S.conv)), varTxt(S.conv, A.conv)),
      stat("Custo por resultado", cpl(S) ? brl(cpl(S)) : "sem resultado", cpl(A) && cpl(S) ? `antes ${brl(cpl(A))}` : "", cpl(A) && cpl(S) > cpl(A) * 1.3),
      el("h3", {}, "Alertas"),
      alertas.length ? el("ul", { class: "cmd-alerts" }, alertas.slice(0, 6).map((t) => el("li", {}, t))) : el("p", { class: "cmd-load" }, "Nenhum alerta agora"));
    right.replaceChildren(el("h3", {}, "Clientes ativos"), el("ul", { class: "cmd-clients" }, lista.map((c) => {
      const a = c.v ? c.s / c.v : null, b = c.pv ? c.ps / c.pv : null, pior = a && b && a > b * 1.3, semres = c.s > 0 && !c.v;
      return el("li", {}, el("a", { href: `#/c/${c.id}/inteligencia` },
        el("span", { class: `dot ${pior || semres ? "warn" : c.s ? "on" : ""}` }),
        el("span", { class: "nm" }, c.name),
        el("span", { class: "cpl" }, c.s ? (a ? brl(a) : "sem resultado") : "sem gasto"),
        el("small", {}, c.s ? `${brl(c.s, 0)} em 7 dias${c.hs ? `, ${brl(c.hs, 0)} hoje` : ""}` : "sem investimento em 7 dias")));
    })));
  })();
}

// Converte a gravação em WAV mono 16 kHz, em base64
async function wav16k(blob, actx) {
  const dec = await actx.decodeAudioData(await blob.arrayBuffer());
  const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
  const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE"); w(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, 16000, true); out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, "data"); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  const bytes = new Uint8Array(out.buffer); let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return btoa(bin);
}
