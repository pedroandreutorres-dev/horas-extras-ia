/**
 * Configuración pública de cliente (nunca pongas claves API ni secretos aquí).
 *
 * Tras desplegar el Cloudflare Worker de la carpeta /worker,
 * pega aquí la URL pública que te dé Cloudflare, por ejemplo:
 *   export const DEMO_PROXY_URL = 'https://horas-extras-proxy.tu-subdominio.workers.dev';
 */
export const DEMO_PROXY_URL = '';

/**
 * Dirección de contacto ensamblada en tiempo de ejecución para evitar
 * exponerla en texto plano en el HTML estático.
 */
export const FEEDBACK_EMAIL = ['pedroandreutorres', 'gmail.com'].join('@');

export function getDemoProxyBaseUrl() {
  return String(DEMO_PROXY_URL || '').trim().replace(/\/+$/, '');
}

export function isDemoProxyConfigured() {
  const base = getDemoProxyBaseUrl();
  return /^https?:\/\/.+/i.test(base);
}
