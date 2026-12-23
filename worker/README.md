# Proxy Cloudflare Worker · Mis Horas Extras

Este Worker gratuito permite ofrecer **IA incluida (sin que cada usuario tenga que pegar su clave)** y **envío directo de comentarios a Gmail** sin exponer ninguna API Key en el repositorio ni en el navegador.

## Qué protege
- Tu `GEMINI_API_KEY` vive cifrada como **Secret** en Cloudflare.
- Solo acepta peticiones desde `https://pedroandreutorres-dev.github.io` (y `localhost` en pruebas).
- Limita el uso por IP (`20`/hora y `50`/día para IA; `5`/hora para feedback).
- Solo permite los 4 modelos gratuitos definidos en la app.

---

## Opción 1 · Desde el panel web de Cloudflare (sin instalar nada)

1. Crea cuenta gratuita en [Cloudflare](https://dash.cloudflare.com/) (no pide tarjeta).
2. Ve a **Workers & Pages → Create → Create Worker**, nómbralo `horas-extras-proxy` y pulsa **Deploy**.
3. Pulsa **Edit code**, sustituye el contenido por el archivo [`src/index.js`](./src/index.js) y pulsa **Deploy**.
4. Ve a **Settings → Variables and Secrets → Add** y añade como tipo **Secret**:
   - `GEMINI_API_KEY`: tu API Key de [Google AI Studio](https://aistudio.google.com/apikey).
   - `WEB3FORMS_ACCESS_KEY`: tu clave gratuita de [Web3Forms](https://web3forms.com/) asociada a `pedroandreutorres@gmail.com` *(o `RESEND_API_KEY` si prefieres Resend)*.
5. *(Opcional)* Añade como variables de texto normal: `ALLOWED_ORIGINS`, `GEMINI_HOURLY_LIMIT`, `GEMINI_DAILY_LIMIT`, `FEEDBACK_HOURLY_LIMIT` (por defecto ya trae los valores de [`wrangler.toml`](./wrangler.toml)).
6. Copia la URL pública del Worker (ej. `https://horas-extras-proxy.tu-subdominio.workers.dev`) y pégala en `DEMO_PROXY_URL` dentro de [`../js/config.js`](../js/config.js).
7. Haz `commit` y `push`.

---

## Opción 2 · Con CLI (`wrangler`)

```powershell
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put WEB3FORMS_ACCESS_KEY
```

*(Opcional)* Para límites de tasa compartidos entre todos los nodos de Cloudflare, crea un namespace KV (`npx wrangler kv namespace create RATE_LIMIT_KV`), descomenta `[[kv_namespaces]]` en [`wrangler.toml`](./wrangler.toml) y vuelve a desplegar.

---

## Comprobación rápida

Abre en el navegador:

```text
https://horas-extras-proxy.tu-subdominio.workers.dev/health
```

Debe responder:

```json
{
  "ok": true,
  "service": "horas-extras-proxy",
  "geminiReady": true,
  "feedbackReady": true
}
```
