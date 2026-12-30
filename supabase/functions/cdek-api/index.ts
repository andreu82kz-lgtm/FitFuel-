
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGIN =
  "https://effervescent-melba-ff1a95.netlify.app";

const SENDER_CITY_CODE = 10212;
const CDEK_CURRENCY_KZT = 2;

const BASE = (Deno.env.get("CDEK_BASE_URL") || "")
  .trim()
  .replace(/\/+$/, "");

const CLIENT_ID = Deno.env.get("CDEK_CLIENT_ID") || "";
const CLIENT_SECRET = Deno.env.get("CDEK_CLIENT_SECRET") || "";

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: corsHeaders,
  });
}

function errorMessage(data: any): string {
  return (
    data?.message ||
    data?.requests?.[0]?.errors?.[0]?.message ||
    data?.errors?.[0]?.message ||
    data?.raw ||
    "Ошибка запроса CDEK"
  );
}

async function cdekRequest(
  url: string,
  options: RequestInit = {},
) {
  const response = await fetch(url, options);
  const text = await response.text();

  let data: any;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    // Не записываем тело ответа: в нём могут быть персональные данные.
    console.warn("[FitFuel CDEK] upstream_http_error", {
      path: new URL(url).pathname,
      status: response.status,
    });
    throw new Error(
      `CDEK HTTP ${response.status}: ${errorMessage(data)}`,
    );
  }

  return data;
}

