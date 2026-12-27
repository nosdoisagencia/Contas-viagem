-- Contas da casa · pagamentos pela InfinitePay
create table if not exists public.casa_pagamentos (
  order_nsu text primary key,
  viagem text not null,
  plano text not null,
  valor int not null,               -- em centavos
  status text not null default 'criado',
  link text, transaction_nsu text, slug text, recibo text, metodo text,
  ate date,
  criado_em timestamptz not null default now(),
  pago_em timestamptz
);
create index if not exists casa_pagamentos_viagem on public.casa_pagamentos (viagem);
alter table public.casa_pagamentos enable row level security;
drop policy if exists "admin vê pagamentos" on public.casa_pagamentos;
create policy "admin vê pagamentos" on public.casa_pagamentos for select to authenticated using (public.is_admin());

-- Recebe o aviso da InfinitePay (sem login) e repassa para a função "pagamento", que confere direto com a InfinitePay.
create or replace function public.casa_pago(jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare e jsonb := $1;
begin
  if coalesce(e->>'order_nsu', '') = '' or not exists (select 1 from casa_pagamentos where order_nsu = e->>'order_nsu' and status <> 'pago') then
    return jsonb_build_object('ok', true);
  end if;
  perform net.http_post(
    url := 'https://xawhcmrtevihcedfwjrk.supabase.co/functions/v1/pagamento',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inhhd2hjbXJ0ZXZpaGNlZGZ3anJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NzQ1MTQsImV4cCI6MjExMzA1MDUxNH0.tnItM9Kg7NS_jglMyIHZ486G_Zkkq_VfDWANc1UufFU'),
    body := jsonb_build_object('modo', 'confirmar', 'order_nsu', e->>'order_nsu', 'transaction_nsu', e->>'transaction_nsu',
      'slug', coalesce(e->>'invoice_slug', e->>'slug'), 'recibo', e->>'receipt_url', 'metodo', e->>'capture_method'));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.casa_pago(jsonb) from public;
grant execute on function public.casa_pago(jsonb) to anon, authenticated;

-- Painel: lista de pagamentos (só administradores)
create or replace function public.admin_pagamentos() returns setof public.casa_pagamentos
language sql security definer set search_path = public as $$
  select * from casa_pagamentos where public.is_admin() order by criado_em desc limit 300
$$;
grant execute on function public.admin_pagamentos() to authenticated;
