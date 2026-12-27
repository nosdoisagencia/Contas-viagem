-- Contas da casa · avaliações que a pessoa marcou como públicas, para a página de vendas
-- Mostra só nota, comentário, primeiro nome e data. Nunca o código da casa.
create or replace function public.casa_avaliacoes_publicas()
returns table (nota int, comentario text, nome text, criado_em timestamptz)
language sql security definer set search_path = public as $$
  select f.nota, f.comentario, split_part(coalesce(nullif(trim(f.nome), ''), 'Usuário'), ' ', 1), f.criado_em
  from casa_feedback f
  where f.publico = true and f.viagem <> 'demo' and coalesce(trim(f.comentario), '') <> ''
  order by f.nota desc, f.criado_em desc
  limit 12
$$;
revoke all on function public.casa_avaliacoes_publicas() from public;
grant execute on function public.casa_avaliacoes_publicas() to anon, authenticated;
