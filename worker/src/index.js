/**
 * Cloudflare Worker proxy para Mis Horas Extras.
 *
 * Funciones:
 *  - GET  /health       -> estado de configuración (sin exponer secretos)
 *  - POST /api/gemini   -> reenvía peticiones a Gemini usando env.GEMINI_API_KEY
 *  - POST /api/feedback -> envía comentarios al correo del autor (Web3Forms o Resend)
 *
 * Secretos esperados en Cloudflare (Settings -> Variables and Secrets -> Encrypt):
 *  - GEMINI_API_KEY        (obligatorio para IA incluida en modo Demo)
 *  - WEB3FORMS_ACCESS_KEY  (recomendado para correo directo a Gmail)
 *  - RESEND_API_KEY        (alternativa opcional si no usas Web3Forms)
 */

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const ALLOWED_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-4-hydrogen'
]);

const ALLOWED_CATEGORIES = new Set(['sugerencia', 'error', 'opinion', 'otro']);

const CATEGORY_LABELS = {
  sugerencia: 'Sugerencia',
  error: 'Reporte de fallo',
  opinion: 'Opinión',
  otro: 'Otro'
};

const MAX_GEMINI_BODY_BYTES = 65536;
const MAX_FEEDBACK_BODY_BYTES = 8192;
const MAX_CONTENTS_ITEMS = 32;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_ALLOWED_ORIGINS = [
  'https://pedroandreutorres-dev.github.io',
  'http://localhost:8080',
  'http://127.0.0.1:8080'
];

// Almacén en memoria como respaldo cuando no hay RATE_LIMIT_KV enlazado
const memoryBuckets = new Map();

function parseAllowedOrigins(env) {
  const raw = String(env?.ALLOWED_ORIGINS || '').trim();
  const list = raw
    ? raw.split(',').map((item) => item.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  return new Set(list.map((item) => item.replace(/\/+$/, '')));
}

function isOriginAllowed(origin, env) {
  if (!origin) return true;
  const normalized = origin.replace(/\/+$/, '');
  const allowed = parseAllowedOrigins(env);
  if (allowed.has(normalized)) return true;

  // Permitir cualquier puerto local durante pruebas en desarrollo
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
    return true;
  }
  return false;
}

function buildCorsHeaders(origin, allowed) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
  if (origin && allowed) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(body, status, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders
    }
  });
}

function scrubSecrets(text, secret) {
  let out = String(text || '');
  if (secret && secret.length >= 8) {
    out = out.split(secret).join('[clave oculta]');
  }
  return out.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[clave oculta]');
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function toPositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function readSlidingTimestamps(key, env, now, windowMs) {
  if (env?.RATE_LIMIT_KV && typeof env.RATE_LIMIT_KV.get === 'function') {
    try {
      const raw = await env.RATE_LIMIT_KV.get(key);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        return parsed.filter((ts) => typeof ts === 'number' && now - ts < windowMs);
      }
    } catch {
      // Continuar con lista vacía si KV falla puntualmente
    }
    return [];
  }

  const existing = memoryBuckets.get(key) || [];
  const active = existing.filter((ts) => now - ts < windowMs);
  if (active.length === 0) {
    memoryBuckets.delete(key);
  } else {
    memoryBuckets.set(key, active);
  }
  return active;
}

async function writeSlidingTimestamps(key, timestamps, env, windowMs) {
  if (env?.RATE_LIMIT_KV && typeof env.RATE_LIMIT_KV.put === 'function') {
    try {
      const ttlSeconds = Math.max(60, Math.ceil(windowMs / 1000) + 60);
      await env.RATE_LIMIT_KV.put(key, JSON.stringify(timestamps), { expirationTtl: ttlSeconds });
    } catch {
      // Ignorar fallo de escritura en KV para no bloquear usuarios legítimos
    }
    return;
  }

  // Limpieza simple si el mapa crece demasiado en memoria
  if (memoryBuckets.size > 5000) {
    memoryBuckets.clear();
  }
  memoryBuckets.set(key, timestamps);
}

