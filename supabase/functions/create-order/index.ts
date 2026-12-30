import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGIN = "https://effervescent-melba-ff1a95.netlify.app";
const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const origin = req.headers.get("origin");
  if (origin && origin !== ALLOWED_ORIGIN) return json({ error: "Origin не разрешён." }, 403);

  try {
    const authorization = req.headers.get("Authorization") || "";
    const apiKey = req.headers.get("apikey") || "";

    const {
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      SUPABASE_PUBLISHABLE_KEYS,
      SUPABASE_SECRET_KEYS,
      SUPABASE_SERVICE_ROLE_KEY,
    } = Deno.env.toObject();

    let configuredSecretKey = "";
    if (SUPABASE_SECRET_KEYS) {
      try {
        const parsed = JSON.parse(SUPABASE_SECRET_KEYS);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid Supabase secret-key map");
        }
        // Supabase documents the default secret as the "default" entry.
        // Never select Object.values()[0]: key order is not a stable contract.
        const defaultKey = (parsed as Record<string, unknown>).default;
        if (typeof defaultKey !== "string" || !defaultKey.startsWith("sb_secret_")) {
          throw new Error("Default Supabase secret key is not configured");
        }
        configuredSecretKey = defaultKey;
      } catch {
        throw new Error("Invalid Supabase secret-key configuration");
      }
    }

    const serviceKey = configuredSecretKey || SUPABASE_SERVICE_ROLE_KEY || "";
    if (!SUPABASE_URL || !serviceKey) {
      throw new Error("Server configuration unavailable");
    }

    // New Supabase publishable keys are provided to Edge Functions as a JSON map.
    // Keep the legacy anon key as a migration fallback for older clients/projects.
    let configuredPublishableKeys: string[] = [];
    if (SUPABASE_PUBLISHABLE_KEYS) {
      try {
        const parsed = JSON.parse(SUPABASE_PUBLISHABLE_KEYS);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          configuredPublishableKeys = Object.values(parsed).filter(
            (value): value is string => typeof value === "string" && value.length > 0,
          );
        }
      } catch {
        throw new Error("Invalid Supabase publishable-key configuration");
      }
    }

    const allowedPublicKeys = new Set([
      ...configuredPublishableKeys,
      ...(SUPABASE_ANON_KEY ? [SUPABASE_ANON_KEY] : []),
    ]);
    if (!apiKey || !allowedPublicKeys.has(apiKey)) {
      return json({ error: "Ключ приложения не распознан." }, 401);
    }

    let userId: string | null = null;
    const bearerToken = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length).trim()
      : "";

    // supabase-js may also mirror the configured public key into Authorization.
    // Treat it as a guest credential only when it exactly matches the validated apikey.
    // A legacy anon JWT may likewise appear in Authorization on older clients.
    // Any different Bearer token must be verified as a real user session.
    const isGuestBearer = Boolean(
      bearerToken && (
        bearerToken === apiKey ||
        (SUPABASE_ANON_KEY && bearerToken === SUPABASE_ANON_KEY)
      )
    );
    if (bearerToken && !isGuestBearer) {
      const authClient = createClient(SUPABASE_URL, apiKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: authData, error: authError } = await authClient.auth.getUser(bearerToken);
      if (authError || !authData.user) return json({ error: "Сессия недействительна. Войдите снова." }, 401);
      userId = authData.user.id;
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "Некорректные данные заказа." }, 400);
    }

    const serviceClient = createClient(SUPABASE_URL, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const requestedItems = Array.isArray(body.items) ? body.items : [];
    if (requestedItems.length < 1 || requestedItems.length > 50) {
      return json({ error: "Корзина пуста или содержит слишком много позиций." }, 400);
    }
    const productIds = requestedItems.map((item: any) => Number(item?.product_id));
    if (productIds.some((id: number) => !Number.isSafeInteger(id) || id <= 0) ||
        new Set(productIds).size !== productIds.length) {
      return json({ error: "Некорректный список товаров." }, 400);
    }

    // Determine delivery type from live product records, never from browser flags.
    const { data: liveProducts, error: productError } = await serviceClient
      .from("products")
      .select("id,product_type")
      .in("id", productIds)
      .eq("active", true);
    if (productError) throw productError;
    if (!Array.isArray(liveProducts) || liveProducts.length !== productIds.length) {
      return json({ error: "Один из товаров больше недоступен. Обновите корзину." }, 409);
    }
    const hasPhysical = liveProducts.some((product: any) => product.product_type !== "digital");
    if (hasPhysical) {
      const turnstileToken = typeof body.turnstile_token === "string" ? body.turnstile_token : "";
      const turnstileSecret = Deno.env.get("TURNSTILE_SECRET") || "";
      if (!turnstileSecret) throw new Error("Turnstile server configuration unavailable");
      if (turnstileToken.length < 20 || turnstileToken.length > 4096) {
        return json({ error: "Пройдите проверку Cloudflare перед оформлением заказа." }, 400);
      }
      const verification = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ secret: turnstileSecret, response: turnstileToken }),
      });
      if (!verification.ok) return json({ error: "Не удалось проверить защиту Cloudflare. Повторите попытку." }, 400);
      const challenge = await verification.json();
      const issued = Date.parse(challenge.challenge_ts || "");
      if (challenge.success !== true ||
          challenge.hostname !== "effervescent-melba-ff1a95.netlify.app" ||
          challenge.action !== "fitfuel_cdek" ||
          !Number.isFinite(issued) ||
          Date.now() - issued > 5 * 60 * 1000 ||
          issued > Date.now() + 30_000) {
        return json({ error: "Проверка Cloudflare не пройдена или истекла. Пройдите её ещё раз." }, 400);
      }
    }

    const customerName = typeof body.customer_name === "string" ? body.customer_name.trim() : "";
    const customerPhone = typeof body.customer_phone === "string" ? body.customer_phone.trim() : "";
    const address = typeof body.address === "string" ? body.address.trim() : "";
    const payment = typeof body.payment === "string" ? body.payment.trim() : "";
    const deliveryMethod = typeof body.delivery_method === "string" ? body.delivery_method.trim() : "";
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return json({ error: "Не удалось подготовить безопасный повтор заказа. Обновите страницу и повторите попытку." }, 400);
    }

    const isPickup = deliveryMethod.toLocaleLowerCase("ru").includes("пункта выдачи");
    const cityCode = isPickup ? Number(body.cdek_city_code) : null;
    const cityName = isPickup && typeof body.cdek_city_name === "string" ? body.cdek_city_name.trim() : null;
    const pointCode = isPickup && typeof body.cdek_point_code === "string" ? body.cdek_point_code.trim() : null;
    const pointUuid = isPickup && typeof body.cdek_point_uuid === "string" ? body.cdek_point_uuid.trim() : null;
    const pointName = isPickup && typeof body.cdek_point_name === "string" ? body.cdek_point_name.trim() : null;
    const pointAddress = isPickup && typeof body.cdek_point_address === "string" ? body.cdek_point_address.trim() : null;
    if (isPickup && (!Number.isSafeInteger(cityCode) || cityCode <= 0 || !cityName ||
        (!pointCode && !pointUuid) || !pointName || !pointAddress)) {
      return json({ error: "Не удалось проверить выбранный пункт выдачи CDEK. Выберите город и ПВЗ заново." }, 400);
    }
    if (!isPickup && ["cdek_city_code","cdek_city_name","cdek_point_code","cdek_point_uuid","cdek_point_name","cdek_point_address"]
      .some((key) => body[key] !== undefined && body[key] !== null && body[key] !== "")) {
      return json({ error: "Данные ПВЗ переданы для другого способа доставки." }, 400);
    }

    const canonicalItems = requestedItems.map((item: any) => ({
      product_id: Number(item.product_id),
      quantity: Number(item.quantity),
    })).sort((a: any, b: any) => a.product_id - b.product_id);
    const canonicalRequest = {
      customer_name: customerName,
      customer_phone: customerPhone,
      address,
      payment,
      delivery_method: deliveryMethod,
      comment,
      items: canonicalItems,
      user_id: userId,
      cdek_city_code: cityCode,
      cdek_city_name: cityName,
      cdek_point_code: pointCode,
      cdek_point_uuid: pointUuid,
      cdek_point_name: pointName,
      cdek_point_address: pointAddress,
    };
    const hashBytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(canonicalRequest)),
    );
    const requestHash = Array.from(new Uint8Array(hashBytes))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

    const { data, error } = await serviceClient.rpc("fitfuel_create_order_secure", {
      p_customer_name: customerName,
      p_customer_phone: customerPhone,
      p_address: address,
      p_payment: payment,
      p_delivery_method: deliveryMethod,
      p_comment: comment,
      p_items: requestedItems,
      p_user_id: userId,
      p_cdek_city_code: cityCode,
      p_cdek_city_name: cityName,
      p_cdek_point_code: pointCode,
      p_cdek_point_uuid: pointUuid,
      p_cdek_point_name: pointName,
      p_cdek_point_address: pointAddress,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      const message = error.message || "";
      const status = message.includes("недоступен") ? 409 : 400;
      return json({ error: status === 409 ? message : (message || "Не удалось оформить заказ.") }, status);
    }
    return json({ order: data });
  } catch (_error) {
    return json({ error: "Не удалось оформить заказ. Повторите попытку позже." }, 500);
  }
});
