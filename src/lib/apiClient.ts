/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * apiClient.ts — Cliente HTTP centralizado del EHR Clínico
 * ============================================================
 * Responsabilidades:
 *  1. Adjunta automáticamente el Bearer token (mind_token) a cada petición.
 *  2. Detecta la ÚNICA respuesta 403 que de verdad significa "cierra la
 *     sesión" — cuenta u organización desactivada (code ACCOUNT_INACTIVE,
 *     ver /auth/sync y /auth/login en Mind) — y en ESE caso dispara el
 *     CustomEvent global 'forbidden-access' para que App.tsx limpie la
 *     sesión y muestre el mensaje de suspensión.
 *  3. Para CUALQUIER OTRO 403 — y hay decenas en el backend: falta un
 *     permiso puntual (RBAC_INSUFFICIENT_ROLE), un módulo no habilitado para
 *     el tenant (PROGRAMS_NOT_ENABLED, ACCESS_CODES_NOT_ENABLED...), un
 *     recurso de otro tenant (CROSS_TENANT_DENIED), o ninguno de los
 *     anteriores — NO cierra la sesión: devuelve la Response tal cual, para
 *     que cada pantalla decida qué hacer (mostrar un aviso local, ocultar
 *     una opción, o simplemente ignorarlo si era una llamada opcional).
 *
 *     Antes CUALQUIER 403 disparaba el cierre de sesión, sin mirar el motivo
 *     — un DIRECTIVO sin el permiso puntual de Proyectos de investigación
 *     veía "su organización está suspendida" y quedaba deslogueado solo por
 *     abrir Códigos de acceso, que de paso intenta cargar (opcionalmente)
 *     las oleadas de investigación para un selector. Ese código YA sabía
 *     manejar el 403 con gracia (`res.ok ? ... : { projects: [] }`) — nunca
 *     llegaba a ejecutarse porque este interceptor tiraba el error antes.
 *
 * USO:
 *   import { apiFetch } from '../lib/apiClient';
 *   const data = await apiFetch('/patients');
 */

// La URL del backend se resuelve sola en dev: se deriva del propio hostname
// con el que se cargó esta página (window.location.hostname) en vez de una
// IP fija en .env — así, sea que abras el EHR por `localhost` (mismo PC) o
// por la IP LAN del PC (celular/tablet en la misma red), apunta al backend
// correcto SIN que nadie tenga que editar `.env` cada vez que el router
// reasigna otra IP por DHCP (mismo problema, y misma solución, que ya se
// aplicó en mindhealth-mobile/src/services/api.client.ts). VITE_API_URL
// sigue existiendo como override explícito para casos que sí lo necesitan:
// apuntar a un backend remoto/staging, o cuando no hay window (SSR/build).
// Exportada porque decenas de archivos en este repo todavía arman su propia
// URL de fetch a mano (`${import.meta.env.VITE_API_URL}/api/...`) en vez de
// pasar por apiFetch — hasta que se migren todos a apiFetch, al menos
// comparten este mismo resolver en vez de repetir la lógica (y el bug) cada
// uno por su cuenta.
export function getApiBase(): string {
  const explicit = import.meta.env.VITE_API_URL as string | undefined;
  if (explicit) return explicit.replace(/\/$/, '');
  if (typeof window !== 'undefined' && window.location?.hostname) {
    return `http://${window.location.hostname}:3001`;
  }
  return 'http://localhost:9000';
}

const API_BASE = getApiBase();

// ────────────────────────────────────────────────────────────────────────────
// EVENTO GLOBAL — 403 Forbidden
// App.tsx escucha este evento para limpiar sesión y mostrar el banner de
// suspensión sin necesidad de pasar callbacks o contextos.
// ────────────────────────────────────────────────────────────────────────────
export const FORBIDDEN_ACCESS_EVENT = 'forbidden-access';

// ────────────────────────────────────────────────────────────────────────────
// EVENTO GLOBAL — nueva cita asignada
// El polling de notificaciones vive una sola vez en App.tsx (para llegarle a
// cualquier rol, no solo a PsychologistPortal — ver historial de por qué se
// movió). PsychologistPortal.tsx escucha este evento para refrescar su propia
// lista de citas sin que App.tsx necesite conocer ese hook.
// ────────────────────────────────────────────────────────────────────────────
export const NEW_APPOINTMENT_EVENT = 'staff-new-appointment';

// ────────────────────────────────────────────────────────────────────────────
// EVENTO GLOBAL — abrir una cita puntual desde la campana de notificaciones
// Navbar.tsx no conoce el estado interno de PsychologistPortal.tsx (modal de
// detalle, tab activo) — dispara este evento con el `data` estructurado que
// ya viene en la notificación (ver Notification.data en schema.prisma) y
// PsychologistPortal.tsx arma el objeto de calendario y abre el modal.
// ────────────────────────────────────────────────────────────────────────────
export const OPEN_APPOINTMENT_EVENT = 'open-appointment-from-notification';

