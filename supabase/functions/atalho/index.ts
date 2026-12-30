// jirau casa: lança um gasto a partir do app Atalhos do iPhone (ou de qualquer link).
// Uso: GET/POST /functions/v1/atalho?t=CODIGO&q=mercado 230 nubank
//   ou ?t=CODIGO&valor=R$ 23,40&desc=Padaria&cartao=Nubank   (automação do Apple Pay)
// O CODIGO é criado no app (Ajustes → Atalho do iPhone) e pode ser trocado a qualquer momento.
// Só cria gastos avulsos; não lê nem apaga nada da casa.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const txt = (b: string, s = 200) => new Response(b, { status: s, headers: { ...cors, "Content-Type": "text/plain; charset=utf-8" } });
const brl = (v: number) => "R$ " + v.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");

const CATS = ["Moradia", "Contas da casa", "Mercado", "Transporte", "Saúde", "Lazer", "Assinaturas", "Educação", "Compras", "Outros"];
const QCAT: [RegExp, string][] = [
  [/mercad|feira|supermerc|atacad|hortifr|padaria|açougue|acougue|assa[ií]/, "Mercado"],
  [/farm[aá]c|drogar|drogasil|raia|pague menos|panvel|rem[eé]dio|m[eé]dic|consulta|exame|dentista|hospital|cl[ií]nica/, "Saúde"],
  [/uber|\b99\b|t[aá]xi|gasolina|combust|posto|[oô]nibus|estacion|ped[aá]gio/, "Transporte"],
  [/ifood|restaur|lanche|jantar|almo[cç]o|pizza|\bbar\b|cinema|show|passeio|viagem/, "Lazer"],
  [/netflix|spotify|streaming|assinatura|prime|disney|youtube/, "Assinaturas"],
  [/luz|energia|[aá]gua|internet|g[aá]s\b|condom[ií]nio/, "Contas da casa"],
  [/aluguel/, "Moradia"],
  [/curso|escola|faculdade|livro/, "Educação"],
  [/roupa|loja|shopping|presente|t[eê]nis|amazon|magazine|magalu|casas bahia|mercado ?livre|shopee|americanas|shein|renner|riachuelo/, "Compras"],
];
const num = (v: string | null | undefined) => {
  let x = String(v ?? "").replace(/[R$\s]/g, "");
  if (!x) return null;
  const lc = x.lastIndexOf(","), ld = x.lastIndexOf(".");
  if (lc > ld) x = x.replace(/\./g, "").replace(",", "."); else if (/\.\d{3}(\D|$)/.test(x) && lc < 0) x = x.replace(/\./g, ""); else x = x.replace(/,/g, "");
  const n = Math.abs(parseFloat(x));
  return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const hoje = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10); // Manaus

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

  const { data: rows } = await sb.from("casa").select("id,tipo,dados").eq("viagem", viagem).in("tipo", ["cartao", "cfg"]);
  const cartoes = (rows || []).filter((r: any) => r.tipo === "cartao");
  const cfg = ((rows || []).find((r: any) => r.tipo === "cfg")?.dados || {}) as any;
  const cats = [...CATS.filter((c) => !(Array.isArray(cfg.cats_off) ? cfg.cats_off : []).includes(c)), ...((Array.isArray(cfg.cats_extra) ? cfg.cats_extra : []) as string[]).filter((c) => !CATS.includes(c))];

  const q = String(p.q || p.texto || "").trim();
  let valor = num(p.valor), desc = String(p.desc || p.comerciante || p.o_que || "").trim(), cartaoTxt = String(p.cartao || "").trim(), cat = String(p.cat || p.categoria || "").trim();
  if (q) {
    const mv = q.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
    if (!valor && mv) valor = num(mv[1]);
    if (!desc) desc = (mv ? q.replace(mv[0], "") : q).replace(/r\$/ig, "");
  }
  if (!valor) return txt("Não entendi o valor. Exemplo: mercado 230 no nubank", 400);
  const low = (q + " " + desc + " " + cartaoTxt).toLowerCase();
  const k = cartoes.find((c: any) => { const n = String(c.dados.nome || "").toLowerCase(); return n && low.includes(n); });
  if (k) desc = desc.replace(new RegExp(String(k.dados.nome).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "");
  desc = desc.replace(/\b(reais|hoje|no pix|pix|no d[eé]bito|d[eé]bito|no cart[aã]o|cart[aã]o)\b/gi, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) desc = desc.replace(/^(no|na|com|de|do|da|em)\s+/i, "").replace(/\s+(no|na|com|de|do|da|em)$/i, "").trim();
  desc = desc ? desc[0].toUpperCase() + desc.slice(1) : "Gasto pelo atalho";
  if (cat) { const c = cats.find((x) => x.toLowerCase() === cat.toLowerCase()); cat = c || ""; }
  if (!cat) { const g = QCAT.find(([re]) => re.test(low)); cat = g && cats.includes(g[1]) ? g[1] : cats.find((c) => low.includes(c.toLowerCase())) || (cats.includes("Outros") ? "Outros" : cats[0]); }

  const id = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const dados = { desc: desc.slice(0, 60), valor, data: hoje(), cartao: k ? k.id : "", cat, quem: pessoa, pago_por: pessoa, via: "atalho" };
  const { error } = await sb.from("casa").insert({ viagem, id, tipo: "gasto", dados, atualizado_em: new Date().toISOString() });
  if (error) return txt("Não deu para lançar agora. Tente de novo em instantes.", 500);
  return txt(`✅ Lançado no jirau: ${dados.desc} · ${brl(valor)}${k ? " no " + k.dados.nome : ""} (${cat})`);
});
