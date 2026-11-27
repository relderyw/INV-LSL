alter table public.registros_inventario
  add column if not exists usuario_nome text;

update public.registros_inventario r
set usuario_nome = u.nome
from public.usuarios u
where r.usuario_id = u.id and r.usuario_nome is null;

create or replace function public.set_registro_usuario_nome()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select nome into new.usuario_nome
  from public.usuarios
  where id = new.usuario_id;

  if new.usuario_nome is null then
    raise exception 'Usuário inválido para registro.';
  end if;
  return new;
end;
$$;

drop trigger if exists registros_inventario_set_usuario_nome on public.registros_inventario;
create trigger registros_inventario_set_usuario_nome
  before insert or update of usuario_id on public.registros_inventario
  for each row execute function public.set_registro_usuario_nome();

drop policy if exists "registros_coletor_select" on public.registros_inventario;
drop policy if exists "registros_active_select" on public.registros_inventario;
create policy "registros_active_select" on public.registros_inventario
  for select using (public.is_active());

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'registros_inventario'
    ) then
    alter publication supabase_realtime add table public.registros_inventario;
  end if;
end $$;
