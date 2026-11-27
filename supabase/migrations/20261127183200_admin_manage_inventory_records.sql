drop policy if exists "registros_admin_update" on public.registros_inventario;
create policy "registros_admin_update" on public.registros_inventario
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "registros_admin_delete" on public.registros_inventario;
create policy "registros_admin_delete" on public.registros_inventario
  for delete using (public.is_admin());