// ────────────────────────────────────────────────────────────────────────────
// EVENTO GLOBAL — se creó/editó una cita en esta misma sesión del navegador
// DelegatedAppointmentModal.tsx es el ÚNICO lugar donde se crean/editan citas
// en todo el frontend (se monta en PacientesPanel, ReportsPanel, AdminPortal y
// PsychologistPortal) — dispara este evento ahí, una sola vez, en lugar de
// que cada pantalla que tenga su propia instancia de useAppointments()
// necesite refrescar a ciegas (p. ej. cada vez que se entra a una pestaña).
// Quien lo escucha decide si le aplica (p. ej. el calendario de "Tablero
// Gerencial" en AdminPortal) y hace su propio refetch en segundo plano.
// ────────────────────────────────────────────────────────────────────────────
export const APPOINTMENTS_CHANGED_EVENT = 'appointments-changed';

function dispatchForbiddenAccess(): void {
  const event = new CustomEvent(FORBIDDEN_ACCESS_EVENT, {
    bubbles: true,
    detail: {
      message:
        'El acceso para su organización se encuentra temporalmente suspendido. Contacte a su administrador.',
      timestamp: new Date().toISOString(),
    },
  });
  window.dispatchEvent(event);
}

// ────────────────────────────────────────────────────────────────────────────
// CLIENTE PRINCIPAL
// Wrapper sobre fetch nativo con adjunción automática de token y guardia 403.
// ────────────────────────────────────────────────────────────────────────────
export interface ApiClientOptions extends RequestInit {
  /** Si es true, no se adjunta el header Authorization (ej. endpoints públicos). */
  skipAuth?: boolean;
}

/**
 * Realiza una petición HTTP al backend del EHR.
 *
 * @param path    Ruta relativa al API_BASE (ej. '/patients', '/auth/sync')
 * @param options Opciones estándar de fetch + `skipAuth`
 * @returns       Response de fetch, ya verificada de errores 403.
 * @throws        Error en caso de 403 (después de despachar el evento global)
 *                o cualquier error de red.
 */
export async function apiFetch(
  path: string,
  options: ApiClientOptions = {}
): Promise<Response> {
  const { skipAuth = false, ...fetchOptions } = options;

  // Construir headers, adjuntando Bearer token si existe y no se omite auth
  const headers = new Headers(fetchOptions.headers);

  if (!skipAuth) {
    const token = localStorage.getItem('mind_token');
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  // Establecer Content-Type por defecto solo si no se establece ya
  if (!headers.has('Content-Type') && !(fetchOptions.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;

  let response: Response;

  try {
    response = await fetch(url, {
      ...fetchOptions,
      headers,
    });
  } catch (networkError: any) {
    // Error de red (sin conectividad, CORS, etc.) — propagar sin despachar evento
    console.error('[apiClient] ❌ Error de red:', networkError.message);
    throw networkError;
  }

  // ── Interceptor 403: SOLO cuenta/organización desactivada ───────────────
  // Se clona la respuesta para leer `code` sin consumir el body que el
  // caller todavía necesita (p. ej. AccessCodesPanel espera poder hacer su
  // propio `res.ok ? res.json() : ...` sobre este mismo objeto Response).
  if (response.status === 403) {
    let code: string | undefined;
    try {
      code = (await response.clone().json())?.code;
    } catch {
      // Body no era JSON o venía vacío — no es el 403 de cuenta desactivada.
    }
    if (code === 'ACCOUNT_INACTIVE') {
      console.warn('[apiClient] 🔒 Cuenta/organización desactivada — cerrando sesión.', { url });
      dispatchForbiddenAccess();
      throw new Error('FORBIDDEN_ACCESS: Cuenta u organización desactivada.');
    }
    // Cualquier otro 403 (permiso puntual, módulo no habilitado, cross-tenant...)
    // se devuelve tal cual — no es un cierre de sesión, es una respuesta más
    // que el caller ya sabe leer con response.ok/response.status.
  }

  return response;
}

/**
 * Conveniencia: realiza una petición GET y devuelve el JSON parseado.
 */
export async function apiGet<T = unknown>(
  path: string,
  options: ApiClientOptions = {}
): Promise<T> {
  const res = await apiFetch(path, { method: 'GET', ...options });
  return res.json() as Promise<T>;
}

/**
 * Conveniencia: realiza una petición POST con body JSON y devuelve el JSON.
 */
export async function apiPost<T = unknown>(
  path: string,
  body: unknown,
  options: ApiClientOptions = {}
): Promise<T> {
  const res = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(body),
    ...options,
  });
  return res.json() as Promise<T>;
}
