/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef } from 'react';
import { User, Patient, resolveRole } from './types';
import { WorkspaceContext } from './components/ContextSwitcher';
import Login from './pages/Login';
import SignConsent from './pages/SignConsent';
import CancelAppointment from './pages/CancelAppointment';
import InvitationLanding from './pages/InvitationLanding';
import ProgramParticipant from './pages/ProgramParticipant';
import TrainingTaskParticipant from './pages/TrainingTaskParticipant';
import TrainingFacilitatorChecklist from './pages/TrainingFacilitatorChecklist';
import ProgramsPortal from './pages/ProgramsPortal';
import AnswerAssessment from './pages/AnswerAssessment';
import AnswerSatisfactionSurvey from './pages/AnswerSatisfactionSurvey';
import PsychologistPortal from './pages/PsychologistPortal';
import AdminPortal from './pages/AdminPortal';
import ForcePasswordChange from './pages/ForcePasswordChange';
import Navbar from './components/Navbar';
import DrMindChat from './components/DrMindChat';
import { Bot, ShieldAlert, AlertTriangle, X } from 'lucide-react';
import { FORBIDDEN_ACCESS_EVENT, NEW_APPOINTMENT_EVENT, getApiBase } from './lib/apiClient';
import { playNotificationChime } from './lib/notificationSound';
import { Toaster, toast, type Toast } from 'react-hot-toast';
import { invalidateCompaniesCache } from './hooks/useCompanies';
import { invalidateSelectoresCache } from './components/DelegatedAppointmentModal';
import { invalidatePatientsListCache } from './components/EHR/PacientesPanel';
import { invalidatePendingDocsCache } from './components/EHR/PendingDocumentationTab';
import { invalidateExpedientesCache } from './components/EHR/ClinicalRecordsList';