// Авторизация CDEK
async function getToken(): Promise<string> {
  if (!BASE || !CLIENT_ID || !CLIENT_SECRET) {
    throw new Error(
      "Не настроены секреты CDEK_BASE_URL, CDEK_CLIENT_ID или CDEK_CLIENT_SECRET",
    );
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
  });

  const data = await cdekRequest(
    `${BASE}/oauth/token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    },
  );

  if (!data.access_token) {
    throw new Error("CDEK не вернул access_token");
  }

  return data.access_token;
}

// Получение городов Казахстана
async function getCities(token: string) {
  return await cdekRequest(
    `${BASE}/location/cities?country_codes=KZ&size=1000&page=0&lang=rus`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
}

// Поиск города по названию
async function findCity(
  token: string,
  cityName: string,
) {
  if (!cityName || cityName.trim().length < 2) {
    throw new Error("Укажите название города получателя");
  }

  const params = new URLSearchParams({
    name: cityName.trim(),
    country_code: "KZ",
  });

  const data = await cdekRequest(
    `${BASE}/location/suggest/cities?${params.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  const cities = Array.isArray(data) ? data : [];

  if (!cities.length) {
    throw new Error(
      `Город "${cityName}" не найден в справочнике CDEK`,
    );
  }

  const normalizeCityName = (value: unknown) =>
    String(value || "").trim().toLocaleLowerCase("ru-RU").replace(/ё/g, "е");
  const requestedName = normalizeCityName(cityName);
  const exactMatches = cities.filter((city: any) =>
    normalizeCityName(city.city) === requestedName
  );

  if (exactMatches.length !== 1) {
    throw new Error(
      exactMatches.length > 1
        ? "CDEK вернул несколько совпадений. Уточните название города."
        : `Точного совпадения для города "${cityName}" нет. Укажите полное название города.`,
    );
  }

  const city = exactMatches[0];

  if (!Number.isSafeInteger(Number(city.code)) || Number(city.code) <= 0) {
    throw new Error("CDEK не вернул корректный код города");
  }

  return city;
}

// Получение списка ПВЗ и постаматов
async function getDeliveryPoints(
  token: string,
  cityCode: number,
  type = "PVZ",
) {
  const params = new URLSearchParams({
    city_code: String(cityCode),
    country_code: "KZ",
    type,
    lang: "rus",
  });

  const data = await cdekRequest(
    `${BASE}/deliverypoints?${params.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (Array.isArray(data)) {
    return data;
  }

  if (Array.isArray(data?.items)) {
    return data.items;
  }

  return [];
}

// Расчёт стоимости доставки
async function calculate(
  token: string,
  body: any,
) {
  const recipientCode = Number(body.to_city_code);

  if (!Number.isInteger(recipientCode) || recipientCode <= 0) {
    throw new Error(
      "Укажите корректный код города получателя",
    );
  }

  const weight = Number(body.weight ?? 1000);
  const length = Number(body.length ?? 20);
  const width = Number(body.width ?? 15);
  const height = Number(body.height ?? 10);

  if (
    !Number.isFinite(weight) || weight <= 0 ||
    !Number.isFinite(length) || length <= 0 ||
    !Number.isFinite(width) || width <= 0 ||
    !Number.isFinite(height) || height <= 0
  ) {
    throw new Error("Проверьте вес и размеры посылки");
  }

  const requestBody = {
    type: 1,
    currency: CDEK_CURRENCY_KZT,
    lang: "rus",
    from_location: {
      code: SENDER_CITY_CODE,
    },
    to_location: {
      code: recipientCode,
    },
    packages: [
      {
        weight,
        length,
        width,
        height,
      },
    ],
  };

  const data = await cdekRequest(
    `${BASE}/calculator/tarifflist`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    },
  );

  const tariffs = Array.isArray(data.tariff_codes)
    ? data.tariff_codes
    : [];

  return {
    service: "FitFuel CDEK connector",
    mode: "sandbox",
    status: "calculation_success",
    sender: {
      city: "Петропавловск",
      code: SENDER_CITY_CODE,
    },
    recipient: {
      code: recipientCode,
    },
    package: {
      weight,
      length,
      width,
      height,
    },
    currency_requested: "KZT",
    cdek_currency_code: CDEK_CURRENCY_KZT,
    currency_returned: data.currency ?? null,
    tariffs,
    tariff_count: tariffs.length,
    raw: data,
  };
}


class TurnstileError extends Error {}

async function verifyTurnstile(token: string) {
  const secret = Deno.env.get("TURNSTILE_SECRET") || "";
  if (!secret) throw new Error("На сервере не настроен TURNSTILE_SECRET");
  if (!token || token.length < 20 || token.length > 4096) {
    throw new TurnstileError("Пройдите проверку защиты от ботов");
  }
  const form = new URLSearchParams({ secret, response: token });
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!response.ok) throw new TurnstileError("Не удалось проверить защиту Turnstile");
  const result = await response.json();
  if (result.success !== true ||
      result.hostname !== "effervescent-melba-ff1a95.netlify.app" ||
      result.action !== "fitfuel_cdek") {
    // Логируем только диагностические поля Cloudflare, никогда не сам токен.
    console.warn("[FitFuel CDEK] turnstile_rejected", {
      success: result.success === true,
      hostnameMatched: result.hostname === "effervescent-melba-ff1a95.netlify.app",
      actionMatched: result.action === "fitfuel_cdek",
      errorCodes: Array.isArray(result["error-codes"])
        ? result["error-codes"].slice(0, 10)
        : [],
    });
    throw new TurnstileError("Проверка Turnstile не пройдена. Повторите попытку");
  }
  const issued = Date.parse(result.challenge_ts || "");
  if (!Number.isFinite(issued) || Date.now() - issued > 5 * 60 * 1000 || issued > Date.now() + 30_000) {
    throw new TurnstileError("Срок проверки истёк. Повторите попытку");
  }
}

// Основной обработчик
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: corsHeaders,
    });
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { error: "Используйте POST-запрос" },
      405,
    );
  }

  const origin = req.headers.get("origin");

  if (origin && origin !== ALLOWED_ORIGIN) {
    console.warn("[FitFuel CDEK] origin_rejected", {
      originHost: (() => { try { return new URL(origin).host; } catch { return "invalid"; } })(),
    });
    return jsonResponse(
      { error: "Origin не разрешён" },
      403,
    );
  }

  let action = "unknown";
  try {
    const body = await req.json();
    action = String(body.action || "auth");
    await verifyTurnstile(String(body.turnstile_token || ""));

    // Проверка авторизации
    if (action === "auth") {
      await getToken();

      return jsonResponse({
        service: "FitFuel CDEK connector",
        mode: "sandbox",
        status: "authorized",
        tokenType: "bearer",
        message: "CDEK sandbox OAuth authorization succeeded.",
      });
    }

    const token = await getToken();

    // Проверка города отправления
    if (action === "sender_city") {
      const cities = await getCities(token);
      const list = Array.isArray(cities) ? cities : [];

      const sender = list.find((city: any) =>
        Number(city.code) === SENDER_CITY_CODE
      );

      if (!sender) {
        return jsonResponse({
          service: "FitFuel CDEK connector",
          mode: "sandbox",
          status: "sender_city_not_found",
          expected_code: SENDER_CITY_CODE,
        }, 404);
      }

      return jsonResponse({
        service: "FitFuel CDEK connector",
        mode: "sandbox",
        status: "sender_city_found",
        sender,
      });
    }

    // Справочник городов
    if (action === "cities") {
      const cities = await getCities(token);

      return jsonResponse({
        service: "FitFuel CDEK connector",
        mode: "sandbox",
        status: "cities_loaded",
        cities,
      });
    }

    // Поиск города получателя
    if (action === "recipient_city") {
      const city = await findCity(
        token,
        String(body.to_city || ""),
      );

      return jsonResponse({
        service: "FitFuel CDEK connector",
        mode: "sandbox",
        status: "recipient_city_found",
        recipient: {
          code: city.code,
          city_uuid: city.city_uuid ?? null,
          city: city.city,
          country_code: city.country_code ?? "KZ",
        },
      });
    }

    // Список ПВЗ
    if (action === "delivery_points") {
      const cityCode = Number(body.city_code);
      const type = String(body.type || "PVZ").toUpperCase();

      if (!Number.isInteger(cityCode) || cityCode <= 0) {
        throw new Error("Некорректный код города");
      }

      if (!["PVZ", "POSTAMAT", "ALL"].includes(type)) {
        throw new Error(
          "Тип должен быть PVZ, POSTAMAT или ALL",
        );
      }

      const points = await getDeliveryPoints(
        token,
        cityCode,
        type,
      );

      return jsonResponse({
        service: "FitFuel CDEK connector",
        mode: "sandbox",
        status: "delivery_points_loaded",
        city_code: cityCode,
        type,
        points_count: points.length,
        points,
      });
    }

    // Расчёт стоимости
    if (action === "calculate") {
      const result = await calculate(token, body);
      return jsonResponse(result);
    }


    return jsonResponse({
      service: "FitFuel CDEK connector",
      mode: "sandbox",
      status: "unknown_action",
      supported_actions: [
        "auth",
        "cities",
        "sender_city",
        "recipient_city",
        "delivery_points",
        "calculate",
      ],
    }, 400);

  } catch (error) {
    console.warn("[FitFuel CDEK] request_failed", {
      action,
      category: error instanceof TurnstileError ? "turnstile" : "request_or_upstream",
      status: error instanceof TurnstileError ? 403 : 500,
      // Сообщение ошибки намеренно не логируется: оно может содержать данные запроса.
    });
    return jsonResponse({
      service: "FitFuel CDEK connector",
      mode: "sandbox",
      status: "error",
      message: error instanceof Error
        ? error.message
        : "Неизвестная ошибка",
    }, error instanceof TurnstileError ? 403 : 500);
  }
});
