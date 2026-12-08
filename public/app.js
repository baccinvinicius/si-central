"use strict";
// Painel da Central SI Digital. Todo texto vindo do banco entra na página como texto (textContent), nunca como HTML.

const $ = (s, el = document) => el.querySelector(s);
const state = { filtro: "", busca: "", lista: [], atual: null };

async function api(path, opts = {}) {
  const r = await fetch(path, {
    ...opts,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.erro || "Falha na operação");
  return body;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2600);
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

const fmtData = (d) => (d ? d.split("-").reverse().join("/") : "");
const STATUS = { ativo: "Ativo", pausado: "Pausado", encerrado: "Encerrado" };

// ---------- Lista ----------
async function carregarLista() {
  const q = state.filtro ? `?status=${encodeURIComponent(state.filtro)}` : "";
  state.lista = await api(`/api/clients${q}`);
  desenharLista();
}

function desenharLista() {
  const ul = $("#lista");
  ul.replaceChildren();
  const b = state.busca.toLowerCase();
  const itens = state.lista.filter((c) => !b || (c.name || "").toLowerCase().includes(b) || (c.segment || "").toLowerCase().includes(b));
  if (!itens.length) {
    ul.append(el("li", { class: "vazio" }, "Nenhum cliente aqui ainda."));
    return;
  }
  for (const c of itens) {
    ul.append(
      el("li", { class: state.atual === c.id ? "sel" : "", onclick: () => abrir(c.id) },
        el("div", { class: "n" }, c.name),
        el("div", { class: "m" },
          el("span", { class: `tag ${c.status}` }, STATUS[c.status] || c.status),
          c.segment ? el("span", {}, c.segment) : null,
          c.start_date ? el("span", {}, `desde ${fmtData(c.start_date)}`) : null,
          el("span", {}, `${c.competitors} concorrentes`)))
    );
  }
}

// ---------- Ficha ----------
const SECOES = [
  ["Empresa", [
    ["name", "Nome do cliente *"], ["legal_name", "Razão social"], ["cnpj", "CNPJ"], ["segment", "Nicho ou segmento"],
    ["city", "Cidade"], ["state", "UF", { maxlength: 2 }], ["service_area", "Região de atendimento", { full: true }],
  ]],
  ["Contrato", [
    ["status", "Situação", { select: STATUS }], ["start_date", "Data de entrada", { type: "date" }],
    ["end_date", "Data de saída", { type: "date" }], ["monthly_fee", "Fee mensal (R$)", { type: "number", step: "0.01" }],
    ["services", "Serviços contratados", { full: true }],
  ]],
  ["Contato e presença digital", [
    ["contact_name", "Responsável"], ["contact_phone", "Telefone"], ["contact_email", "E-mail", { type: "email" }],
    ["website", "Site"], ["instagram", "Instagram"], ["gmb_url", "Google Meu Negócio"],
    ["meta_ad_account", "Conta de anúncios Meta"], ["google_ads_id", "ID do Google Ads"],
  ]],
  ["Negócio", [
    ["avg_ticket", "Ticket médio (R$)", { type: "number", step: "0.01" }],
    ["audience", "Público: quem compra", { area: true, full: true }],
    ["pains", "Principais dores do público", { area: true, full: true }],
    ["objections", "Objeções mais comuns", { area: true, full: true }],
    ["differentials", "Diferenciais", { area: true, full: true }],
    ["proofs", "Provas: depoimentos, números, cases, tempo de mercado", { area: true, full: true }],
    ["restrictions", "Restrições: o que não pode ser dito, regras do setor", { area: true, full: true }],
    ["notes", "Observações internas", { area: true, full: true }],
  ]],
];

function campo([k, rotulo, o = {}], dados) {
  let input;
  const v = dados[k] ?? "";
  if (o.select) {
    input = el("select", { name: k }, ...Object.entries(o.select).map(([val, txt]) => el("option", { value: val }, txt)));
    input.value = v || "ativo";
  } else if (o.area) {
    input = el("textarea", { name: k });
    input.value = v;
  } else {
    input = el("input", { name: k, type: o.type || "text", step: o.step, maxlength: o.maxlength });
    input.value = v;
  }
  return el("label", { class: o.full ? "full" : "" }, rotulo, input);
}

function desenharFicha(dados) {
  const painel = $("#painel");
  painel.replaceChildren();
  const novo = !dados.id;
  const form = el("form", { id: "ficha" });
  for (const [titulo, campos] of SECOES) {
    form.append(el("div", { class: "card" }, el("h2", {}, titulo), el("div", { class: "grid" }, campos.map((c) => campo(c, dados)))));
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); salvar(dados.id); });

  painel.append(
    el("div", { class: "head" },
      el("div", {},
        el("h1", {}, novo ? "Novo cliente" : dados.name),
        novo ? null : el("div", { class: "sub" }, `${STATUS[dados.status] || ""}${dados.start_date ? ` · cliente desde ${fmtData(dados.start_date)}` : ""}`)),
      el("div", { class: "actions" }, el("button", { class: "btn primary", type: "submit", form: "ficha" }, novo ? "Cadastrar" : "Salvar alterações"))),
    form
  );
  if (!novo) painel.append(desenharConcorrentes(dados));
}

