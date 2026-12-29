import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Требуется вход администратора." }, 401);
    const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = Deno.env.toObject();
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("Server configuration unavailable");
    const token = authorization.slice(7);
    const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await authClient.auth.getUser(token);
    if (authError || !auth.user) return json({ error: "Сессия недействительна." }, 401);
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: authorization } } });
    const { data: admin, error: adminError } = await userClient.rpc("is_admin");
    if (adminError || admin !== true) return json({ error: "Недостаточно прав." }, 403);

    const form = await req.formData();
    const productId = Number(form.get("product_id"));
    const file = form.get("file");
    if (!Number.isSafeInteger(productId) || productId <= 0 || !(file instanceof File)) return json({ error: "Не указан товар или файл." }, 400);
    if (file.size <= 0 || file.size > 25 * 1024 * 1024) return json({ error: "Размер файла должен быть от 1 байта до 25 МБ." }, 413);
    const allowed = new Set(["application/pdf", "application/zip", "application/octet-stream", "image/png", "image/jpeg", "image/webp", "text/plain"]);
    if (!allowed.has(file.type)) return json({ error: "Формат не поддерживается. Разрешены PDF, ZIP, изображения и TXT." }, 415);

    const service = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: product, error: productError } = await service.from("products").select("id,product_type").eq("id", productId).eq("product_type", "digital").maybeSingle();
    if (productError || !product) return json({ error: "Цифровой товар не найден." }, 404);

    const cleanName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-100) || "download";
    const path = productId + "/" + crypto.randomUUID() + "-" + cleanName;
    const { error: uploadError } = await service.storage.from("digital-files").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (uploadError) throw uploadError;
    const { error: inventoryError } = await service.from("digital_inventory").insert({ product_id: productId, file_path: path, status: "available" });
    if (inventoryError) {
      await service.storage.from("digital-files").remove([path]);
      throw inventoryError;
    }
    return json({ ok: true, file_name: file.name });
  } catch (error) {
    console.error("digital-file-upload", error);
    return json({ error: "Не удалось сохранить цифровой файл." }, 500);
  }
});