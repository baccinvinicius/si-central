// Central SI Digital: API e entrega do painel.
// Segurança: o acesso passa pelo Cloudflare Access. Este Worker confere o token
// do Access em toda requisição e recusa qualquer uma sem token válido (fecha por padrão).

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string; // ex.: sidigital.cloudflareaccess.com
  ACCESS_AUD: string;         // tag AUD da aplicação no Access
  BOOTSTRAP_ADMIN: string;    // e-mail do administrador geral
}

type Role = "admin_geral" | "admin_agencia" | "equipe" | "cliente";
interface User { id: string; agency_id: string; email: string; name: string | null; role: Role; client_id: string | null; active: number }

const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  "Cache-Control": "no-store",
};

function withHeaders(res: Response): Response {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

function json(data: unknown, status = 200): Response {
  return withHeaders(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } }));
}
const fail = (status: number, msg: string) => json({ erro: msg }, status);

// ---------- Verificação do token do Cloudflare Access (RS256) ----------
let jwksCache: { keys: JsonWebKey[]; at: number } | null = null;

function b64urlToBytes(s: string): Uint8Array {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function getKeys(env: Env): Promise<JsonWebKey[]> {
  if (jwksCache && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("jwks");
  const body = (await r.json()) as { keys: JsonWebKey[] };
  jwksCache = { keys: body.keys, at: Date.now() };
  return body.keys;
}

async function verifyAccess(req: Request, env: Env): Promise<string | null> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null; // sem configuração, ninguém entra
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (header.alg !== "RS256") return null;
  const keys = await getKeys(env);
  const jwk = keys.find((k: any) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  if (typeof payload.email !== "string") return null;
  return payload.email.toLowerCase();
}

async function loadUser(email: string, env: Env): Promise<User | null> {
  let u = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<User>();
  if (!u && env.BOOTSTRAP_ADMIN && email === env.BOOTSTRAP_ADMIN.toLowerCase()) {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, agency_id, email, name, role) VALUES (?, 'si-digital', ?, 'Administrador', 'admin_geral')").bind(id, email).run();
    u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>();
  }
  if (!u || !u.active) return null;
  await env.DB.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ? AND (last_login IS NULL OR last_login < datetime('now','-10 minutes'))").bind(u.id).run();
  return u;
}

async function audit(env: Env, req: Request, u: User | null, email: string | null, action: string, entity?: string, entityId?: string, detail?: unknown) {
  const cf = (req as any).cf || {};
  await env.DB.prepare("INSERT INTO audit_log (agency_id, user_email, action, entity, entity_id, detail, ip, country) VALUES (?,?,?,?,?,?,?,?)")
    .bind(u?.agency_id ?? null, email, action, entity ?? null, entityId ?? null, detail ? JSON.stringify(detail).slice(0, 4000) : null,
      req.headers.get("CF-Connecting-IP"), cf.country ?? null)
    .run();
}

// ---------- Validação de entrada ----------
const CLIENT_FIELDS: Record<string, number> = {
  name: 160, legal_name: 200, cnpj: 20, segment: 120, city: 120, state: 2, service_area: 300, website: 300, instagram: 120,
  gmb_url: 400, contact_name: 120, contact_phone: 30, contact_email: 160, meta_ad_account: 60, google_ads_id: 30,
  services: 600, audience: 2000, pains: 2000, objections: 2000, differentials: 2000, proofs: 2000, restrictions: 2000,
  notes: 4000, status: 10, start_date: 10, end_date: 10,
};
const NUMERIC_FIELDS = ["monthly_fee", "avg_ticket", "cost_ceiling"];
const COMP_FIELDS: Record<string, number> = { name: 160, kind: 12, website: 300, instagram: 120, facebook_page: 300, domain: 200, notes: 2000 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clean(input: any, fields: Record<string, number>, numeric: string[] = []): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const [k, max] of Object.entries(fields)) {
    if (!(k in input)) continue;
    const v = input[k];
    if (v === null || v === "") { out[k] = null; continue; }
    if (typeof v !== "string") throw new Error(`Campo inválido: ${k}`);
    const s = v.trim();
    if (s.length > max) throw new Error(`Campo muito longo: ${k}`);
    out[k] = s;
  }
  for (const k of numeric) {
    if (!(k in input)) continue;
    const v = input[k];
    if (v === null || v === "") { out[k] = null; continue; }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new Error(`Número inválido: ${k}`);
    out[k] = n;
  }
  for (const d of ["start_date", "end_date"]) if (out[d] && !DATE_RE.test(String(out[d]))) throw new Error(`Data inválida: ${d}`);
  if (out.status && !["ativo", "pausado", "encerrado"].includes(String(out.status))) throw new Error("Situação inválida");
  if (out.kind && !["direto", "referencia"].includes(String(out.kind))) throw new Error("Tipo de concorrente inválido");
  return out;
}