// Toast de alerta clínica crítica (riesgo suicida en una evaluación, o una
// atención de crisis de línea24x7 que no atendiste vos) — dura 15s a
// propósito, mucho más que un toast normal, así que necesita su propia X
// para cerrarlo antes si ya lo viste. Las demás llamadas a toast() del
// sistema (confirmaciones de guardar, errores de validación) se quedan con
// el estilo por defecto: su duración corta ya las hace descartables solas.
function toastAlertaCritica(mensaje: string) {
  toast.error(
    (t: Toast) => (
      <div className="flex items-start gap-2">
        <span className="flex-1">{mensaje}</span>
        <button
          type="button"
          onClick={() => toast.dismiss(t.id)}
          aria-label="Cerrar alerta"
          className="shrink-0 rounded p-0.5 text-current opacity-70 transition-opacity hover:opacity-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    ),
    { duration: 15000, position: 'top-right', icon: '⚠️' }
  );
}

// Restaura la sesión guardada de forma SÍNCRONA, en la inicialización del
// estado — no dentro de un useEffect. Si currentUser arrancara en null y se
// poblara recién en un efecto (como pasaba antes), el primer render del
// router (`if (!currentUser) return <Login/>`) siempre alcanza a pintar el
// Login antes de que el efecto corra, produciendo un parpadeo hacia Login en
// cada recarga de página aunque la sesión siga siendo válida.
function restoreUserFromStorage(): User | null {
  const token = localStorage.getItem('mind_token');
  const userStr = localStorage.getItem('mind_user');
  if (!token || !userStr) return null;
  try {
    const storedUser: User = JSON.parse(userStr);
    return { ...storedUser, role: resolveRole(storedUser.role) };
  } catch {
    localStorage.removeItem('mind_token');
    localStorage.removeItem('mind_user');
    return null;
  }
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(restoreUserFromStorage);
  // Pedidos de navegación del Navbar (logo → inicio, nombre/foto → Mi perfil).
  // Cada portal los atiende cambiando su propia pestaña; un contador basta para
  // que un clic repetido vuelva a disparar el cambio.
  const [navRequest, setNavRequest] = useState<{ target: 'home' | 'profile'; n: number }>({ target: 'home', n: 0 });
  const requestNav = (target: 'home' | 'profile') => setNavRequest((r) => ({ target, n: r.n + 1 }));

  // Workspace Context State — Hybrid Clinical + Research
  const [workspaceContext, setWorkspaceContext] = useState<WorkspaceContext>('clinical');

  // Programas de medición: acceso POR PERSONA (User.programsAccess, lo otorga un
  // CEO desde AdminCenter) sobre un socio con Tenant.allowMeasurementPrograms.
  //   NONE = solo clínico · BOTH = elige portal en el login · ONLY = solo programas.
  // El servidor es quien manda (403 si no corresponde); esto solo decide qué pintar.
  const programsAccess: 'NONE' | 'BOTH' | 'ONLY' =
    currentUser?.programsEnabled ? (currentUser.programsAccess ?? 'NONE') : 'NONE';
  const programsBlocked = currentUser?.programsAccess === 'ONLY' && !currentUser.programsEnabled;
  // 'clinical' por defecto — sin pantalla intermedia de "¿a qué portal quieres
  // entrar?". Quien tenga acceso a ambos cambia con el selector de la barra
  // superior (PortalSwitcher) en cualquier momento, no solo al iniciar sesión.
  const [portal, setPortal] = useState<'clinical' | 'programs'>(() => {
    try { const v = sessionStorage.getItem('mind_portal'); return v === 'programs' ? v : 'clinical'; } catch { return 'clinical'; }
  });

  const choosePortal = (p: 'clinical' | 'programs') => {
    setPortal(p);
    try { sessionStorage.setItem('mind_portal', p); } catch { /* sin almacenamiento */ }
  };

  // AI Assistant Drawer management
  const [isDrMindOpen, setIsDrMindOpen] = useState(false);
  const [drMindContextPatient, setDrMindContextPatient] = useState<Patient | null>(null);

  // ============================================================================
  // INTERCEPTOR GLOBAL 403 — Tenant suspendido
  //
  // apiClient.ts despacha CustomEvent('forbidden-access') cuando el backend
  // responde 403 Forbidden (p.ej. tenant suspendido por falta de pago).
  // Aquí lo capturamos, limpiamos la sesión y mostramos el banner amigable.
  // ============================================================================
  const [isSuspended, setIsSuspended] = useState(false);

  // ============================================================================
  // CASETA DE PEAJE — Primer ingreso con contraseña temporal
  //
  // Cuando un usuario es aprovisionado por un DIRECTIVO/CEO, recibe una
  // contraseña temporal (patrón Mind_<hex>#). Login.tsx detecta esto y
  // escribe la flag 'mind_must_change_pwd' = 'true' en localStorage.
  //
  // renderPortal() comprueba esta flag ANTES del switch de roles y renderiza
  // ForcePasswordChange en lugar del portal clínico hasta que el usuario
  // completa el flujo (nueva contraseña + Habeas Data).
  // ============================================================================
  const [mustChangePassword, setMustChangePassword] = useState(
    () => localStorage.getItem('mind_must_change_pwd') === 'true'
  );

  // ============================================================================
  // SESSION SYNC — Fuente única de verdad: Prisma (no el JWT)
  //
  // Se invoca tanto al montar la app (refresh de página) como justo después
  // de un login exitoso, para que el avatar y demás datos canónicos (role,
  // tenantId, specialty, level) lleguen sin necesidad de recargar la página.
  // ============================================================================
  const syncUserFromBackend = (token: string) => {
    const apiBase = getApiBase();
    fetch(`${apiBase}/auth/sync`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
      },
    })
      .then(async (res) => {
        if (!res.ok) {
          // Token expirado o inválido → forzar logout
          if (res.status === 401 || res.status === 403) {
            console.warn('[App][sync] Token inválido detectado → cerrando sesión.');
            handleLogout();
          } else {
            console.warn('[App][sync] /auth/sync respondió', res.status, '— usando datos locales.');
          }
          return;
        }

        const syncData = await res.json();
        console.log('[App][sync] ✅ Datos canónicos de Prisma recibidos:', syncData);

        // Actualizamos el estado global con role y tenantId canónicos de Prisma.
        // IMPORTANTE: ignoramos el rol que pudiera venir en el JWT local.
        setCurrentUser((prev) => {
          if (!prev) return prev;
          const updatedUser: User = {
            ...prev,
            role: resolveRole(syncData.role),     // Fuente de verdad: Prisma
            tenantId: syncData.tenantId ?? prev.tenantId, // Fuente de verdad: Prisma
            specialty: syncData.specialty ?? prev.specialty,
            level: syncData.level ?? prev.level,
            avatarUrl: syncData.avatarUrl ?? undefined,
            programsAccess: syncData.programsAccess ?? prev.programsAccess,
            programsEnabled: syncData.programsEnabled ?? prev.programsEnabled,
            isDemo: syncData.isDemo ?? false,
            demoExpiresAt: syncData.demoExpiresAt ?? null,
          };
          // Persistir el usuario actualizado en localStorage
          localStorage.setItem('mind_user', JSON.stringify(updatedUser));
          console.log('[App][sync] Estado global actualizado con datos de Prisma:', updatedUser.role, updatedUser.tenantId);
          return updatedUser;
        });
      })
      .catch((err) => {
        // No crítico — se usa el usuario local. El backend podría no estar disponible.
        console.warn('[App][sync] /auth/sync no disponible (red/backend). Usando datos locales.', err.message);
      });
  };

  // Al montar la app: el usuario ya quedó restaurado de forma síncrona (ver
  // restoreUserFromStorage arriba) — acá solo sincronizamos con Prisma para
  // obtener los datos canónicos reales (incluye avatarUrl).
  useEffect(() => {
    const token = localStorage.getItem('mind_token');
    if (token && currentUser) {
      syncUserFromBackend(token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoginSuccess = (rawUser: User) => {
    // Normalize the role to a canonical RBAC level before storing.
    // This bridges legacy JWT tokens ('psicologo', 'admin', 'director')
    // with the new 5-level system without requiring a forced re-login.
    const canonicalRole = resolveRole(rawUser.role);
    const user: User = { ...rawUser, role: canonicalRole };

    console.log('[App] ✅ handleLoginSuccess — rol raw:', rawUser.role, '→ canónico:', canonicalRole);
    setCurrentUser(user);

    // /auth/login no incluye avatarUrl (solo id/email/name/role/tenantId) — sincronizamos
    // de inmediato con Prisma para que la foto de perfil cargue sin necesidad de recargar.
    const token = localStorage.getItem('mind_token');
    if (token) {
      syncUserFromBackend(token);
    }
  };

  // Actualiza el usuario en memoria + localStorage tras una acción propia
  // (hoy: subir foto de perfil desde Mi perfil) sin necesidad de
  // esperar al próximo /auth/sync.
  const handleUserUpdated = (updatedUser: User) => {
    setCurrentUser(updatedUser);
    localStorage.setItem('mind_user', JSON.stringify(updatedUser));
  };

  const handleLogout = () => {
    console.log('[App] 🚪 Cerrando sesión — limpiando estado y localStorage.');
    localStorage.removeItem('mind_token');
    localStorage.removeItem('mind_user');
    localStorage.removeItem('mind_must_change_pwd');
    try {
      sessionStorage.removeItem('mind_portal');
      // Filtros de "Pacientes"/"Expedientes" (pestaña activa, búsqueda,
      // convenio, psicólogo, orden) — sessionStorage usa una clave fija, sin
      // distinguir usuario/rol, así que si no se limpia acá la próxima
      // cuenta que entre en esta misma pestaña del navegador (de OTRO rol,
      // ej. un CEO después de un especialista) hereda filtros que no le
      // corresponden — ej. "Mis Pacientes" en alguien que no es
      // ESPECIALISTA_B2B (reportado en producción).
      sessionStorage.removeItem('mind_pacientes_search_state');
      sessionStorage.removeItem('mind_clinical_records_search_state');
    } catch { /* sin almacenamiento */ }
    setPortal(null);
    // Catálogos de convenios/especialistas/especialidades en caché de módulo
    // — si no se limpian acá, la próxima cuenta que entre en esta misma
    // pestaña (de OTRO tenant) puede seguir viéndolos hasta por 5 minutos.
    invalidateCompaniesCache();
    invalidateSelectoresCache();
    invalidatePatientsListCache();
    invalidatePendingDocsCache();
    invalidateExpedientesCache();
    setCurrentUser(null);
    setIsDrMindOpen(false);
    setDrMindContextPatient(null);
    setIsSuspended(false);
    setMustChangePassword(false);
  };

  // ── Listener: forbidden-access (403) ──────────────────────────────────────
  useEffect(() => {
    const handleForbiddenAccess = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      console.warn('[App] 🔒 forbidden-access recibido — suspendiendo sesión.', detail);
      // Limpiar sesión pero mantener isSuspended=true para mostrar el banner
      localStorage.removeItem('mind_token');
      localStorage.removeItem('mind_user');
      try {
        sessionStorage.removeItem('mind_pacientes_search_state');
        sessionStorage.removeItem('mind_clinical_records_search_state');
      } catch { /* sin almacenamiento */ }
      invalidateCompaniesCache();
      invalidateSelectoresCache();
      invalidatePatientsListCache();
      invalidatePendingDocsCache();
      invalidateExpedientesCache();
      setCurrentUser(null);
      setIsDrMindOpen(false);
      setDrMindContextPatient(null);
      setIsSuspended(true);
    };

    window.addEventListener(FORBIDDEN_ACCESS_EVENT, handleForbiddenAccess);
    return () => window.removeEventListener(FORBIDDEN_ACCESS_EVENT, handleForbiddenAccess);
  }, []);

  // ── Polling de notificaciones de staff — 45s ────────────────────────────
  // Vive AQUÍ, en el nivel más alto del shell autenticado, a propósito: antes
  // vivía solo dentro de PsychologistPortal.tsx, así que cualquier rol que
  // usara AdminPortal (CEO, DIRECTIVO, OPERATIVO — que también puede enviar
  // el enlace de firma desde InitialAssessmentWizard) nunca se enteraba de
  // nada, aunque el backend creara la notificación correctamente. Puesto
  // aquí, cubre a todos los roles con un solo poller.
  //
  // staffNotifications se pasa a Navbar para la campana persistente. Antes
  // consumía /unread: en cuanto se marcaba como leída desaparecía para
  // siempre, sin historial. Ahora consume /recent (últimos 7 días, leídas y
  // no leídas) — las leídas quedan atenuadas en vez de desaparecer, y solo
  // se van cuando cumplen la semana o el usuario las borra a mano. El toast
  // sigue siendo inmediato para las nuevas; toastedIdsRef evita repetirlo en
  // cada poll, y se ignoran las que ya llegan marcadas leídas (historial).
  const [staffNotifications, setStaffNotifications] = useState<any[]>([]);
  const toastedIdsRef = useRef<Set<string>>(new Set());
  // El primer poll (al cargar la página) puede traer varias no leídas de
  // antes — no deben sonar todas de golpe como si acabaran de llegar.
  // Sonido solo a partir del segundo poll en adelante, cuando una
  // notificación realmente aparece nueva en la ventana de 45s.
  const firstNotifLoadRef = useRef(true);

  useEffect(() => {
    if (!currentUser) return;

    const checkStaffNotifications = async () => {
      try {
        const token = localStorage.getItem('mind_token');
        if (!token) return;

        const apiBase = getApiBase();
        const res = await fetch(`${apiBase}/api/notifications/recent`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const recent = await res.json();
        setStaffNotifications(recent);

        const isFirstLoad = firstNotifLoadRef.current;
        firstNotifLoadRef.current = false;

        recent.forEach((notif: any) => {
          if (notif.read || toastedIdsRef.current.has(notif.id)) return;
          toastedIdsRef.current.add(notif.id);
          if (!isFirstLoad) playNotificationChime();

          // El resto de tipos (nueva cita, consentimiento firmado, cita
          // cancelada por el paciente, evaluación asignada/completada) ya NO
          // aparece como toast flotante — solo dentro de la campana, para no
          // llenar la pantalla de popups por cada evento rutinario. La única
          // excepción es la alerta de riesgo crítico (ideación suicida): esa
          // sí debe interrumpir aunque la campana esté cerrada, porque es una
          // urgencia clínica, no un aviso administrativo.
          if (notif.type === 'NEW_APPOINTMENT') {
            window.dispatchEvent(new CustomEvent(NEW_APPOINTMENT_EVENT));
          }
          if (notif.type === 'ASSESSMENT_CRITICAL_ALERT') {
            toastAlertaCritica(notif.message);
          }
          // Igual criterio que la alerta de evaluación: tu paciente tuvo una
          // atención de crisis por línea24x7 con riesgo alto y no fuiste vos
          // quien lo atendió -- es una urgencia clínica que no debería
          // esperar a que abras la campana por otro motivo.
          if (notif.type === 'CRISIS_ENCOUNTER_CRITICAL' || notif.type === 'CRISIS_ENCOUNTER_FOLLOWUP') {
            toastAlertaCritica(notif.message);
          }
          // Señal de riesgo que detectó la app móvil del paciente (2026-12-03).
          // Nadie lo atendió todavía: es la que MÁS necesita interrumpir.
          if (notif.type === 'CRISIS_SIGNAL_APP') {
            toastAlertaCritica(notif.message);
          }
        });
      } catch {
        // Fallo silencioso — un poll perdido no debe interrumpir la sesión
      }
    };

    checkStaffNotifications();
    const intervalId = setInterval(checkStaffNotifications, 45000);
    return () => clearInterval(intervalId);
  }, [currentUser]);

  // Marca como leídas SOLO las notificaciones que la campana tiene a la
  // vista en ese momento — se llama al ABRIRLA (ver Navbar). Se actualizan
  // de una vez en el estado local (quedan atenuadas, no desaparecen) — a
  // diferencia de borrarlas, esto no genera la carrera de estado que ya
  // tuvimos antes (la lista se sigue viendo igual, solo cambia el estilo).
  const handleMarkNotificationsRead = async (ids: string[]) => {
    if (ids.length === 0) return;
    setStaffNotifications((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, read: true } : n)));
    try {
      const token = localStorage.getItem('mind_token');
      const apiBase = getApiBase();
      await fetch(`${apiBase}/api/notifications/mark-read`, {
        method: 'POST',
        body: JSON.stringify({ ids }),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
    } catch {
      // Si falla, el próximo poll las vuelve a traer como no leídas —
      // no hace falta revertir el estado local a mano.
    }
  };

  // Botón "×" por notificación en la campana — borrado puntual.
  const handleDeleteNotification = (id: string) => {
    setStaffNotifications((prev) => prev.filter((n) => n.id !== id));
    const token = localStorage.getItem('mind_token');
    const apiBase = getApiBase();
    fetch(`${apiBase}/api/notifications/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  // Botón "Eliminar todas" — vacía la campana completa, sin importar edad.
  const handleDeleteAllNotifications = () => {
    if (staffNotifications.length === 0) return;
    if (!window.confirm('¿Eliminar todas las notificaciones? Esta acción no se puede deshacer.')) return;
    setStaffNotifications([]);
    const token = localStorage.getItem('mind_token');
    const apiBase = getApiBase();
    fetch(`${apiBase}/api/notifications`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  const handleOpenDrMindWithPatient = (patient: Patient) => {
    setDrMindContextPatient(patient);
    setIsDrMindOpen(true);
  };

  // ============================================================================
  // RBAC ROUTER — 5 niveles canónicos (Grupo Mind)
  //
  //  CEO            → AdminPortal  — acceso total al holding, bypass de tenantId
  //  DIRECTIVO      → AdminPortal  — métricas y auditoría de dominio asignado
  //  ESPECIALISTA_B2B → PsychologistPortal — espacio clínico / investigación
  //  OPERATIVO      → AdminPortal  — agenda y datos demográficos (sin clínico)
  //  USUARIO_B2C    → Pantalla bloqueada — pacientes usan portal externo
  // ============================================================================
  const renderPortal = () => {
    // ── Banner: Tenant suspendido (403 Forbidden recibido del backend) ────────
    if (isSuspended) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[80vh] px-6 text-center">
          <div className="w-16 h-16 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center mb-6 shadow-sm">
            <AlertTriangle className="w-8 h-8 text-amber-500" />
          </div>
          <span className="bg-amber-100 text-amber-800 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border border-amber-300 mb-4">
            Acceso Restringido
          </span>
          <h2
            className="text-slate-900 font-bold text-xl mb-2"
            style={{ fontFamily: 'Georgia, serif' }}
          >
            Organización temporalmente suspendida
          </h2>
          <p className="text-slate-500 text-sm max-w-sm leading-relaxed mb-8">
            El acceso para su organización se encuentra temporalmente suspendido.
            Contacte a su administrador.
          </p>
          <button
            onClick={() => setIsSuspended(false)}
            className="px-5 py-2.5 bg-slate-950 text-white text-xs font-bold rounded-xl hover:bg-slate-800 transition-all cursor-pointer"
          >
            Volver al inicio de sesión
          </button>
        </div>
      );
    }

    if (!currentUser) {
      return (
        <Login
          onLoginSuccess={(user, isTempPassword, chosenPortal) => {
            handleLoginSuccess(user);
            if (chosenPortal) choosePortal(chosenPortal);
            if (isTempPassword) {
              localStorage.setItem('mind_must_change_pwd', 'true');
              setMustChangePassword(true);
            }
          }}
          onOpenDataPolicy={() => {
            const btn = document.getElementById('btn-footer-data-policy');
            if (btn) btn.click();
          }}
        />
      );
    }

    // ── Guardia: Primer ingreso — forzar cambio de contraseña ────────────────
    // Colocado DESPUÉS de verificar currentUser, ANTES del switch de roles.
    // Ningún rol puede saltarse este gate mientras la flag esté activa.
    if (mustChangePassword) {
      return (
        <ForcePasswordChange
          userEmail={currentUser.email ?? ''}
          userName={currentUser.name ?? ''}
          onCompleted={() => {
            console.log('[App] ✅ Primer ingreso completado — desbloqueando portal.');
            localStorage.removeItem('mind_must_change_pwd');
            setMustChangePassword(false);
          }}
          onLogout={handleLogout}
        />
      );
    }

    // ── Programas de medición ──────────────────────────────────────────────
    if (programsBlocked) {
      return (
        <div className="flex h-full items-center justify-center bg-toast-50 px-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <h2 className="text-lg font-semibold text-charcoal-900">Programas de medición no disponible</h2>
            <p className="mt-2 text-sm text-slate-500">Tu cuenta es solo de Programas de medición, pero tu organización no lo tiene habilitado. Contacta a MindPsic.</p>
            <button onClick={handleLogout} className="mt-5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium hover:bg-slate-50">Cerrar sesión</button>
          </div>
        </div>
      );
    }
    // El cambio de portal vive en el selector de la barra superior (PortalSwitcher);
    // cerrar sesión, en el ícono de salida de esa misma barra.
    const programsView = <ProgramsPortal />;
    if (programsAccess === 'ONLY') return programsView;
    if (programsAccess === 'BOTH') {
      // Normalmente el portal ya se eligió en el login; esto cubre una sesión
      // restaurada en otra pestaña (sessionStorage vacío) — arranca en
      // 'clinical' por defecto (ver useState de `portal` arriba).
      if (portal === 'programs') return programsView;
    }


    switch (currentUser.role) {

      // ── Nivel 1 ─────────────────────────────────────────────────────────────
      case 'CEO':
        return <AdminPortal navRequest={navRequest} onUserUpdated={handleUserUpdated} />;

      // ── Nivel 2 ─────────────────────────────────────────────────────────────
      case 'DIRECTIVO':
        return <AdminPortal navRequest={navRequest} onUserUpdated={handleUserUpdated} />;

      // ── Nivel 3 ─────────────────────────────────────────────────────────────
      case 'ESPECIALISTA_B2B':
        return (
          <PsychologistPortal
            onOpenDrMindWithPatient={handleOpenDrMindWithPatient}
            navRequest={navRequest}
            onUserUpdated={handleUserUpdated}
            workspaceContext={workspaceContext}
            onContextChange={setWorkspaceContext}
          />
        );

      // ── Nivel 4 ─────────────────────────────────────────────────────────────
      case 'OPERATIVO':
        return <AdminPortal navRequest={navRequest} onUserUpdated={handleUserUpdated} />;

      // ── Nivel 5: acceso DENEGADO al EHR interno ─────────────────────────────
      case 'USUARIO_B2C':
        return (
          <div className="flex flex-col items-center justify-center min-h-[80vh] px-6 text-center">
            <div className="w-16 h-16 rounded-2xl bg-stone-100 border border-stone-200 flex items-center justify-center mb-6">
              <ShieldAlert className="w-8 h-8 text-stone-400" />
            </div>
            <h2
              className="text-stone-900 font-bold text-xl mb-2"
              style={{ fontFamily: 'Georgia, serif' }}
            >
              Acceso no disponible en este portal
            </h2>
            <p className="text-stone-500 text-sm max-w-sm leading-relaxed mb-6">
              Este es el entorno clínico interno de MindPsic. Como paciente o
              cliente, tu espacio de acceso es el portal de{' '}
              <strong>MindHealth</strong> o <strong>MyBuy</strong>.
            </p>
            <button
              onClick={handleLogout}
              className="px-5 py-2.5 bg-stone-950 text-white text-xs font-bold rounded-xl hover:bg-stone-800 transition-all cursor-pointer"
            >
              Cerrar sesión
            </button>
          </div>
        );

      // ── Fallback defensivo (rol desconocido → mínimo privilegio) ────────────
      default:
        console.warn('[App] ⚠️ Rol no reconocido — cerrando sesión:', currentUser.role);
        handleLogout();
        return null;
    }
  };

  // ============================================================================
  // PANTALLA PÚBLICA DE FIRMA — /firmar/:token
  //
  // El paciente (o su representante legal) nunca ha tenido cuenta en esta
  // plataforma (ver "RBAC ROUTER" arriba: USUARIO_B2C usa "portal externo").
  // Se resuelve ANTES del shell autenticado (Navbar, RBAC router, Login) — no
  // es una ruta más del portal, es una superficie aparte que comparte dominio
  // y marca por conveniencia. El token de la URL es la única credencial.
  // ============================================================================
  if (window.location.pathname.startsWith('/firmar/')) {
    return <SignConsent />;
  }

  // ============================================================================
  // PANTALLA PÚBLICA DE CANCELACIÓN — /cancelar/:token
  //
  // Mismo modelo de confianza que /firmar/: enlace incluido en los correos de
  // cita (ver utils/messaging.service.js en Mind), token opaco de un solo uso
  // como única credencial, sin cuenta ni sesión del paciente.
  // ============================================================================
  if (window.location.pathname.startsWith('/cancelar/')) {
    return <CancelAppointment />;
  }

  // ============================================================================
  // PANTALLA PÚBLICA DE AUTOAPLICACIÓN — /evaluacion/:token
  //
  // Misma superficie y mismo modelo de confianza que /firmar/: el paciente no
  // tiene cuenta, y el token opaco del enlace es la credencial de entrada. La
  // diferencia es que aquí, además, se pide el número de documento antes de
  // mostrar el cuestionario (ver assessment-link.service.js).
  // ============================================================================
  if (window.location.pathname.startsWith('/evaluacion/')) {
    return <AnswerAssessment />;
  }

  // ============================================================================
  // PANTALLA PÚBLICA DE INVITACIÓN A LA APP — /invitacion/:code
  //
  // Mismo modelo que las dos anteriores: sin cuenta, el código opaco de la URL
  // es la credencial. La diferencia es que esta página no es el destino sino un
  // puente — el flujo termina dentro de la app móvil. Por eso intenta abrirla y
  // muestra el código como salida cuando el enlace profundo no funciona.
  // ============================================================================
  // PROGRAMAS DE MEDICIÓN — /programa/:token: un enlace general por corte, sin cuenta;
  // el participante se identifica con su cédula (ver pages/ProgramParticipant.tsx).
  if (window.location.pathname.startsWith('/programa/')) {
    return <ProgramParticipant />;
  }

  // ============================================================================
  // CAPACITACIONES — dos enlaces públicos, sin cuenta, que NO cruzan datos con
  // Programas de medición (ver pages/TrainingTaskParticipant.tsx y
  // TrainingFacilitatorChecklist.tsx).
  // ============================================================================
  if (window.location.pathname.startsWith('/capacitacion/tareas/')) {
    return <TrainingTaskParticipant />;
  }
  if (window.location.pathname.startsWith('/capacitacion/facilitadora/')) {
    return <TrainingFacilitatorChecklist />;
  }

  if (window.location.pathname.startsWith('/invitacion/')) {
    return <InvitationLanding />;
  }

  // ============================================================================
  // PANTALLA PÚBLICA DE ENCUESTA DE SATISFACCIÓN — /encuesta/:token
  //
  // Mismo modelo de confianza que /firmar/: sin cuenta del paciente, el token
  // opaco es la única credencial. A diferencia de las demás, el paciente
  // nunca escribe su nombre/documento (ver comentario en
  // AnswerSatisfactionSurvey.tsx) — el token ya lo identifica internamente.
  // ============================================================================
  if (window.location.pathname.startsWith('/encuesta/')) {
    return <AnswerSatisfactionSurvey />;
  }

  return (
    <div className="h-screen overflow-hidden bg-slate-50 flex flex-col text-slate-800 antialiased selection:bg-toast-200 selection:text-charcoal-900">
      <Toaster />

      {/* 1. SECURE NAVBAR HEADER */}
      <Navbar
        user={currentUser}
        onLogout={handleLogout}
        onOpenProfile={() => requestNav('profile')}
        onGoHome={() => requestNav('home')}
        currentContext={workspaceContext}
        onContextChange={setWorkspaceContext}
        notifications={staffNotifications}
        onMarkNotificationsRead={handleMarkNotificationsRead}
        onDeleteNotification={handleDeleteNotification}
        onDeleteAllNotifications={handleDeleteAllNotifications}
        showPortalSwitcher={programsAccess === 'BOTH'}
        portal={portal}
        onPortalChange={choosePortal}
      />

      {/* 2. RBAC ROLE GUARD ROUTER */}
      <div className="flex-1 min-h-0 relative">
        {renderPortal()}
      </div>

      {/* 3. DR.MIND BUBBLE — oculto para USUARIO_B2C. Círculo chico (no
          píldora con texto): así ocupa poco espacio fijo en la esquina y no
          tapa menús "⋮"/listas con scroll que terminan ahí (reportado
          2026-10-07) — el nombre queda como tooltip nativo (title). */}
      {currentUser && currentUser.role !== 'USUARIO_B2C' && !isDrMindOpen && (
        <button
          onClick={() => setIsDrMindOpen(true)}
          id="btn-floating-drmind-bubble"
          className="fixed bottom-5 right-5 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-r from-charcoal-900 to-charcoal-800 text-white shadow-xl hover:scale-105 active:scale-95 transition-all duration-200 cursor-pointer border border-toast-300 group"
          title="Abrir Asistente Dr.Mind AI"
        >
          <div className="relative">
            <Bot className="w-5 h-5 text-toast-200 group-hover:animate-bounce" />
            <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-toast-400 animate-ping" />
          </div>
        </button>
      )}

      {/* 4. DR.MIND CHAT DRAWER */}
      <DrMindChat
        isOpen={isDrMindOpen}
        onClose={() => setIsDrMindOpen(false)}
        selectedPatient={drMindContextPatient}
      />

    </div>
  );
}
