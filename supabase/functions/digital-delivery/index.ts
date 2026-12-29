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
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Требуется вход в аккаунт" }, 401);

    const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = Deno.env.toObject();
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Server configuration unavailable");
    }

    const token = authorization.slice("Bearer ".length);
    const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Сессия недействительна. Войдите снова." }, 401);

    const body = await req.json().catch(() => ({}));
    const orderId = typeof body.order_id === "string" ? body.order_id : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
      return json({ error: "Некорректный номер заказа" }, 400);
    }

    const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await serviceClient.rpc("fitfuel_claim_digital_order_items", {
      p_order_id: orderId,
      p_user_id: authData.user.id,
    });

    if (error) {
      const message = error.message || "";
      const status = message.includes("только после подтверждения оплаты") ? 403
        : message.includes("не найден или недоступен") ? 404
        : message.includes("Недостаточно цифровых экземпляров") ? 409
        : 400;
      return json({
        error: status === 403 ? "Оплата заказа ещё не подтверждена."
          : status === 404 ? "Заказ не найден или недоступен."
          : status === 409 ? "Цифровой товар временно отсутствует. Обратитесь в поддержку."
          : "Не удалось получить цифровые товары.",
      }, status);
    }

    const deliveredItems = Array.isArray(data?.delivered_items) ? data.delivered_items : [];
    const signedItems = await Promise.all(deliveredItems.map(async (item: Record<string, unknown>) => {
      const path = typeof item.file_path === "string" ? item.file_path.trim() : "";
      if (!path) return { ...item, file_url: null };
      // Paths are read only from the private inventory row returned by the
      // ownership/payment-checked database RPC, never from browser input.
      if (path.startsWith("/") || path.split("/").some(part => part === "..") || path.includes("\\") || path.length > 1024) {
        throw new Error("Invalid stored digital file path");
      }
      const { data: signed, error: signError } = await serviceClient.storage
        .from("digital-files")
        .createSignedUrl(path, 600, { download: true });
      if (signError || !signed?.signedUrl) throw new Error("Unable to sign digital file");
      return { ...item, file_url: signed.signedUrl };
    }));

    const deliveredItems = Array.isArray(data?.delivered_items) ? data.delivered_items : [];
    const signedItems = await Promise.all(deliveredItems.map(async (item: Record<string, unknown>) => {
      const path = typeof item.file_path === "string" ? item.file_path.trim() : "";
      if (!path) return { ...item, file_url: null };
      // File paths come only from the database RPC after order ownership and
      // payment checks; never accept a storage path from the browser.
      if (path.startsWith("/") || path.split("/").some(part => part === "..") || path.includes("\\\\") || path.length > 1024) {
        throw new Error("Invalid stored digital file path");
      }
      const { data: signed, error: signError } = await serviceClient.storage
        .from("digital-files")
        .createSignedUrl(path, 600, { download: true });
      if (signError || !signed?.signedUrl) throw new Error("Unable to sign digital file");
      return { ...item, file_url: signed.signedUrl };
    }));

    return json({ ...data, delivered_items: signedItems });
  } catch (_error) {
    return json({ error: "Не удалось подготовить защищённую ссылку. Повторите попытку или обратитесь в поддержку." }, 500);
  }
});