async function checkRateLimit({ scope, ip, env, windows }) {
  const now = Date.now();
  const pendingWrites = [];

  for (const w of windows) {
    const key = `rl:${scope}:${w.label}:${ip}`;
    const active = await readSlidingTimestamps(key, env, now, w.ms);
    if (active.length >= w.limit) {
      return { allowed: false, window: w.label };
    }
    pendingWrites.push({ key, list: [...active, now], ms: w.ms });
  }

  for (const item of pendingWrites) {
    await writeSlidingTimestamps(item.key, item.list, env, item.ms);
  }

  return { allowed: true };
}

async function readBodyLimited(request, maxBytes) {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { tooLarge: true, text: '' };
  }

  const text = new TextDecoder('utf-8').decode(buffer);
  return { tooLarge: false, text };
}

function isValidGeminiPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (!Array.isArray(payload.contents) || payload.contents.length === 0) return false;
  if (payload.contents.length > MAX_CONTENTS_ITEMS) return false;
  if (!Array.isArray(payload.tools) || payload.tools.length === 0) return false;

  const declaredNames = new Set();
  for (const tool of payload.tools) {
    const decls = tool?.functionDeclarations;
    if (!Array.isArray(decls)) continue;
    for (const d of decls) {
      if (typeof d?.name === 'string') {
        declaredNames.add(d.name);
      }
    }
  }

  return declaredNames.has('query_overtime_logs') || declaredNames.has('send_analysis_response');
}

async function handleGemini(request, env, corsHeaders) {
  if (!env?.GEMINI_API_KEY) {
    return jsonResponse(
      {
        error: {
          message: 'El servicio de IA incluida aún no está configurado en el servidor.',
          code: 'PROXY_NOT_CONFIGURED'
        }
      },
      503,
      corsHeaders
    );
  }

  const { tooLarge, text } = await readBodyLimited(request, MAX_GEMINI_BODY_BYTES);
  if (tooLarge) {
    return jsonResponse(
      { error: { message: 'La petición excede el tamaño máximo permitido.' } },
      413,
      corsHeaders
    );
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonResponse(
      { error: { message: 'El cuerpo JSON no es válido.' } },
      400,
      corsHeaders
    );
  }

  const model = String(body?.model || '').trim();
  if (!ALLOWED_MODELS.has(model)) {
    return jsonResponse(
      { error: { message: 'Modelo no permitido por el servidor de demostración.' } },
      400,
      corsHeaders
    );
  }

  if (!isValidGeminiPayload(body?.payload)) {
    return jsonResponse(
      { error: { message: 'Formato de consulta no válido.' } },
      400,
      corsHeaders
    );
  }

  const ip = getClientIp(request);
  const limitResult = await checkRateLimit({
    scope: 'gemini',
    ip,
    env,
    windows: [
      { label: '1h', ms: HOUR_MS, limit: toPositiveInt(env.GEMINI_HOURLY_LIMIT, 20) },
      { label: '24h', ms: DAY_MS, limit: toPositiveInt(env.GEMINI_DAILY_LIMIT, 50) }
    ]
  });

  if (!limitResult.allowed) {
    return jsonResponse(
      {
        error: {
          message: 'Has alcanzado el límite de consultas de la demo por ahora. Espera un poco o añade tu propia API Key gratuita en Ajustes.',
          code: 'DEMO_RATE_LIMIT'
        }
      },
      429,
      corsHeaders
    );
  }

  const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;
  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY
      },
      body: JSON.stringify(body.payload)
    });

    const rawText = await upstream.text();
    const safeText = scrubSecrets(rawText, env.GEMINI_API_KEY);
    return new Response(safeText, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...corsHeaders
      }
    });
  } catch (err) {
    return jsonResponse(
      {
        error: {
          message: scrubSecrets(err?.message || 'Error de conexión con Gemini.', env.GEMINI_API_KEY)
        }
      },
      502,
      corsHeaders
    );
  }
}