const canWrite = (u: User) => u.role === "admin_geral" || u.role === "admin_agencia" || u.role === "equipe";

// ---------- Rotas ----------
async function api(req: Request, env: Env, u: User, email: string): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "");
  const m = req.method;

  // Proteção contra CSRF: escrita só a partir do próprio painel
  if (m !== "GET") {
    const origin = req.headers.get("Origin");
    if (!origin || origin !== url.origin) return fail(403, "Origem não permitida");
    if (!(req.headers.get("Content-Type") || "").includes("application/json")) return fail(415, "Formato não suportado");
  }

  if (p === "/api/me" && m === "GET") return json({ email: u.email, nome: u.name, papel: u.role });

  // Cliente final só enxerga o próprio cadastro
  const scope = u.role === "cliente" ? " AND id = ?" : "";
  const scopeArgs = u.role === "cliente" ? [u.client_id] : [];

  if (p === "/api/clients" && m === "GET") {
    const status = url.searchParams.get("status");
    const args: unknown[] = [u.agency_id, ...scopeArgs];
    let sql = `SELECT id, name, segment, city, state, status, start_date, end_date, monthly_fee,
      (SELECT COUNT(*) FROM competitors c WHERE c.client_id = clients.id) AS competitors
      FROM clients WHERE agency_id = ?${scope}`;
    if (status && ["ativo", "pausado", "encerrado"].includes(status)) { sql += " AND status = ?"; args.push(status); }
    sql += " ORDER BY status = 'encerrado', name COLLATE NOCASE";
    const r = await env.DB.prepare(sql).bind(...args).all();
    return json(r.results);
  }

  if (p === "/api/clients" && m === "POST") {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const data = clean(await req.json(), CLIENT_FIELDS, NUMERIC_FIELDS);
    if (!data.name) return fail(400, "Informe o nome do cliente");
    const id = crypto.randomUUID();
    const cols = Object.keys(data);
    await env.DB.prepare(`INSERT INTO clients (id, agency_id, ${cols.join(",")}) VALUES (?, ?, ${cols.map(() => "?").join(",")})`)
      .bind(id, u.agency_id, ...Object.values(data)).run();
    await audit(env, req, u, email, "criar", "cliente", id, { name: data.name });
    return json({ id }, 201);
  }

  let mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})$/);
  if (mm) {
    const id = mm[1];
    const row = await env.DB.prepare(`SELECT * FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(id, u.agency_id, ...scopeArgs).first();
    if (!row) return fail(404, "Cliente não encontrado");
    if (m === "GET") {
      const comps = await env.DB.prepare("SELECT * FROM competitors WHERE client_id = ? AND agency_id = ? ORDER BY kind, name COLLATE NOCASE").bind(id, u.agency_id).all();
      return json({ ...row, concorrentes: comps.results });
    }
    if (m === "PUT") {
      if (!canWrite(u)) return fail(403, "Sem permissão");
      const data = clean(await req.json(), CLIENT_FIELDS, NUMERIC_FIELDS);
      if ("name" in data && !data.name) return fail(400, "Informe o nome do cliente");
      const cols = Object.keys(data);
      if (!cols.length) return json({ ok: true });
      await env.DB.prepare(`UPDATE clients SET ${cols.map((c) => `${c} = ?`).join(",")}, updated_at = datetime('now') WHERE id = ? AND agency_id = ?`)
        .bind(...Object.values(data), id, u.agency_id).run();
      await audit(env, req, u, email, "editar", "cliente", id, { campos: cols });
      return json({ ok: true });
    }
    return fail(405, "Método não permitido");
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/competitors$/);
  if (mm && m === "POST") {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const clientId = mm[1];
    const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(clientId, u.agency_id).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM competitors WHERE client_id = ?").bind(clientId).first<{ n: number }>();
    if ((count?.n ?? 0) >= 15) return fail(400, "Limite de 15 concorrentes por cliente");
    const data = clean(await req.json(), COMP_FIELDS);
    if (!data.name) return fail(400, "Informe o nome do concorrente");
    const id = crypto.randomUUID();
    const cols = Object.keys(data);
    await env.DB.prepare(`INSERT INTO competitors (id, agency_id, client_id, ${cols.join(",")}) VALUES (?, ?, ?, ${cols.map(() => "?").join(",")})`)
      .bind(id, u.agency_id, clientId, ...Object.values(data)).run();
    await audit(env, req, u, email, "criar", "concorrente", id, { cliente: clientId, name: data.name });
    return json({ id }, 201);
  }

  mm = p.match(/^\/api\/competitors\/([0-9a-f-]{36})$/);
  if (mm) {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const id = mm[1];
    const row = await env.DB.prepare("SELECT id, client_id FROM competitors WHERE id = ? AND agency_id = ?").bind(id, u.agency_id).first();
    if (!row) return fail(404, "Concorrente não encontrado");
    if (m === "PUT") {
      const data = clean(await req.json(), COMP_FIELDS);
      if ("name" in data && !data.name) return fail(400, "Informe o nome do concorrente");
      const cols = Object.keys(data);
      if (cols.length) await env.DB.prepare(`UPDATE competitors SET ${cols.map((c) => `${c} = ?`).join(",")} WHERE id = ? AND agency_id = ?`)
        .bind(...Object.values(data), id, u.agency_id).run();
      await audit(env, req, u, email, "editar", "concorrente", id, { campos: cols });
      return json({ ok: true });
    }
    if (m === "DELETE") {
      await env.DB.prepare("DELETE FROM competitors WHERE id = ? AND agency_id = ?").bind(id, u.agency_id).run();
      await audit(env, req, u, email, "remover", "concorrente", id);
      return json({ ok: true });
    }
    return fail(405, "Método não permitido");
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/ads$/);
  if (mm && m === "GET") {
    const clientId = mm[1];
    const owner = await env.DB.prepare(`SELECT id FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const platform = url.searchParams.get("platform") === "google" ? "google" : "meta";
    const [ads, daily, sync] = await Promise.all([
      env.DB.prepare("SELECT external_id AS id, name, campaign, status, created_time, spend, impressions, clicks, results, result_type, cost_per_result, creative_id FROM ads WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY spend DESC").bind(clientId, u.agency_id, platform).all(),
      env.DB.prepare("SELECT date, spend, impressions, clicks FROM ad_daily WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY date").bind(clientId, u.agency_id, platform).all(),
      env.DB.prepare("SELECT at, ads_count FROM sync_log WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY id DESC LIMIT 1").bind(clientId, u.agency_id, platform).first(),
    ]);
    return json({ plataforma: platform, anuncios: ads.results, diario: daily.results, sincronizado: sync ?? null });
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/ingest$/);
  if (mm && m === "POST") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const clientId = mm[1];
    const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(clientId, u.agency_id).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const body = (await req.json()) as any;
    const platform = body?.platform;
    if (platform !== "meta" && platform !== "google") return fail(400, "Plataforma inválida");
    const ads: any[] = Array.isArray(body.ads) ? body.ads : [];
    const daily: any[] = Array.isArray(body.daily) ? body.daily : [];
    if (ads.length > 3000 || daily.length > 1500) return fail(400, "Lote grande demais");
    const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
    const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : num(v));
    const stmts: D1PreparedStatement[] = [];
    for (const a of ads) {
      const id = str(String(a?.id ?? ""), 40); const name = str(a?.name, 300);
      if (!id || !name || !/^[0-9A-Za-z_-]+$/.test(id)) return fail(400, "Anúncio inválido no lote");
      stmts.push(env.DB.prepare(`INSERT INTO ads (client_id, agency_id, platform, external_id, name, campaign, status, created_time, spend, impressions, clicks, results, result_type, cost_per_result, creative_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (client_id, platform, external_id) DO UPDATE SET name=excluded.name, campaign=excluded.campaign, status=excluded.status, created_time=excluded.created_time,
          spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, results=excluded.results, result_type=excluded.result_type,
          cost_per_result=excluded.cost_per_result, creative_id=excluded.creative_id, updated_at=datetime('now')`)
        .bind(clientId, u.agency_id, platform, id, name, str(a.campaign, 300), str(a.status, 30), str(a.created_time, 30), num(a.spend), Math.round(num(a.impressions)), Math.round(num(a.clicks)),
          numOrNull(a.results), str(a.result_type, 80), numOrNull(a.cost_per_result), str(String(a.creative_id ?? ""), 40)));
    }
    for (const d of daily) {
      const date = str(d?.date, 10);
      if (!date || !DATE_RE.test(date)) return fail(400, "Data inválida no lote");
      stmts.push(env.DB.prepare(`INSERT INTO ad_daily (client_id, agency_id, platform, date, spend, impressions, clicks) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (client_id, platform, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks`)
        .bind(clientId, u.agency_id, platform, date, num(d.spend), Math.round(num(d.impressions)), Math.round(num(d.clicks))));
    }
    stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) VALUES (?,?,?,?)").bind(clientId, u.agency_id, platform, ads.length));
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    await audit(env, req, u, email, "sincronizar", "anuncios", clientId, { plataforma: platform, anuncios: ads.length, dias: daily.length });
    return json({ ok: true, anuncios: ads.length, dias: daily.length });
  }

  // Integração do Google Ads: status e geração do script com a chave do cliente
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/integrations\/google$/);
  if (mm) {
    const clientId = mm[1];
    const owner = await env.DB.prepare(`SELECT id, google_ads_id FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first<{ id: string; google_ads_id: string | null }>();
    if (!owner) return fail(404, "Cliente não encontrado");
    if (m === "GET") {
      const row = await env.DB.prepare("SELECT account, created_at, last_used FROM integrations WHERE client_id = ? AND platform = 'google'").bind(clientId).first();
      return json({ conectado: !!row, ...(row || {}) });
    }
    if (m === "POST") {
      if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare(`INSERT INTO integrations (client_id, agency_id, platform, secret) VALUES (?, ?, 'google', ?)
        ON CONFLICT (client_id, platform) DO UPDATE SET secret = excluded.secret, created_at = datetime('now'), last_used = NULL`).bind(clientId, u.agency_id, secret).run();
      await audit(env, req, u, email, "gerar_chave", "integracao_google", clientId);
      return json({ script: googleScript(url.origin, clientId, secret) });
    }
    return fail(405, "Método não permitido");
  }

  if (p === "/api/audit" && m === "GET") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const r = await env.DB.prepare("SELECT user_email, action, entity, entity_id, detail, ip, country, at FROM audit_log WHERE agency_id = ? ORDER BY id DESC LIMIT 200").bind(u.agency_id).all();
    return json(r.results);
  }

  return fail(404, "Rota não encontrada");
}

// ---------- Recebimento do Google Ads (fora do Access, assinado por HMAC) ----------
function hex(buf: ArrayBuffer): string { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""); }
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const ID_RE = /^[0-9A-Za-z_-]{1,60}$/;

async function hookGoogle(req: Request, env: Env, clientId: string): Promise<Response> {
  const deny = () => new Response("negado", { status: 401 });
  if (req.method !== "POST") return deny();
  const integ = await env.DB.prepare("SELECT i.secret, i.agency_id FROM integrations i WHERE i.client_id = ? AND i.platform = 'google'").bind(clientId).first<{ secret: string; agency_id: string }>();
  if (!integ) return deny();
  const ts = req.headers.get("X-SI-Ts") || "";
  const sig = (req.headers.get("X-SI-Sig") || "").toLowerCase();
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 900) return deny();
  const body = await req.text();
  if (body.length > 1_500_000) return new Response("grande demais", { status: 413 });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(integ.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`)));
  if (!sameText(expected, sig)) return deny();

  const data = JSON.parse(body) as any;
  const ag = integ.agency_id;
  const s = (v: unknown, max: number) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
  const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? x : 0; };
  const stmts: D1PreparedStatement[] = [];
  const upsertEnt = `INSERT INTO entities (client_id, agency_id, platform, level, external_id, parent_id, name, status, kind, url)
    SELECT ?, ?, 'google', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]')
    FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, level, external_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, status=excluded.status, kind=excluded.kind, url=excluded.url, updated_at=datetime('now')`;

  if (data.kind === "entities") {
    if (data.account && /^[0-9-]{6,20}$/.test(String(data.account)))
      stmts.push(env.DB.prepare("UPDATE integrations SET account = ? WHERE client_id = ? AND platform = 'google'").bind(String(data.account), clientId));
    for (const [level, list] of [["campaign", data.campaigns], ["adset", data.adgroups], ["ad", data.ads]] as const) {
      if (!Array.isArray(list)) continue;
      if (list.length > 20000) return new Response("lote inválido", { status: 400 });
      const rows: unknown[] = [];
      for (const r of list) {
        if (!Array.isArray(r) || !ID_RE.test(String(r[0]))) return new Response("lote inválido", { status: 400 });
        rows.push([String(r[0]), r[1] == null ? null : String(r[1]).slice(0, 60), s(r[2], 300) || "Sem nome", s(r[3], 30), s(r[4], 60), s(r[5], 500)]);
      }
      for (let i = 0; i < rows.length; i += 800) stmts.push(env.DB.prepare(upsertEnt).bind(clientId, ag, level, JSON.stringify(rows.slice(i, i + 800))));
    }
  } else if (data.kind === "stats") {
    const level = data.level;
    if (level !== "campaign" && level !== "ad" && level !== "adset") return new Response("nível inválido", { status: 400 });
    const list = Array.isArray(data.rows) ? data.rows : [];
    if (list.length > 6000) return new Response("lote grande demais", { status: 400 });
    const rows: unknown[] = [];
    for (const r of list) {
      if (!Array.isArray(r) || !ID_RE.test(String(r[0])) || !DATE_RE.test(String(r[1]))) return new Response("lote inválido", { status: 400 });
      rows.push([String(r[0]), String(r[1]), n(r[2]), Math.round(n(r[3])), Math.round(n(r[4])), n(r[5]), n(r[6])]);
    }
    const sql = `INSERT INTO stats_daily (client_id, agency_id, platform, level, external_id, date, spend, impressions, clicks, conversions, conv_value)
      SELECT ?, ?, 'google', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]')
      FROM json_each(?) WHERE true
      ON CONFLICT (client_id, platform, level, external_id, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions, conv_value=excluded.conv_value`;
    for (let i = 0; i < rows.length; i += 1500) stmts.push(env.DB.prepare(sql).bind(clientId, ag, level, JSON.stringify(rows.slice(i, i + 1500))));
  } else if (data.kind === "done") {
    // Série diária da conta e resumo por anúncio, usados pela visão atual
    stmts.push(env.DB.prepare(`INSERT INTO ad_daily (client_id, agency_id, platform, date, spend, impressions, clicks)
      SELECT client_id, agency_id, 'google', date, SUM(spend), SUM(impressions), SUM(clicks) FROM stats_daily
      WHERE client_id = ? AND platform = 'google' AND level = 'campaign' GROUP BY date
      ON CONFLICT (client_id, platform, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks`).bind(clientId));
    stmts.push(env.DB.prepare(`INSERT INTO ads (client_id, agency_id, platform, external_id, name, campaign, status, spend, impressions, clicks, results, result_type, cost_per_result)
      SELECT e.client_id, e.agency_id, 'google', e.external_id, e.name, c.name, e.status, COALESCE(t.sp,0), COALESCE(t.im,0), COALESCE(t.cl,0), t.cv, 'Conversões',
        CASE WHEN t.cv > 0 THEN t.sp / t.cv END
      FROM entities e
      LEFT JOIN entities g ON g.client_id = e.client_id AND g.platform = 'google' AND g.level = 'adset' AND g.external_id = e.parent_id
      LEFT JOIN entities c ON c.client_id = e.client_id AND c.platform = 'google' AND c.level = 'campaign' AND c.external_id = g.parent_id
      LEFT JOIN (SELECT external_id, SUM(spend) sp, SUM(impressions) im, SUM(clicks) cl, SUM(conversions) cv FROM stats_daily WHERE client_id = ? AND platform = 'google' AND level = 'ad' GROUP BY external_id) t ON t.external_id = e.external_id
      WHERE e.client_id = ? AND e.platform = 'google' AND e.level = 'ad' AND true
      ON CONFLICT (client_id, platform, external_id) DO UPDATE SET name=excluded.name, campaign=excluded.campaign, status=excluded.status, spend=excluded.spend,
        impressions=excluded.impressions, clicks=excluded.clicks, results=excluded.results, result_type=excluded.result_type, cost_per_result=excluded.cost_per_result, updated_at=datetime('now')`).bind(clientId, clientId));
    stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) SELECT ?, ?, 'google', COUNT(*) FROM entities WHERE client_id = ? AND platform = 'google' AND level = 'ad'").bind(clientId, ag, clientId));
  } else return new Response("tipo inválido", { status: 400 });

  stmts.push(env.DB.prepare("UPDATE integrations SET last_used = datetime('now') WHERE client_id = ? AND platform = 'google'").bind(clientId));
  await env.DB.batch(stmts);
  return new Response("ok");
}

