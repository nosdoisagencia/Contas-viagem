// jirau casa: atualiza as contas a partir do app Atalhos do iPhone (ou de qualquer link).
// Uso: GET/POST /functions/v1/atalho?t=CODIGO&q=TEXTO
//   "luz 212"             → informa o valor da luz deste mês
//   "paguei a internet"   → marca a internet deste mês como paga
//   "IPVA 1200 dia 20"    → cria uma conta única com vencimento
//   "tênis 300 no nubank" → compra à vista na fatura do cartão
//   "mercado 80"          → gasto do dia a dia (só se a casa ligou "Acompanhar gastos")
// Automação do Apple Pay: ?t=CODIGO&valor=...&desc=...&cartao=...
// O CODIGO é criado no app (Ajustes → Atalho do iPhone) e pode ser trocado a qualquer momento.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const txt = (b: string, s = 200) => new Response(b, { status: s, headers: { ...cors, "Content-Type": "text/plain; charset=utf-8" } });
const brl = (v: number) => "R$ " + v.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const norm = (s: string) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const CATS = ["Moradia", "Contas da casa", "Mercado", "Transporte", "Saúde", "Lazer", "Assinaturas", "Educação", "Compras", "Outros"];
const QCAT: [RegExp, string][] = [
  [/mercad|feira|supermerc|atacad|hortifr|padaria|acougue|assai/, "Mercado"],
  [/farmac|drogar|drogasil|raia|pague menos|panvel|remedio|medic|consulta|exame|dentista|hospital|clinica/, "Saúde"],
  [/uber|\b99\b|taxi|gasolina|combust|posto|onibus|estacion|pedagio/, "Transporte"],
  [/ifood|restaur|lanche|jantar|almoco|pizza|\bbar\b|cinema|show|passeio|viagem/, "Lazer"],
  [/netflix|spotify|streaming|assinatura|prime|disney|youtube/, "Assinaturas"],
  [/luz|energia|agua|internet|\bgas\b|condominio/, "Contas da casa"],
  [/aluguel/, "Moradia"],
  [/curso|escola|faculdade|livro/, "Educação"],
  [/roupa|loja|shopping|presente|tenis|amazon|magazine|magalu|casas bahia|mercado ?livre|shopee|americanas|shein|renner|riachuelo/, "Compras"],
];
// Números falados por extenso (a Siri às vezes escreve "duzentos e doze"): vira "212".
const NU: Record<string, number> = { zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300, quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900 };
function extenso(q: string) {
  const tk = q.split(/\s+/), out: string[] = [];
  for (let i = 0; i < tk.length;) {
    const w = (x: string) => norm(x).replace(/[^a-z]/g, "");
    if (!(w(tk[i]) in NU) && w(tk[i]) !== "mil") { out.push(tk[i]); i++; continue; }
    let tot = 0, cur = 0, j = i, cents = -1, dec = false;
    while (j < tk.length) {
      const x = w(tk[j]);
      if (x in NU) { if (cents >= 0) cents += NU[x]; else cur += NU[x]; j++; continue; }
      if (x === "mil") { tot += (cur || 1) * 1000; cur = 0; j++; continue; }
      if (x === "e" && j + 1 < tk.length && (w(tk[j + 1]) in NU || w(tk[j + 1]) === "mil")) { j++; continue; }
      if ((x === "reais" || x === "real") && j + 2 < tk.length && w(tk[j + 1]) === "e" && w(tk[j + 2]) in NU) { cents = 0; j += 2; continue; }
      if (x === "virgula" && j + 1 < tk.length && w(tk[j + 1]) in NU) { cents = 0; dec = true; j++; continue; }
      if (x === "centavos" || x === "centavo" || x === "reais" || x === "real") { j++; }
      break;
    }
    const v = tot + cur;
    out.push(cents >= 0 ? `${v},${String(Math.min(cents, 99)).padStart(2, "0")}` : String(v));
    i = j;
  }
  return out.join(" ");
}
const num = (v: string | null | undefined) => {
  let x = String(v ?? "").replace(/[R$\s]/g, "");
  if (!x) return null;
  const lc = x.lastIndexOf(","), ld = x.lastIndexOf(".");
  if (lc > ld) x = x.replace(/\./g, "").replace(",", "."); else if (/\.\d{3}(\D|$)/.test(x) && lc < 0) x = x.replace(/\./g, ""); else x = x.replace(/,/g, "");
  const n = Math.abs(parseFloat(x));
  return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const agora = () => new Date(Date.now() - 4 * 3600e3); // Manaus
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const diffM = (a: string, b: string) => { const [y1, m1] = a.split("-").map(Number), [y2, m2] = b.split("-").map(Number); return (y2 - y1) * 12 + (m2 - m1); };
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
type Row = { id: string; tipo: string; dados: Record<string, any> };

function itensDoMes(rows: Row[], m: string, pessoa: string) {
  const vis = rows.filter((r) => !r.dados?.so || r.dados.so === pessoa);
  const out: { nome: string; key: string; pago: boolean }[] = [];
  const pag = (k: string) => rows.find((r) => r.id === k)?.dados || {};
  for (const c of vis.filter((r) => r.tipo === "conta")) {
    const x = c.dados; if (x.ativa === false || x.cartao || (x.desde && x.desde > m) || (x.ate && x.ate < m)) continue;
    const ag = Array.isArray(x.agenda) && x.agenda.length ? x.agenda : null; if (ag && !ag.some((y: any) => y.m === m)) continue;
    const fq = +x.freq || 1; if (!ag && fq > 1 && x.desde && ((diffM(x.desde, m) % fq) + fq) % fq !== 0) continue;
    const k = `pag:${c.id}:${m}`; out.push({ nome: x.nome, key: k, pago: !!pag(k).pago });
  }
  for (const u of vis.filter((r) => r.tipo === "unica")) { if (String(u.dados.venc || "").slice(0, 7) !== m) continue; const k = `pag:${u.id}`; out.push({ nome: u.dados.nome, key: k, pago: !!pag(k).pago }); }
  for (const k of vis.filter((r) => r.tipo === "cartao")) { const key = `pag:fat-${k.id}:${m}`; out.push({ nome: "Fatura " + k.dados.nome, key, pago: !!(pag(key).pago || pag(key).recebido) }); }
  return out;
}
// acha o cartão pelo nome, parte do nome ou apelido ("Também chamo de"); empate: o do dono, depois o dos dois
const KSTOP = new Set(["cartao", "card", "credito", "debito", "visa", "master", "mastercard", "elo", "amex", "gold", "black", "platinum", "infinite", "signature", "international", "internacional", "banco", "the", "dos", "das", "de", "da", "do"]);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function acharCartao(t: string, ks: Row[], quem: string) {
  const n = norm(t);
  const sc = ks.map((k) => {
    let best = 0;
    for (const nm of [k.dados.nome, ...((k.dados.apelidos || []) as string[])]) {
      const v = norm(nm).trim(); if (!v) continue;
      if (new RegExp("(^|[^a-z0-9])" + esc(v) + "($|[^a-z0-9])").test(n)) { best = Math.max(best, 100 + v.length); continue; }
      const ws = v.split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !KSTOP.has(w));
      const hit = ws.filter((w) => new RegExp("(^|[^a-z0-9])" + w + "($|[^a-z0-9])").test(n)).length;
      if (hit) best = Math.max(best, hit * 10);
    }
    return { k, s: best };
  }).filter((x) => x.s > 0);
  if (!sc.length) return { k: null as Row | null, amb: [] as Row[] };
  const top = Math.max(...sc.map((x) => x.s));
  let tops = sc.filter((x) => x.s === top).map((x) => x.k);
  if (tops.length > 1) { const meu = tops.filter((k) => k.dados.dono === quem); if (meu.length === 1) tops = meu; else if (!meu.length) { const dois = tops.filter((k) => k.dados.dono === "A"); if (dois.length === 1) tops = dois; } }
  return tops.length === 1 ? { k: tops[0], amb: [] as Row[] } : { k: null as Row | null, amb: tops };
}
const tirarCartao = (s: string, k: Row) => { let o = norm(s); const ws = [k.dados.nome, ...((k.dados.apelidos || []) as string[])].flatMap((x) => [norm(x), ...norm(x).split(/[^a-z0-9]+/)]).filter((w) => w.length >= 2).sort((a, b) => b.length - a.length); for (const w of ws) o = o.replace(new RegExp("(^|[^a-z0-9])" + esc(w) + "(?=$|[^a-z0-9])", "g"), " "); return o; };

