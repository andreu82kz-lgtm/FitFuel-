-- FitFuel secure checkout: pickup point persistence + server idempotency.
-- SOURCE ONLY: review and deploy in the coordinated release window.
-- This migration is additive. It does not revoke legacy INSERT permissions or alter existing order rows.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cdek_recipient_city_code integer,
  ADD COLUMN IF NOT EXISTS cdek_recipient_city text,
  ADD COLUMN IF NOT EXISTS cdek_pickup_code text,
  ADD COLUMN IF NOT EXISTS cdek_pickup_uuid text,
  ADD COLUMN IF NOT EXISTS cdek_pickup_name text,
  ADD COLUMN IF NOT EXISTS cdek_pickup_address text;

CREATE TABLE IF NOT EXISTS public.fitfuel_order_requests (
  idempotency_key uuid PRIMARY KEY,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NULL,
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.fitfuel_order_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fitfuel_order_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.fitfuel_order_requests TO service_role;

-- Remove the legacy 8-argument overload. Leaving it callable would bypass
-- the idempotency and pickup-point requirements of the new RPC.
DROP FUNCTION IF EXISTS public.fitfuel_create_order_secure(text,text,text,text,text,text,jsonb,uuid);

CREATE OR REPLACE FUNCTION public.fitfuel_create_order_secure(
  p_customer_name text,
  p_customer_phone text,
  p_address text,
  p_payment text,
  p_delivery_method text,
  p_comment text,
  p_items jsonb,
  p_user_id uuid DEFAULT NULL,
  p_cdek_city_code integer DEFAULT NULL,
  p_cdek_city_name text DEFAULT NULL,
  p_cdek_point_code text DEFAULT NULL,
  p_cdek_point_uuid text DEFAULT NULL,
  p_cdek_point_name text DEFAULT NULL,
  p_cdek_point_address text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_request_hash text DEFAULT NULL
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
  v_is_pickup boolean := false;
  v_existing public.orders%ROWTYPE;
  v_existing_request public.fitfuel_order_requests%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL OR p_request_hash IS NULL
     OR p_request_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Отсутствует ключ безопасного повтора запроса' USING ERRCODE = '22023';
  END IF;

  v_is_pickup := coalesce(p_delivery_method, '') ILIKE '%пункта выдачи%';
  IF v_is_pickup THEN
    IF p_cdek_city_code IS NULL OR p_cdek_city_code <= 0
       OR nullif(pg_catalog.btrim(p_cdek_city_name), '') IS NULL
       OR (nullif(pg_catalog.btrim(p_cdek_point_code), '') IS NULL
           AND nullif(pg_catalog.btrim(p_cdek_point_uuid), '') IS NULL)
       OR nullif(pg_catalog.btrim(p_cdek_point_name), '') IS NULL
       OR nullif(pg_catalog.btrim(p_cdek_point_address), '') IS NULL THEN
      RAISE EXCEPTION 'Не выбран корректный пункт выдачи CDEK' USING ERRCODE = '22023';
    END IF;
  ELSIF p_cdek_city_code IS NOT NULL OR p_cdek_city_name IS NOT NULL OR p_cdek_point_code IS NOT NULL
        OR p_cdek_point_uuid IS NOT NULL OR p_cdek_point_name IS NOT NULL
        OR p_cdek_point_address IS NOT NULL THEN
    RAISE EXCEPTION 'Данные ПВЗ переданы для неподходящего способа доставки' USING ERRCODE = '22023';
  END IF;

  IF nullif(pg_catalog.btrim(p_customer_name), '') IS NULL
     OR pg_catalog.length(p_customer_name) > 120 THEN
    RAISE EXCEPTION 'Укажите корректное имя покупателя' USING ERRCODE = '22023';
  END IF;
  IF nullif(pg_catalog.btrim(p_customer_phone), '') IS NULL
     OR pg_catalog.length(p_customer_phone) > 40 THEN
    RAISE EXCEPTION 'Укажите корректный телефон покупателя' USING ERRCODE = '22023';
  END IF;
  IF nullif(pg_catalog.btrim(p_payment), '') IS NULL
     OR pg_catalog.length(p_payment) > 100
     OR nullif(pg_catalog.btrim(p_delivery_method), '') IS NULL
     OR pg_catalog.length(p_delivery_method) > 120
     OR pg_catalog.length(coalesce(p_address, '')) > 1000
     OR pg_catalog.length(coalesce(p_comment, '')) > 1500
     OR pg_catalog.length(coalesce(p_cdek_city_name, '')) > 120
     OR pg_catalog.length(coalesce(p_cdek_point_code, '')) > 80
     OR pg_catalog.length(coalesce(p_cdek_point_uuid, '')) > 100
     OR pg_catalog.length(coalesce(p_cdek_point_name, '')) > 200
     OR pg_catalog.length(coalesce(p_cdek_point_address, '')) > 500 THEN
    RAISE EXCEPTION 'Некорректные данные оформления заказа' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) < 1
     OR pg_catalog.jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'Корзина пуста или содержит слишком много позиций' USING ERRCODE = '22023';
  END IF;

  -- Claim the key first. A concurrent retry waits on the unique key and then
  -- receives the already-created order. Any later failure rolls this insert back.
  INSERT INTO public.fitfuel_order_requests(idempotency_key, request_hash, user_id, order_id)
  VALUES (p_idempotency_key, p_request_hash, p_user_id, NULL)
  ON CONFLICT (idempotency_key) DO NOTHING;

  IF NOT FOUND THEN
    SELECT * INTO v_existing_request
      FROM public.fitfuel_order_requests
     WHERE idempotency_key = p_idempotency_key
     FOR UPDATE;
    IF v_existing_request.request_hash IS DISTINCT FROM p_request_hash
       OR v_existing_request.user_id IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'Ключ повтора уже использован для другого запроса' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_existing FROM public.orders WHERE id = v_existing_request.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Заказ по ключу повтора не найден' USING ERRCODE = 'P0002';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_existing.id, 'order_number', v_existing.order_number,
      'created_at', v_existing.created_at, 'items', v_existing.items,
      'total_kzt', v_existing.total_kzt, 'total', v_existing.total,
      'status', v_existing.status, 'payment_status', v_existing.payment_status,
      'user_id', v_existing.user_id,
      'cdek_recipient_city_code', v_existing.cdek_recipient_city_code,
      'cdek_recipient_city', v_existing.cdek_recipient_city,
      'cdek_pickup_code', v_existing.cdek_pickup_code,
      'cdek_pickup_uuid', v_existing.cdek_pickup_uuid,
      'cdek_pickup_name', v_existing.cdek_pickup_name,
      'cdek_pickup_address', v_existing.cdek_pickup_address
    );
  END IF;

  -- Replace the placeholder with the actual order ID after successful insert.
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

    SELECT p.id, p.name, p.price, p.product_type INTO v_product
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
    IF v_product.product_type = 'digital' THEN v_has_digital := true; END IF;
    v_line_total := v_product.price * v_quantity;
    v_total := v_total + v_line_total;
    v_order_items := v_order_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'product_id', v_product.id, 'name', v_product.name,
        'quantity', v_quantity, 'price', v_product.price,
        'product_type', v_product.product_type, 'line_total', v_line_total
      )
    );
  END LOOP;

  IF v_has_digital AND p_user_id IS NULL THEN
    RAISE EXCEPTION 'Для цифровых товаров необходимо войти в аккаунт' USING ERRCODE = '22023';
  END IF;

  v_order_number := 'FF-' || pg_catalog.to_char(pg_catalog.clock_timestamp(), 'YYMMDDHH24MISS')
                    || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 4));

  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, address, payment,
    delivery_method, comment, items, total_kzt, total, user_id,
    status, payment_status, cdek_recipient_city_code, cdek_recipient_city,
    cdek_pickup_code, cdek_pickup_uuid, cdek_pickup_name, cdek_pickup_address
  ) VALUES (
    v_order_number, pg_catalog.btrim(p_customer_name), pg_catalog.btrim(p_customer_phone),
    coalesce(p_address, ''), p_payment, p_delivery_method, coalesce(p_comment, ''),
    v_order_items, v_total, v_total, p_user_id, 'Новый', 'pending',
    p_cdek_city_code, nullif(pg_catalog.btrim(p_cdek_city_name), ''),
    nullif(pg_catalog.btrim(p_cdek_point_code), ''),
    nullif(pg_catalog.btrim(p_cdek_point_uuid), ''),
    nullif(pg_catalog.btrim(p_cdek_point_name), ''),
    nullif(pg_catalog.btrim(p_cdek_point_address), '')
  )
  RETURNING id, created_at INTO v_order_id, v_created_at;

  UPDATE public.fitfuel_order_requests
     SET order_id = v_order_id
   WHERE idempotency_key = p_idempotency_key;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_order_id, 'order_number', v_order_number, 'created_at', v_created_at,
    'items', v_order_items, 'total_kzt', v_total, 'total', v_total,
    'status', 'Новый', 'payment_status', 'pending', 'user_id', p_user_id,
    'cdek_recipient_city_code', p_cdek_city_code,
    'cdek_recipient_city', p_cdek_city_name,
    'cdek_pickup_code', p_cdek_point_code,
    'cdek_pickup_uuid', p_cdek_point_uuid,
    'cdek_pickup_name', p_cdek_point_name,
    'cdek_pickup_address', p_cdek_point_address
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fitfuel_create_order_secure(
  text,text,text,text,text,text,jsonb,uuid,integer,text,text,text,text,text,uuid,text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fitfuel_create_order_secure(
  text,text,text,text,text,text,jsonb,uuid,integer,text,text,text,text,text,uuid,text
) TO service_role;
