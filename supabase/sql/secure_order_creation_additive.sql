-- Safe additive stage: installs server-side order creation without disabling
-- existing browser checkout permissions. Existing orders and policies stay intact.

-- Secure order creation: callable only by the trusted Edge Function service role.
-- Apply this migration only after deploying the create-order Edge Function and updating the frontend.

CREATE OR REPLACE FUNCTION public.fitfuel_create_order_secure(
  p_customer_name text,
  p_customer_phone text,
  p_address text,
  p_payment text,
  p_delivery_method text,
  p_comment text,
  p_items jsonb,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_item jsonb;
  v_product_id bigint;
  v_quantity integer;
  v_product record;
  v_order_items jsonb := '[]'::jsonb;
  v_total numeric(14,2) := 0;
  v_line_total numeric(14,2);
  v_seen_ids bigint[] := ARRAY[]::bigint[];
  v_order_number text;
  v_order_id uuid;
  v_created_at timestamptz;
  v_has_digital boolean := false;
BEGIN
  IF nullif(pg_catalog.btrim(p_customer_name), '') IS NULL
     OR pg_catalog.length(p_customer_name) > 120 THEN
    RAISE EXCEPTION 'Укажите корректное имя покупателя' USING ERRCODE = '22023';
  END IF;
  IF nullif(pg_catalog.btrim(p_customer_phone), '') IS NULL
     OR pg_catalog.length(p_customer_phone) > 40 THEN
    RAISE EXCEPTION 'Укажите корректный телефон покупателя' USING ERRCODE = '22023';
  END IF;
  IF p_payment IS NULL OR pg_catalog.length(p_payment) > 100
     OR p_delivery_method IS NULL OR pg_catalog.length(p_delivery_method) > 120
     OR pg_catalog.length(coalesce(p_address, '')) > 1000
     OR pg_catalog.length(coalesce(p_comment, '')) > 1500 THEN
    RAISE EXCEPTION 'Некорректные данные оформления заказа' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Корзина должна быть списком товаров' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_items) < 1
     OR pg_catalog.jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'Корзина пуста или содержит слишком много позиций' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_items)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR coalesce(v_item->>'product_id', '') !~ '^[0-9]{1,18}$'
       OR coalesce(v_item->>'quantity', '') !~ '^[0-9]{1,2}$' THEN
      RAISE EXCEPTION 'Некорректная позиция корзины' USING ERRCODE = '22023';
    END IF;

    v_product_id := (v_item->>'product_id')::bigint;
    v_quantity := (v_item->>'quantity')::integer;
    IF v_product_id <= 0 OR v_quantity < 1 OR v_quantity > 99
       OR v_product_id = ANY(v_seen_ids) THEN
      RAISE EXCEPTION 'Некорректный товар или количество' USING ERRCODE = '22023';
    END IF;
    v_seen_ids := pg_catalog.array_append(v_seen_ids, v_product_id);

    SELECT p.id, p.name, p.price, p.product_type
      INTO v_product
      FROM public.products AS p
     WHERE p.id = v_product_id AND p.active IS TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Один из товаров больше недоступен. Обновите корзину.' USING ERRCODE = '22023';
    END IF;
    IF v_product.price IS NULL OR v_product.price < 0
       OR v_product.product_type IS NULL
       OR v_product.product_type NOT IN ('physical', 'digital') THEN
      RAISE EXCEPTION 'У товара некорректные настройки цены или типа' USING ERRCODE = '22023';
    END IF;

    IF v_product.product_type = 'digital' THEN
      v_has_digital := true;
    END IF;

    v_line_total := v_product.price * v_quantity;
    v_total := v_total + v_line_total;
    v_order_items := v_order_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'product_id', v_product.id,
        'name', v_product.name,
        'quantity', v_quantity,
        'price', v_product.price,
        'product_type', v_product.product_type,
        'line_total', v_line_total
      )
    );
  END LOOP;

  IF v_has_digital AND p_user_id IS NULL THEN
    RAISE EXCEPTION 'Для цифровых товаров необходимо войти в аккаунт' USING ERRCODE = '22023';
  END IF;

  v_order_number := 'FF-' || pg_catalog.to_char(pg_catalog.clock_timestamp(), 'YYMMDDHH24MISS')
                    || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 4));

  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, address, payment,
    delivery_method, comment, items, total_kzt, total, user_id,
    status, payment_status
  ) VALUES (
    v_order_number, pg_catalog.btrim(p_customer_name), pg_catalog.btrim(p_customer_phone),
    coalesce(p_address, ''), p_payment, p_delivery_method, coalesce(p_comment, ''),
    v_order_items, v_total, v_total, p_user_id, 'Новый', 'pending'
  )
  RETURNING id, created_at INTO v_order_id, v_created_at;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_order_id,
    'order_number', v_order_number,
    'created_at', v_created_at,
    'items', v_order_items,
    'total_kzt', v_total,
    'total', v_total,
    'status', 'Новый',
    'payment_status', 'pending',
    'user_id', p_user_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fitfuel_create_order_secure(text, text, text, text, text, text, jsonb, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fitfuel_create_order_secure(text, text, text, text, text, text, jsonb, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.fitfuel_create_order_secure(text, text, text, text, text, text, jsonb, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fitfuel_create_order_secure(text, text, text, text, text, text, jsonb, uuid) TO service_role;

-- Preserve legacy values while allowing the new manually selected order statuses.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_status_check CHECK (status = ANY (ARRAY[
  'Новый','Согласование с продавцом','Подтверждён','Оплата согласована',
  'Оплачен','Собирается','Передан в доставку','Доставлен','Отменён',
  'Отправлен','В доставке','Выполнен'
]::text[]));