async function handleFeedback(request, env, corsHeaders) {
  const { tooLarge, text } = await readBodyLimited(request, MAX_FEEDBACK_BODY_BYTES);
  if (tooLarge) {
    return jsonResponse(
      { error: 'El mensaje es demasiado largo.' },
      413,
      corsHeaders
    );
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonResponse(
      { error: 'El cuerpo JSON no es válido.' },
      400,
      corsHeaders
    );
  }

  // Honeypot silencioso contra bots
  if (String(body?.website || '').trim() !== '') {
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  const rawCategory = String(body?.category || 'sugerencia').trim().toLowerCase();
  const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : 'sugerencia';
  const categoryLabel = CATEGORY_LABELS[category] || 'Sugerencia';

  const message = String(body?.message || '').trim();
  if (message.length < 5 || message.length > 2000) {
    return jsonResponse(
      { error: 'Escribe un comentario de entre 5 y 2000 caracteres.' },
      400,
      corsHeaders
    );
  }

  const replyEmail = String(body?.replyEmail || '').trim();
  if (replyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) {
    return jsonResponse(
      { error: 'El correo de respuesta no parece válido.' },
      400,
      corsHeaders
    );
  }

  const appVersion = String(body?.appVersion || 'v0.15 beta').trim().slice(0, 40);

  const ip = getClientIp(request);
  const limitResult = await checkRateLimit({
    scope: 'feedback',
    ip,
    env,
    windows: [
      { label: '1h', ms: HOUR_MS, limit: toPositiveInt(env?.FEEDBACK_HOURLY_LIMIT, 5) }
    ]
  });

  if (!limitResult.allowed) {
    return jsonResponse(
      { error: 'Has enviado varios mensajes recientemente. Inténtalo más tarde.' },
      429,
      corsHeaders
    );
  }

  const subject = `[Mis Horas Extras ${appVersion}] ${categoryLabel}`;
  const formattedText = [
    `Tipo: ${categoryLabel}`,
    `Versión: ${appVersion}`,
    `Correo de respuesta: ${replyEmail || 'No indicado'}`,
    '',
    'Comentario:',
    message
  ].join('\n');

  if (env?.WEB3FORMS_ACCESS_KEY) {
    try {
      const w3Payload = {
        access_key: env.WEB3FORMS_ACCESS_KEY,
        subject,
        from_name: 'Mis Horas Extras Feedback',
        message: formattedText
      };
      if (replyEmail) {
        w3Payload.replyto = replyEmail;
      }

      const w3Res = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(w3Payload)
      });

      const w3Data = await w3Res.json().catch(() => ({}));
      if (!w3Res.ok || w3Data?.success === false) {
        return jsonResponse(
          { error: 'No se pudo entregar el correo en este momento.' },
          502,
          corsHeaders
        );
      }

      return jsonResponse({ ok: true }, 200, corsHeaders);
    } catch {
      return jsonResponse(
        { error: 'Error de red al enviar el comentario.' },
        502,
        corsHeaders
      );
    }
  }

  if (env?.RESEND_API_KEY) {
    try {
      const resendPayload = {
        from: 'Mis Horas Extras <onboarding@resend.dev>',
        to: [String(env.FEEDBACK_TO_EMAIL || 'pedroandreutorres@gmail.com')],
        subject,
        text: formattedText
      };
      if (replyEmail) {
        resendPayload.reply_to = replyEmail;
      }

      const resendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${env.RESEND_API_KEY}`
        },
        body: JSON.stringify(resendPayload)
      });

      if (!resendRes.ok) {
        return jsonResponse(
          { error: 'No se pudo entregar el correo en este momento.' },
          502,
          corsHeaders
        );
      }

      return jsonResponse({ ok: true }, 200, corsHeaders);
    } catch {
      return jsonResponse(
        { error: 'Error de red al enviar el comentario.' },
        502,
        corsHeaders
      );
    }
  }

  return jsonResponse(
    {
      error: 'Canal de correo no configurado todavía en el Worker.',
      code: 'FEEDBACK_NOT_CONFIGURED'
    },
    503,
    corsHeaders
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = isOriginAllowed(origin, env);
    const corsHeaders = buildCorsHeaders(origin, allowed);

    if (origin && !allowed) {
      return jsonResponse({ error: 'Origen no autorizado.' }, 403, corsHeaders);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse(
        {
          ok: true,
          service: 'horas-extras-proxy',
          geminiReady: Boolean(env?.GEMINI_API_KEY),
          feedbackReady: Boolean(env?.WEB3FORMS_ACCESS_KEY || env?.RESEND_API_KEY)
        },
        200,
        corsHeaders
      );
    }

    if (url.pathname === '/api/gemini' && request.method === 'POST') {
      return handleGemini(request, env, corsHeaders);
    }

    if (url.pathname === '/api/feedback' && request.method === 'POST') {
      return handleFeedback(request, env, corsHeaders);
    }

    return jsonResponse({ error: 'Ruta no encontrada.' }, 404, corsHeaders);
  }
};