function achar(t: string, its: { nome: string; key: string; pago: boolean }[], soAbertas: boolean) {
  const n = norm(t); let best: any = null, sc = 0;
  for (const x of its) { if (soAbertas && x.pago) continue; const ws = norm(x.nome).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && w !== "fatura"); const hit = ws.filter((w) => new RegExp("\\b" + w).test(n)).length; if (hit > sc) { sc = hit; best = x; } }
  return best as { nome: string; key: string; pago: boolean } | null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url);
  const p: Record<string, string> = Object.fromEntries(u.searchParams);
  if (req.method === "POST") {
    try { const ct = req.headers.get("content-type") || ""; const b = ct.includes("json") ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text())); Object.assign(p, b); } catch { /* sem corpo */ }
  }
  const t = String(p.t || p.codigo || "").trim();
  if (t.length < 16) return txt("Código do atalho faltando. Crie o seu no jirau: Ajustes → Atalho do iPhone.", 400);
  const { data: at } = await sb.from("casa").select("viagem,dados").eq("tipo", "atalho").eq("dados->>token", t).maybeSingle();
  if (!at) return txt("Este código não vale mais. Gere um novo no jirau: Ajustes → Atalho do iPhone.", 401);
  const viagem = at.viagem as string, pessoa = String((at.dados as any).pessoa || "");

  const { data: rowsAll } = await sb.from("casa").select("id,tipo,dados").eq("viagem", viagem).in("tipo", ["cartao", "cfg", "conta", "unica", "pag", "gasto"]);
  const rows = (rowsAll || []) as Row[];
  const cartoes = rows.filter((r) => r.tipo === "cartao" && (!r.dados?.so || r.dados.so === pessoa));
  const cfg = (rows.find((r) => r.tipo === "cfg")?.dados || {}) as any;
  const gastosOn = cfg.gastos === true || (cfg.gastos !== false && rows.some((r) => r.tipo === "gasto" && !r.dados?.cartao));
  const cats = [...CATS.filter((c) => !(Array.isArray(cfg.cats_off) ? cfg.cats_off : []).includes(c)), ...((Array.isArray(cfg.cats_extra) ? cfg.cats_extra : []) as string[]).filter((c) => !CATS.includes(c))];
  const hoje = agora(), m = ymd(hoje).slice(0, 7), mes = hoje.toLocaleDateString("pt-BR", { month: "long", timeZone: "UTC" });
  const its = itensDoMes(rows, m, pessoa);
  const now = new Date().toISOString();
  const up = async (id: string, tipo: string, dados: any) => { const { error } = await sb.from("casa").upsert({ viagem, id, tipo, dados, atualizado_em: now }); return !error; };

  const q = extenso(String(p.q || p.texto || "").replace(/\s+/g, " ").trim()), nq = norm(q);
  if (!q && !p.valor) return txt("Não chegou nenhum texto. No atalho, confira se “Obter conteúdo de URL” termina com &q= seguido da Entrada Fornecida.", 400);
  // 1) informar pagamento: "paguei a luz", "já paguei a internet", "pagamento do aluguel 1500", "luz paga"
  const PAY = /\b(paguei|pagamos|pagou|pago|paga|quitei|quitado|quitada|quitamos|pagamento|pagei|paguemo)\b/;
  if (PAY.test(nq) && !/\bdia\s+\d{1,2}\b/.test(nq)) {
    const mvp = q.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
    const vp = mvp ? num(mvp[1]) : 0;
    const nome = norm(mvp ? q.replace(mvp[0], " ") : q).replace(PAY, " ").replace(/\b(ja|eu|nos|a|o|as|os|da|do|das|dos|de|fiz|foi|ta|esta|estao|conta|contas|hoje|agora|reais|real|valor|r)\b/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    if (!nome) return txt("Qual conta você pagou? Diga, por exemplo: paguei a luz.", 400);
    const it = achar(nome, its, true);
    if (!it) { const ja = achar(nome, its, false); return txt(ja ? `${ja.nome} de ${mes} já estava paga.` : `Não achei a conta “${nome}” em ${mes}. Confira o nome no jirau.`, 404); }
    const base = rows.find((r) => r.id === it.key)?.dados || {};
    if (!(await up(it.key, "pag", { ...base, ...(vp ? { valor: vp } : {}), pago: true, pago_em: now, pago_por: pessoa }))) return txt("Não deu para marcar agora. Tente de novo.", 500);
    return txt(`✅ ${it.nome} de ${mes} marcada como paga${vp ? ` (R$ ${vp.toFixed(2).replace(".", ",")})` : ""}.`);
  }
  let valor = num(p.valor), desc = String(p.desc || p.comerciante || "").trim(), cartaoTxt = String(p.cartao || "").trim(), cat = String(p.cat || p.categoria || "").trim();
  const mv = q.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
  if (q && !valor && mv) valor = num(mv[1]);
  if (q && !desc) desc = (mv ? q.replace(mv[0], " ") : q).replace(/r\$/ig, "");
  if (!valor) { const so = q ? achar(q, its, false) : null; if (so) return txt(`Quanto veio ${so.nome}? Diga o nome e o valor: “${so.nome.toLowerCase()} 212”.`, 400); return txt(`Não entendi “${q.slice(0, 60)}”. Diga o nome da conta e o valor: luz 212 · paguei a internet · IPVA 1.200 dia 20`, 400); }
  const low = norm(q + " " + desc + " " + cartaoTxt);
  const apple = !q && !!cartaoTxt;
  const mk = acharCartao(q ? q : cartaoTxt + " " + desc, cartoes, pessoa);
  if (!mk.k && mk.amb.length && !apple) return txt(`Em qual cartão? ${mk.amb.map((x) => x.dados.nome).join(" ou ")}. Fale de novo com o nome completo.`, 409);
  const k = mk.k || (apple && mk.amb.length ? mk.amb[0] : null);
  const md = q ? nq.match(/\bdia\s+(\d{1,2})(?:\/(\d{1,2}))?\b|\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/) : null;
  // 2) valor de uma conta do mês
  if (q && !md) {
    const resto = k ? tirarCartao(desc, k).replace(/\b(fatura|no|na|do|da|de|cartao|valor|total)\b/g, " ").replace(/[^a-z]+/g, "") : "";
    if (!(k && resto)) {
      const it = achar(desc, its, false);
      if (it) { const base = rows.find((r) => r.id === it.key)?.dados || {}; if (!(await up(it.key, "pag", { ...base, valor }))) return txt("Não deu para salvar agora. Tente de novo.", 500); return txt(`✅ ${it.nome} de ${mes}: ${brl(valor)}.`); }
    }
  }
  // 3) conta única com dia
  if (md) {
    const dd = +(md[1] || md[3]), mm = md[2] || md[4]; let y = hoje.getUTCFullYear(), mo = mm ? +mm - 1 : hoje.getUTCMonth();
    if (!mm && dd < hoje.getUTCDate()) mo++;
    let v = new Date(Date.UTC(y, mo, 1)); const last = new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth() + 1, 0)).getUTCDate(); v = new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), Math.min(dd, last)));
    if (mm && v < new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()))) v.setUTCFullYear(v.getUTCFullYear() + 1);
    let nome = q.replace(/\bdia\s+\d{1,2}(\/\d{1,2})?\b|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/i, " ").replace(mv ? mv[0] : "", " ").replace(/r\$/ig, "").replace(/\b(vence|vencimento|no|na|em|de|do|da|para)\b/gi, " ").replace(/\s+/g, " ").trim();
    nome = cap(nome) || "Conta";
    const g = QCAT.find(([re]) => re.test(norm(nome)));
    const id = "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    if (!(await up(id, "unica", { nome, valor, venc: ymd(v), dono: pessoa, cat: g && cats.includes(g[1]) ? g[1] : "Outros", via: "atalho" }))) return txt("Não deu para criar agora. Tente de novo.", 500);
    return txt(`✅ Conta criada: ${nome} · ${brl(valor)} · vence ${ymd(v).slice(8, 10)}/${ymd(v).slice(5, 7)}.`);
  }
  // 4) compra no cartão ou 5) gasto do dia a dia
  if (!k && !gastosOn) return txt("Não achei uma conta com esse nome. Para lançar gastos do dia a dia, ligue “Acompanhar gastos” em Ajustes no jirau.", 404);
  if (k && q) { const set = new Set([k.dados.nome, ...((k.dados.apelidos || []) as string[])].flatMap((x) => norm(x).split(/[^a-z0-9]+/)).filter((w) => w.length >= 2)); desc = desc.split(/\s+/).filter((w) => !set.has(norm(w).replace(/[^a-z0-9]/g, ""))).join(" "); }
  desc = desc.replace(/\b(reais|hoje|no pix|pix|no d[eé]bito|d[eé]bito|no cart[aã]o|cart[aã]o)\b/gi, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) desc = desc.replace(/^(no|na|com|de|do|da|em)\s+/i, "").replace(/\s+(no|na|com|de|do|da|em)$/i, "").trim();
  desc = cap(desc) || "Gasto pelo atalho";
  if (cat) { const c = cats.find((x) => x.toLowerCase() === cat.toLowerCase()); cat = c || ""; }
  if (!cat) { const g = QCAT.find(([re]) => re.test(low)); cat = g && cats.includes(g[1]) ? g[1] : cats.find((c) => low.includes(norm(c))) || (cats.includes("Outros") ? "Outros" : cats[0]); }
  const id = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const dados = { desc: desc.slice(0, 60), valor, data: ymd(hoje), cartao: k ? k.id : "", cat, quem: pessoa, pago_por: pessoa, via: "atalho" };
  if (!(await up(id, "gasto", dados))) return txt("Não deu para lançar agora. Tente de novo em instantes.", 500);
  return txt(`✅ ${k ? "Compra no " + k.dados.nome : "Gasto"}: ${dados.desc} · ${brl(valor)} (${cat})`);
});