function googleScript(origin: string, clientId: string, secret: string): string {
  return `// Central SI Digital: envia os dados desta conta do Google Ads para a central.
// Programe para rodar diariamente. Não compartilhe este script: ele contém a chave do cliente.
var CENTRAL = '${origin}/hook/google/${clientId}';
var CHAVE = '${secret}';
var DIAS = 90;

function main() {
  var conta = AdsApp.currentAccount();
  var tz = conta.getTimeZone();
  var hoje = new Date();
  var inicio = new Date(hoje.getTime() - DIAS * 86400000);
  var de = Utilities.formatDate(inicio, tz, 'yyyy-MM-dd');
  var ate = Utilities.formatDate(hoje, tz, 'yyyy-MM-dd');
  var periodo = " segments.date BETWEEN '" + de + "' AND '" + ate + "'";

  var campanhas = {}, grupos = {}, anuncios = {};
  var rc = [], ra = [];

  var it = AdsApp.search("SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE" + periodo + " AND metrics.impressions > 0");
  while (it.hasNext()) {
    var r = it.next();
    campanhas[r.campaign.id] = [String(r.campaign.id), null, r.campaign.name, r.campaign.status, r.campaign.advertisingChannelType, null];
    rc.push([String(r.campaign.id), r.segments.date, Number(r.metrics.costMicros || 0) / 1e6, Number(r.metrics.impressions || 0), Number(r.metrics.clicks || 0), Number(r.metrics.conversions || 0), Number(r.metrics.conversionsValue || 0)]);
  }
  it = AdsApp.search("SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type FROM campaign WHERE campaign.status != 'REMOVED'");
  while (it.hasNext()) { var c = it.next(); campanhas[c.campaign.id] = [String(c.campaign.id), null, c.campaign.name, c.campaign.status, c.campaign.advertisingChannelType, null]; }

  it = AdsApp.search("SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id FROM ad_group WHERE campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'");
  while (it.hasNext()) { var g = it.next(); grupos[g.adGroup.id] = [String(g.adGroup.id), String(g.campaign.id), g.adGroup.name, g.adGroup.status, null, null]; }

  it = AdsApp.search("SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM ad_group_ad WHERE" + periodo + " AND metrics.impressions > 0");
  while (it.hasNext()) {
    var a = it.next();
    var id = a.adGroup.id + '_' + a.adGroupAd.ad.id;
    if (!grupos[a.adGroup.id]) grupos[a.adGroup.id] = [String(a.adGroup.id), String(a.campaign.id), a.adGroup.name, a.adGroup.status, null, null];
    anuncios[id] = linhaAnuncio(id, a);
    ra.push([id, a.segments.date, Number(a.metrics.costMicros || 0) / 1e6, Number(a.metrics.impressions || 0), Number(a.metrics.clicks || 0), Number(a.metrics.conversions || 0), Number(a.metrics.conversionsValue || 0)]);
  }
  it = AdsApp.search("SELECT ad_group.id, campaign.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND ad_group_ad.status != 'REMOVED'");
  while (it.hasNext()) { var b = it.next(); var bid = b.adGroup.id + '_' + b.adGroupAd.ad.id; anuncios[bid] = linhaAnuncio(bid, b); }

  enviar({ kind: 'entities', account: conta.getCustomerId(), campaigns: valores(campanhas), adgroups: valores(grupos), ads: valores(anuncios) });
  for (var i = 0; i < rc.length; i += 4000) enviar({ kind: 'stats', level: 'campaign', rows: rc.slice(i, i + 4000) });
  for (var j = 0; j < ra.length; j += 4000) enviar({ kind: 'stats', level: 'ad', rows: ra.slice(j, j + 4000) });
  enviar({ kind: 'done' });
  Logger.log('Central atualizada: ' + Object.keys(campanhas).length + ' campanhas, ' + Object.keys(anuncios).length + ' anúncios, ' + DIAS + ' dias.');
}

function linhaAnuncio(id, a) {
  var ad = a.adGroupAd.ad, nome = ad.name;
  if (!nome && ad.responsiveSearchAd && ad.responsiveSearchAd.headlines) nome = ad.responsiveSearchAd.headlines.slice(0, 3).map(function (h) { return h.text; }).join(' | ');
  if (!nome) nome = (ad.type || 'Anúncio') + ' ' + ad.id;
  var url = ad.finalUrls && ad.finalUrls.length ? ad.finalUrls[0] : null;
  return [id, String(a.adGroup.id), nome, a.adGroupAd.status, ad.type, url];
}

function valores(o) { var v = []; for (var k in o) v.push(o[k]); return v; }

function enviar(dados) {
  var corpo = JSON.stringify(dados);
  var ts = String(Math.floor(Date.now() / 1000));
  var bytes = Utilities.computeHmacSha256Signature(ts + '.' + corpo, CHAVE, Utilities.Charset.UTF_8);
  var assinatura = bytes.map(function (b) { var h = (b & 255).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
  var r = UrlFetchApp.fetch(CENTRAL, { method: 'post', contentType: 'application/json; charset=utf-8', payload: corpo, headers: { 'X-SI-Ts': ts, 'X-SI-Sig': assinatura }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('A central recusou o envio (' + r.getResponseCode() + '): ' + r.getContentText());
}
`;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      const hook = new URL(req.url).pathname.match(/^\/hook\/google\/([0-9a-f-]{36})$/);
      if (hook) {
        try { return withHeaders(await hookGoogle(req, env, hook[1])); }
        catch (e) { if (e instanceof SyntaxError) return withHeaders(new Response("json inválido", { status: 400 })); throw e; }
      }
      const email = await verifyAccess(req, env);
      if (!email) return withHeaders(new Response("Acesso restrito.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      const user = await loadUser(email, env);
      if (!user) {
        await audit(env, req, null, email, "acesso_negado");
        return withHeaders(new Response("Seu e-mail não tem acesso a esta central.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      }
      const url = new URL(req.url);
      if (url.pathname.startsWith("/api/")) {
        try {
          return await api(req, env, user, email);
        } catch (e: any) {
          if (e instanceof SyntaxError) return fail(400, "Dados inválidos");
          if (e?.message?.startsWith("Campo") || e?.message?.startsWith("Situa") || e?.message?.startsWith("Tipo") || e?.message?.startsWith("Número") || e?.message?.startsWith("Data") || e?.message?.includes("inválid")) return fail(400, e.message);
          throw e;
        }
      }
      return withHeaders(await env.ASSETS.fetch(req));
    } catch (e) {
      console.error(e);
      return fail(500, "Erro interno");
    }
  },
} satisfies ExportedHandler<Env>;
