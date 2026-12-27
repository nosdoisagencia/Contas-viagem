// Contas da casa: assinatura pelo Checkout Integrado da InfinitePay.
// Modos:
//   "criar"     -> o app pede um link de pagamento para a casa (plano escolhido)
//   "confirmar" -> chega pelo aviso da InfinitePay (via banco) ou pela volta do checkout;
//                  confere com a InfinitePay e libera o plano por 30 dias.
// Segredos no Supabase: INFINITEPAY_HANDLE (sua InfiniteTag, sem $), ADMIN_VIAGEM (código da casa que recebe o aviso de venda),
// VAPID_PUBLIC e VAPID_PRIVATE (já usados pelas notificações).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const HANDLE = (Deno.env.get("INFINITEPAY_HANDLE") || "").replace(/^\$/, "").trim();
const ADMIN = (Deno.env.get("ADMIN_VIAGEM") || "").trim();
const APP = "https://nosdoisagencia.github.io/Contas-viagem/casa/";
const API = "https://api.checkout.infinitepay.io";
const RPC_AVISO = Deno.env.get("SUPABASE_URL") + "/rest/v1/rpc/casa_pago?apikey=" + Deno.env.get("SUPABASE_ANON_KEY");
const PLANOS: Record<string, { nome: string; centavos: number }> = {
  essencial: { nome: "Essencial", centavos: 990 },
  premium: { nome: "Premium", centavos: 1590 },
  familia: { nome: "Família", centavos: 2990 },
};
const DIAS = 30;
try { webpush.setVapidDetails("mailto:contato@contasdacasa.app", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!); } catch { /* sem push */ }

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const brl = (c: number) => "R$ " + (c / 100).toFixed(2).replace(".", ",");
const dataBR = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);

async function push(viagem: string, msg: { title: string; body: string }) {
  if (!viagem) return;
  const { data } = await sb.from("casa_push").select("*").eq("viagem", viagem);
  for (const s of data || []) {
    try { await webpush.sendNotification(s.sub, JSON.stringify({ ...msg, url: APP + "#" + viagem, tag: "plano" })); }
    catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await sb.from("casa_push").delete().eq("endpoint", s.endpoint); }
  }
}

async function criar(viagem: string, plano: string) {
  const p = PLANOS[plano];
  if (!p) return json({ erro: "Plano inválido." }, 400);
  if (!HANDLE) return json({ erro: "Pagamento ainda não configurado." }, 503);
  if (!/^[a-z0-9]{4,20}$/.test(viagem)) return json({ erro: "Casa inválida." }, 400);
  const { data: cfg } = await sb.from("casa").select("id").eq("viagem", viagem).eq("id", "cfg").maybeSingle();
  if (!cfg) return json({ erro: "Casa não encontrada." }, 404);
  const order_nsu = `${viagem}-${plano}-${Date.now().toString(36)}`;
  await sb.from("casa_pagamentos").insert({ order_nsu, viagem, plano, valor: p.centavos, status: "criado" });
  const r = await fetch(API + "/links", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      handle: HANDLE, order_nsu,
      items: [{ quantity: 1, price: p.centavos, description: `Contas da casa · ${p.nome} (${DIAS} dias)` }],
      redirect_url: APP + "?pago=" + viagem,
      webhook_url: RPC_AVISO,
    }),
  });
  const t = await r.text(); let d: any = {}; try { d = JSON.parse(t); } catch { /* texto */ }
  const url = d.url || d.link || d.checkout_url || d.payment_url || (t.match(/https:\/\/[^"\s]+/) || [])[0];
  if (!r.ok || !url) { console.log("InfinitePay links", r.status, t.slice(0, 300)); return json({ erro: "Não foi possível abrir o pagamento agora." }, 502); }
  await sb.from("casa_pagamentos").update({ link: url }).eq("order_nsu", order_nsu);
  return json({ url, order_nsu });
}

async function confirmar(b: any) {
  const order_nsu = String(b.order_nsu || ""), transaction_nsu = String(b.transaction_nsu || ""), slug = String(b.slug || b.invoice_slug || "");
  if (!order_nsu || !transaction_nsu || !slug) return json({ ok: false, erro: "Dados incompletos." }, 400);
  const { data: pg } = await sb.from("casa_pagamentos").select("*").eq("order_nsu", order_nsu).maybeSingle();
  if (!pg) return json({ ok: false, erro: "Pedido não encontrado." }, 404);
  if (pg.status === "pago") return json({ ok: true, ja: true, ate: pg.ate });
  const r = await fetch(API + "/payment_check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handle: HANDLE, order_nsu, transaction_nsu, slug }) });
  const c: any = await r.json().catch(() => ({}));
  const pago = Number(c.paid_amount ?? c.amount ?? 0);
  if (!c.success || !c.paid || pago < pg.valor) { console.log("payment_check", JSON.stringify(c).slice(0, 300)); return json({ ok: false, pendente: true }); }
  // libera o plano: soma 30 dias a partir de hoje ou do fim do período atual, o que vier depois
  const { data: row } = await sb.from("casa").select("dados").eq("viagem", pg.viagem).eq("id", "cfg").maybeSingle();
  const cfg = (row?.dados || {}) as Record<string, any>;
  const hoje = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  const base = cfg.plano === pg.plano && cfg.plano_ate && cfg.plano_ate > hoje ? cfg.plano_ate : hoje;
  const ate = new Date(Date.parse(base + "T12:00:00Z") + DIAS * 864e5).toISOString().slice(0, 10);
  const { data: marcou } = await sb.from("casa_pagamentos").update({ status: "pago", transaction_nsu, slug, recibo: b.recibo || b.receipt_url || null, metodo: c.capture_method || b.metodo || null, pago_em: new Date().toISOString(), ate })
    .eq("order_nsu", order_nsu).neq("status", "pago").select("order_nsu");
  if (!marcou || !marcou.length) return json({ ok: true, ja: true });
  await sb.from("casa").update({ dados: { ...cfg, plano: pg.plano, plano_ate: ate, assinado_em: cfg.assinado_em || new Date().toISOString() }, atualizado_em: new Date().toISOString() }).eq("viagem", pg.viagem).eq("id", "cfg");
  const nome = PLANOS[pg.plano]?.nome || pg.plano;
  await push(pg.viagem, { title: `${nome} liberado ✨`, body: `Pagamento confirmado. Aproveitem tudo até ${dataBR(ate)}.` });
  if (ADMIN && ADMIN !== pg.viagem) await push(ADMIN, { title: "Nova assinatura 💰", body: `${nome} · ${brl(pg.valor)}${c.capture_method ? " no " + (c.capture_method === "pix" ? "Pix" : "cartão") : ""}` });
  return json({ ok: true, ate });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  try {
    if (b.modo === "criar") return await criar(String(b.viagem || ""), String(b.plano || "premium"));
    if (b.modo === "confirmar") return await confirmar(b);
    return json({ erro: "Modo desconhecido." }, 400);
  } catch (e) { console.log("erro", String(e)); return json({ erro: "Falha no pagamento." }, 500); }
});
