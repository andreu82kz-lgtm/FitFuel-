create or replace function public.fitfuel_admin_add_digital_file(
  p_product_id bigint,
  p_file_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_id uuid;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Недостаточно прав администратора' using errcode = '42501';
  end if;
  if p_product_id is null or p_product_id <= 0
     or p_file_path is null or length(p_file_path) < 3
     or length(p_file_path) > 1024
     or p_file_path like '/%'
     or p_file_path like '%..%'
     or position(chr(92) in p_file_path) > 0 then
    raise exception 'Некорректный товар или путь файла' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.products
    where id = p_product_id and product_type = 'digital' and active = true
  ) then
    raise exception 'Активный цифровой товар не найден' using errcode = 'P0002';
  end if;
  insert into private.digital_inventory(product_id, file_path, status)
  values (p_product_id, p_file_path, 'available')
  returning id into v_id;
  return v_id;
end;
$function$;

revoke all on function public.fitfuel_admin_add_digital_file(bigint, text) from public, anon;
grant execute on function public.fitfuel_admin_add_digital_file(bigint, text) to authenticated;