async function salvar(id) {
  const fd = new FormData($("#ficha"));
  const body = Object.fromEntries(fd.entries());
  try {
    if (id) {
      await api(`/api/clients/${id}`, { method: "PUT", body: JSON.stringify(body) });
      toast("Ficha salva");
      await carregarLista();
      await abrir(id);
    } else {
      const r = await api("/api/clients", { method: "POST", body: JSON.stringify(body) });
      toast("Cliente cadastrado");
      await carregarLista();
      await abrir(r.id);
    }
  } catch (e) { toast(e.message); }
}

// ---------- Concorrentes ----------
function linhaConcorrente(c, clienteId) {
  const f = (k, rot, attrs = {}) => {
    const i = el("input", { name: k, ...attrs });
    i.value = c[k] || "";
    return el("label", {}, rot, i);
  };
  const tipo = el("select", { name: "kind" }, el("option", { value: "direto" }, "Direto"), el("option", { value: "referencia" }, "Referência do nicho"));
  tipo.value = c.kind || "direto";
  const linha = el("div", { class: "comp" },
    f("name", "Nome"), el("label", {}, "Tipo", tipo), f("website", "Site"), f("instagram", "Instagram"), f("facebook_page", "Página do Facebook"),
    el("div", { class: "actions" },
      el("button", { class: "btn", type: "button", onclick: () => salvarConcorrente(linha, c.id, clienteId) }, c.id ? "Salvar" : "Adicionar"),
      c.id ? el("button", { class: "btn danger", type: "button", onclick: () => removerConcorrente(c.id, clienteId) }, "Remover") : null));
  return linha;
}

function desenharConcorrentes(dados) {
  const lista = dados.concorrentes || [];
  const card = el("div", { class: "card" },
    el("h2", {}, "Concorrentes", el("span", { class: "count" }, `${lista.length} de até 10 diretos + referências`)));
  for (const c of lista) card.append(linhaConcorrente(c, dados.id));
  if (lista.length < 15) card.append(linhaConcorrente({}, dados.id));
  return card;
}

async function salvarConcorrente(linha, id, clienteId) {
  const body = {};
  for (const i of linha.querySelectorAll("input,select")) body[i.name] = i.value;
  try {
    if (id) await api(`/api/competitors/${id}`, { method: "PUT", body: JSON.stringify(body) });
    else await api(`/api/clients/${clienteId}/competitors`, { method: "POST", body: JSON.stringify(body) });
    toast("Concorrente salvo");
    await abrir(clienteId);
    await carregarLista();
  } catch (e) { toast(e.message); }
}

async function removerConcorrente(id, clienteId) {
  try {
    await api(`/api/competitors/${id}`, { method: "DELETE" });
    toast("Concorrente removido");
    await abrir(clienteId);
    await carregarLista();
  } catch (e) { toast(e.message); }
}

async function abrir(id) {
  state.atual = id;
  desenharLista();
  try { desenharFicha(await api(`/api/clients/${id}`)); } catch (e) { toast(e.message); }
}

// ---------- Início ----------
document.addEventListener("DOMContentLoaded", async () => {
  try {
    const me = await api("/api/me");
    $("#who").textContent = me.email;
  } catch { $("#who").textContent = "Sem acesso"; return; }
  for (const b of document.querySelectorAll(".chip")) {
    b.addEventListener("click", () => {
      document.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === b));
      state.filtro = b.dataset.f;
      carregarLista();
    });
  }
  $("#busca").addEventListener("input", (e) => { state.busca = e.target.value; desenharLista(); });
  $("#novo").addEventListener("click", () => { state.atual = null; desenharLista(); desenharFicha({ status: "ativo" }); });
  carregarLista();
});
