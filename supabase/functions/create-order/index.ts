import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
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

  try {
    const authorization = req.headers.get("Authorization") || "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "Требуется подключение к магазину." }, 401);

    const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = Deno.env.toObject();
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Server configuration unavailable");
    }

    const token = authorization.slice("Bearer ".length).trim();
    let userId: string | null = null;

    // The public anon key represents a guest checkout. Any other bearer token
    // must resolve to a real Supabase Auth user before it can be attached to an order.
    if (token !== SUPABASE_ANON_KEY) {
      const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: authData, error: authError } = await authClient.auth.getUser(token);
      if (authError || !authData.user) return json({ error: "Сессия недействительна. Войдите снова." }, 401);
      userId = authData.user.id;
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "Некорректные данные заказа." }, 400);
    }

    const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await serviceClient.rpc("fitfuel_create_order_secure", {
      p_customer_name: typeof body.customer_name === "string" ? body.customer_name : "",
      p_customer_phone: typeof body.customer_phone === "string" ? body.customer_phone : "",
      p_address: typeof body.address === "string" ? body.address : "",
      p_payment: typeof body.payment === "string" ? body.payment : "",
      p_delivery_method: typeof body.delivery_method === "string" ? body.delivery_method : "",
      p_comment: typeof body.comment === "string" ? body.comment : "",
      p_items: Array.isArray(body.items) ? body.items : [],
      p_user_id: userId,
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
