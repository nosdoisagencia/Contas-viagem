-- Painel: controle do jirau viagem (rodar uma vez no SQL Editor do Supabase).
-- Só a conta de administrador (is_admin) consegue usar estas funções.

create or replace function public.admin_viagens()
returns table(viagem text, nome text, cfg text, pessoas int, despesas int, total numeric, ultima timestamptz)
language sql security definer set search_path = public as $$
  select m.viagem, m.nome, m.pix,
    (select count(*)::int from pessoas p where p.viagem = m.viagem and p.id <> '_viagem'),
    (select count(*)::int from despesas d where d.viagem = m.viagem),
    (select coalesce(sum(d.valor), 0) from despesas d where d.viagem = m.viagem),
    (select max(d.atualizado_em) from despesas d where d.viagem = m.viagem)
  from pessoas m
  where m.id = '_viagem' and public.is_admin();
$$;

create or replace function public.admin_liberar_viagem(v text, liberar boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  update pessoas set pix = case
      when liberar then (coalesce(nullif(pix, '')::jsonb, '{}'::jsonb) || jsonb_build_object('plano', 'passe', 'presente', true))::text
      else (coalesce(nullif(pix, '')::jsonb, '{}'::jsonb) - 'plano' - 'presente')::text end
  where viagem = v and id = '_viagem';
end $$;

create or replace function public.admin_codigo(dias int, nota text default null)
returns text language plpgsql security definer set search_path = public as $$
declare t text := 'vj'; a text := 'abcdefghijkmnpqrstuvwxyz23456789'; i int;
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  for i in 1..14 loop t := t || substr(a, 1 + floor(random() * length(a))::int, 1); end loop;
  insert into casa_pagamentos (order_nsu, viagem, plano, valor, status, ate, pago_em, metodo, recibo)
  values ('codigo-' || t, t, 'viagem_anual', 0, 'pago', current_date + dias, now(), 'codigo', nota);
  return t;
end $$;

create or replace function public.admin_codigo_cancelar(t text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  update casa_pagamentos set ate = current_date - 1 where viagem = t and status = 'pago';
end $$;

grant execute on function public.admin_viagens(), public.admin_liberar_viagem(text, boolean), public.admin_codigo(int, text), public.admin_codigo_cancelar(text) to authenticated;

-- marca os acessos vitalícios de vocês dois como códigos, para aparecerem na aba Códigos
update casa_pagamentos set metodo = 'codigo', recibo = 'Diego (vitalício)' where order_nsu = 'vitalicio-diego';
update casa_pagamentos set metodo = 'codigo', recibo = 'Nathalia (vitalício)' where order_nsu = 'vitalicio-nathalia';
