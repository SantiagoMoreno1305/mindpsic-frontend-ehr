/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * PsychologistPortal — Versión definitiva con pipeline RAG de documentos
 * Integra: flujo clínico completo + investigación farmacéutica + procesamiento de documentos con LLM
 *
 * Ruta protegida: requiere mind_token y mind_user en localStorage.
 */

import VideollamadaVercel from '../components/VideollamadaVercel';
import SesionFlotante from '../components/SesionFlotante';
import InviteToVideoSessionButton from '../components/InviteToVideoSessionButton';
import ClinicalPatientChart from '../components/EHR/ClinicalPatientChart';
import MiPerfilPage from '../components/MiPerfilPage';
import ClinicalRecordsPanel from '../components/EHR/ClinicalRecordsPanel';
import { useState, FormEvent, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppointments } from '../hooks/useAppointments';
import { useGlobalChat } from '../hooks/useGlobalChat';
import { toast } from 'react-hot-toast';
import { NEW_APPOINTMENT_EVENT, OPEN_APPOINTMENT_EVENT, APPOINTMENTS_CHANGED_EVENT, getApiBase } from '../lib/apiClient';
import PortalLoadingSkeleton, { type SkeletonView } from '../components/PortalLoadingSkeleton';
import {
  User,
  Patient,
  ProgressNote,
  ClinicalFile,
  PsychometricTest,
  PatientTestState,
  VideoSession,
  ResearchProject,
  ResearchSubject,
  ScreeningData,
  ResearchAppointment,
} from '../types';
import { WorkspaceContext } from '../components/ContextSwitcher';
import InternalChat from '../components/InternalChat';
import {
  initialPatients,
  initialProgressNotes,
  initialClinicalFiles,
  initialPatientTests,
  initialVideoSessions,
  researchProjects,
  researchSubjects,
  screeningDataCollection,
  researchAppointments,
} from '../data/mockData';
import {
  LayoutDashboard,
  Video,
  ClipboardList,
  FolderLock,
  PlusCircle,
  Search,
  FileText,
  Clock,
  User as UserIcon,
  BookOpen,
  Download,
  Share2,
  CheckCircle,
  AlertCircle,
  Folder,
  File,
  Sparkles,
  Key,
  Activity,
  MessageSquare,
  Beaker,
  TrendingUp,
  CalendarDays,
  CircleDot,
  CheckCircle2,
  XCircle,
  RotateCcw,
  X,
  Users,
  Stethoscope,
  BarChart3,
  LayoutGrid,
  UserRound,
  ShieldCheck,
  Server,
  Building2,
  Copy,
  Link2,
  Maximize2,
} from 'lucide-react';
import CalendarPanel, {
  normalizeStatus,
  type CalendarAppointment,
  type ApptStatusKey,
  StatusFilterPills,
  CalendarFilterGroup,
  CalendarFilterSelect,
} from '../components/EHR/CalendarPanel';
import DelegatedAppointmentModal, { prefetchSelectoresAgendamiento } from '../components/DelegatedAppointmentModal';
import PacientesPanel from '../components/EHR/PacientesPanel';
import AssessmentsPanel from '../components/EHR/AssessmentsPanel';
import ReportsPanel from '../components/EHR/ReportsPanel';

const CALENDAR_KPI_TONES: Record<string, string> = {
  charcoal: 'bg-charcoal-100 text-charcoal-900',
  toast: 'bg-toast-100 text-toast-500',
  emerald: 'bg-emerald-100 text-emerald-700',
  indigo: 'bg-indigo-100 text-indigo-700',
  rose: 'bg-rose-100 text-rose-700',
  slate: 'bg-slate-200 text-slate-700',
};

function CalendarKpiCard({
  icon: Icon,
  label,
  value,
  tone,
  onClick,
}: {
  icon: React.ElementType;
  label: string;
  value: number;
  tone: keyof typeof CALENDAR_KPI_TONES;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs ${
        onClick ? 'cursor-pointer transition-colors hover:border-toast-300 hover:bg-toast-50/40' : ''
      }`}
    >
      <div className={`flex h-10 w-10 items-center justify-center rounded-lg shrink-0 ${CALENDAR_KPI_TONES[tone]}`}>
        <Icon className="w-5 h-5" />
      </div>
      <div>
        <p className="text-2xl font-bold leading-none text-charcoal-900">{value}</p>
        <p className="mt-1 text-xs text-slate-500">{label}</p>
      </div>
    </div>
  );
}

interface PsychologistPortalProps {
  onOpenDrMindWithPatient: (patient: Patient) => void;
  workspaceContext: WorkspaceContext;
  onContextChange: (context: WorkspaceContext) => void;
  navRequest?: { target: 'home' | 'profile'; n: number };
  onUserUpdated?: (user: User) => void;
}

type ActiveTab = 'dashboard' | 'video' | 'evaluations' | 'patients' | 'clinical_history' | 'chat' | 'reports' | 'research' | 'screening' | 'drive' | 'mi_perfil';

// Esqueleto de carga (recarga completa, F5/Ctrl+R) por pestaña — mismo
// criterio que ADMIN_TAB_SKELETON_VIEW en AdminPortal.tsx: agrupado por
// FORMA de layout, no una variante por pestaña (ver PortalLoadingSkeleton.tsx).
const PSYCH_TAB_SKELETON_VIEW: Record<ActiveTab, SkeletonView> = {
  dashboard: 'calendar-dashboard',
  video: 'table',
  evaluations: 'table',
  patients: 'table',
  // No es un layout split — ver comentario en ADMIN_TAB_SKELETON_VIEW
  // (AdminPortal.tsx): al recargar siempre arranca sin paciente seleccionado.
  clinical_history: 'table',
  chat: 'chat',
  reports: 'table',
  research: 'table',
  screening: 'table',
  drive: 'documents',
  mi_perfil: 'profile',
};

export default function PsychologistPortal({
  onOpenDrMindWithPatient,
  workspaceContext,
  onContextChange,
  navRequest,
  onUserUpdated,
}: PsychologistPortalProps) {
  const navigate = useNavigate();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const wsRef = useRef<WebSocket | null>(null);

  const token = localStorage.getItem('mind_token');
  const { appointments: realAppointments, loading: apptsLoading, refreshing: apptsRefreshing, refetch: refetchAppointments } = useAppointments(token);
  const { unreadCount } = useGlobalChat();

  // ---------------------------------------------------------------
  // RENDIMIENTO: precarga de los catálogos del agendamiento
  // El agendamiento es el flujo central y se usa a diario. Adelantar la carga
  // al montaje evita que el usuario pague el arranque en frío de Lambda justo
  // cuando pulsa "Agendar cita".
  // ---------------------------------------------------------------
  useEffect(() => {
    prefetchSelectoresAgendamiento();
  }, []);

  // ---------------------------------------------------------------
  // Notificaciones de Citas Delegadas
  //
  // El polling en sí (GET /api/notifications/unread cada 45s) se movió a
  // App.tsx — vivía solo aquí y por eso ningún rol de AdminPortal se
  // enteraba de nada (ver historial). Este componente solo escucha el
  // evento que App.tsx dispara cuando ve una NEW_APPOINTMENT, para refrescar
  // su propia lista de citas.
  // ---------------------------------------------------------------
  useEffect(() => {
    const handleNewAppointment = () => refetchAppointments();
    window.addEventListener(NEW_APPOINTMENT_EVENT, handleNewAppointment);
    return () => window.removeEventListener(NEW_APPOINTMENT_EVENT, handleNewAppointment);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mismo refresco, pero para una cita creada/editada EN ESTA MISMA SESIÓN
  // desde otro panel montado en este portal (ReportsPanel/PacientesPanel
  // tienen su propio DelegatedAppointmentModal, con su propio onSuccess que
  // no conoce el calendario de este componente) — ver APPOINTMENTS_CHANGED_EVENT.
  useEffect(() => {
    const handleAppointmentsChanged = () => refetchAppointments();
    window.addEventListener(APPOINTMENTS_CHANGED_EVENT, handleAppointmentsChanged);
    return () => window.removeEventListener(APPOINTMENTS_CHANGED_EVENT, handleAppointmentsChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clic en una notificación de cita (campana, Navbar.tsx) — arma el objeto
  // directo desde el `data` que ya trae la notificación (ver
  // buildAppointmentNotifyData en appointment.controller.js) en vez de
  // depender de que `realAppointments` ya haya cargado esa fecha (que puede
  // estar fuera del rango de la semana/mes actualmente visible). El modal
  // ya se auto-completa con el detalle real (sessionDetailInfo) al abrirse.
  useEffect(() => {
    const handleOpenAppointment = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      if (!detail.appointmentId) return;
      const appDate = new Date(detail.date || Date.now());
      goToTab('dashboard');
      setCurrentView('dashboard');
      setSelectedSessionForModal({
        id: detail.appointmentId,
        patientName: detail.patientName || 'Paciente',
        patientId: detail.patientId || 'unknown',
        documentId: '',
        documentType: '',
        phone: '',
        corporateClient: '',
        notes: '',
        appDate,
        dayIndex: appDate.getDay(),
        timeSlot: detail.timeSlot || `${appDate.getHours().toString().padStart(2, '0')}:${appDate.getMinutes().toString().padStart(2, '0')}`,
        atencionType: '',
        estatus: 'Pendiente',
        modalidad: detail.modality === 'PRESENCIAL' ? 'Presencial' : 'Virtual',
        roomUrl: detail.roomUrl || 'https://meet.jit.si/mind_psic_default',
        startHour: appDate.getHours(),
        startMinute: appDate.getMinutes(),
      });
    };
    window.addEventListener(OPEN_APPOINTMENT_EVENT, handleOpenAppointment);
    return () => window.removeEventListener(OPEN_APPOINTMENT_EVENT, handleOpenAppointment);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------
  // 1. Verificación de sesión al montar el componente
  // ---------------------------------------------------------------
  useEffect(() => {
    const token = localStorage.getItem('mind_token');
    const userStr = localStorage.getItem('mind_user');

    if (!token || !userStr) {
      navigate('/login');
      return;
    }

    try {
      const userData: User = JSON.parse(userStr);
      setCurrentUser(userData);
    } catch (error) {
      // Datos corruptos: limpiamos y redirigimos
      localStorage.removeItem('mind_token');
      localStorage.removeItem('mind_user');
      navigate('/login');
    } finally {
      setAuthLoading(false);
    }
  }, [navigate]);

  // ---------------------------------------------------------------
  // 2. Conexión WebSocket dinámica para chat/IA (corregida)
  // ---------------------------------------------------------------
  useEffect(() => {
    // Esperamos a que la autenticación esté completa y tengamos el token
    if (authLoading || !currentUser) return;

    const token = localStorage.getItem('mind_token');
    if (!token) return;

    // Determinar URL del WebSocket según el entorno
    const hostname = window.location.hostname;
    let wsUrl: string;

    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      // Desarrollo local
      wsUrl = `ws://localhost:9000/ws?token=${token}`;
    } else {
      // Producción en la nube (reemplazar con la URL real de API Gateway)
      // TODO: Cambiar por la URL definitiva de WebSocket en AWS
      wsUrl = `wss://TU_ID_DE_API_GATEWAY.execute-api.us-east-1.amazonaws.com/prod?token=${token}`;
    }

    // Establecer conexión WebSocket
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      console.log('[WebSocket] Conectado al servidor de mensajería clínica');
    };

    ws.onerror = (error) => {
      console.error('[WebSocket] Error de conexión:', error);
    };

    ws.onclose = (event) => {
      console.log('[WebSocket] Conexión cerrada:', event.code, event.reason);
    };

    // Limpieza al desmontar el componente
    return () => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close();
      }
    };
  }, [authLoading, currentUser]);



  // ---------------------------------------------------------------
  // Estados clínicos y de investigación
  // ---------------------------------------------------------------
  // Igual que activeTab: sin persistir currentView/selectedPatientId, un
  // refresh estando dentro de la ficha de un paciente (p. ej. en Evoluciones)
  // perdía ambos y volvía al dashboard en vez de quedarse donde estaba.
  const [currentView, setCurrentView] = useState<'dashboard' | 'history'>(() => {
    const saved = localStorage.getItem('mind_psych_current_view');
    return saved === 'history' ? 'history' : 'dashboard';
  });
  useEffect(() => {
    localStorage.setItem('mind_psych_current_view', currentView);
  }, [currentView]);
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(() => {
    return localStorage.getItem('mind_psych_selected_patient_id') || null;
  });
  useEffect(() => {
    if (selectedPatientId) {
      localStorage.setItem('mind_psych_selected_patient_id', selectedPatientId);
    } else {
      localStorage.removeItem('mind_psych_selected_patient_id');
    }
  }, [selectedPatientId]);
  // Recuerda desde qué tab se entró a la ficha de un paciente (p. ej. desde
  // "Pacientes") para que "Volver" regrese ahí — antes siempre volvía al
  // listado de "Historias Clínicas", sin importar de dónde venías.
  const [clinicalHistoryReturnTab, setClinicalHistoryReturnTab] = useState<ActiveTab | null>(null);

  // Soporte real para el botón "atrás" del navegador al entrar a la ficha de
  // un paciente: como esta SPA no usa una URL distinta por paciente, el back
  // nativo no tenía nada que deshacer. Al abrir la ficha empujamos una entrada
  // de historial (misma URL, solo como "punto de retorno"); si el usuario usa
  // el back del navegador, el evento popstate dispara la misma transición que
  // ya hace el botón "Volver a la bandeja de pacientes".
  const handleBackFromPatientChart = () => {
    if (clinicalHistoryReturnTab) {
      window.history.back();
    } else {
      setSelectedPatientId(null);
    }
  };
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      // Caso ficha de paciente — ya establecido, se mantiene igual.
      if (selectedPatientId && clinicalHistoryReturnTab) {
        setSelectedPatientId(null);
        setActiveTab(clinicalHistoryReturnTab);
        setClinicalHistoryReturnTab(null);
        return;
      }
      // Caso general (ver goToTab): la entrada a la que se aterriza ya trae
      // en su `state` qué pestaña estaba activa ahí.
      const tab = (event.state as { mindpsicTab?: string } | null)?.mindpsicTab;
      setActiveTab(tab && (PSYCHOLOGIST_TABS as string[]).includes(tab) ? (tab as ActiveTab) : 'dashboard');
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [selectedPatientId, clinicalHistoryReturnTab]);

  const [selectedSessionForModal, setSelectedSessionForModal] = useState<any>(null);
  // Cupo/sesión real del lote activo del paciente — no viene en el objeto
  // liviano del calendario, se trae vía la misma ficha del paciente que ya
  // usa el modal de agendamiento (GET .../schedule-summary).
  const [sessionDetailInfo, setSessionDetailInfo] = useState<{
    sessionNumber: number | null;
    statusLabel: string;
    sessionsTaken: number;
    sessionsAuthorized: number | null;
    companyName: string | null;
    cancelledAt: string | null;
    cancelledByName: string | null;
    documentId: string | null;
    documentType: string | null;
    phone: string | null;
  } | null>(null);
  const [loadingSessionDetail, setLoadingSessionDetail] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<any>(null);

  useEffect(() => {
    if (!selectedSessionForModal?.patientId) { setSessionDetailInfo(null); return; }
    let cancelled = false;
    setLoadingSessionDetail(true);
    const token = localStorage.getItem('mind_token');
    const apiUrl = getApiBase();
    fetch(`${apiUrl}/api/patients/${selectedSessionForModal.patientId}/schedule-summary`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const match = data.appointments?.find((a: any) => a.id === selectedSessionForModal.id);
        setSessionDetailInfo({
          sessionNumber: match?.sessionNumber ?? null,
          statusLabel: match?.statusLabel || selectedSessionForModal.estatus || 'Programada',
          sessionsTaken: data.sessionsTaken ?? 0,
          sessionsAuthorized: data.activeAuthorization?.sessionsAuthorized ?? null,
          companyName: data.activeAuthorization?.companyName || data.patient?.companyName || null,
          cancelledAt: match?.cancelledAt ?? null,
          cancelledByName: match?.cancelledByName ?? null,
          // Respaldo para cuando el modal se abrió desde una notificación (ver
          // el handler de NEW_APPOINTMENT/campana más arriba) — ese flujo arma
          // selectedSessionForModal con documentId/phone en blanco porque el
          // payload de la notificación no los trae; este fetch sí los tiene.
          documentId: data.patient?.documentId ?? null,
          documentType: data.patient?.documentType ?? null,
          phone: data.patient?.phone ?? null,
        });
      })
      .catch(() => { if (!cancelled) setSessionDetailInfo(null); })
      .finally(() => { if (!cancelled) setLoadingSessionDetail(false); });
    return () => { cancelled = true; };
  }, [selectedSessionForModal?.id, selectedSessionForModal?.patientId]);

  const handleMarkAttendance = async (status: string) => {
    if (!selectedSessionForModal) return;
    try {
      const token = localStorage.getItem('mind_token');
      const apiUrl = getApiBase();
      const res = await fetch(`${apiUrl}/api/appointments/${selectedSessionForModal.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ status })
      });
      if (res.ok) {
        toast.success(`Cita marcada como ${status}`);
        refetchAppointments();
        setSelectedSessionForModal(null);
      } else {
        toast.error('Error al actualizar la cita');
      }
    } catch (e) {
      toast.error('Error al actualizar la cita');
    }
  };

  const handleCancelAppointment = async () => {
    if (!selectedSessionForModal) return;
    if (!window.confirm('¿Cancelar esta cita? Esta acción no se puede deshacer.')) return;
    try {
      const token = localStorage.getItem('mind_token');
      const apiUrl = getApiBase();
      // No existe DELETE /api/appointments/:id — cancelar es un cambio de
      // estado (igual que "No asistió"), no un borrado físico del registro.
      const res = await fetch(`${apiUrl}/api/appointments/${selectedSessionForModal.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: 'Cancelada' }),
      });
      if (res.ok) {
        toast.success('Cita cancelada.');
        refetchAppointments();
        setSelectedSessionForModal(null);
      } else {
        toast.error('Error al cancelar la cita');
      }
    } catch {
      toast.error('Error al cancelar la cita');
    }
  };

  // Recuerda la última tab visitada entre recargas — mismo fix aplicado en
  // AdminPortal: sin esto, un refresh de página remonta el componente y
  // activeTab vuelve a 'dashboard' sin importar dónde estaba el usuario.
  const PSYCHOLOGIST_TABS: ActiveTab[] = ['dashboard', 'video', 'evaluations', 'patients', 'clinical_history', 'chat', 'reports', 'research', 'screening', 'drive', 'mi_perfil'];
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    const saved = localStorage.getItem('mind_psych_active_tab');
    return (saved && (PSYCHOLOGIST_TABS as string[]).includes(saved)) ? (saved as ActiveTab) : 'dashboard';
  });
  useEffect(() => {
    localStorage.setItem('mind_psych_active_tab', activeTab);
  }, [activeTab]);

  // Mismo fix que AdminPortal (reportado 2026-10-13): sin empujar una
  // entrada de historial por cada clic de navegación, el "atrás" del
  // navegador no tenía nada que deshacer y sacaba de la app entera. `goToTab`
  // reemplaza `setActiveTab` en cualquier clic de navegación real — los
  // `setActiveTab` sueltos que quedan son restauraciones programáticas (el
  // propio handler de popstate, el drill-down de ficha de paciente).
  const goToTab = (tab: ActiveTab) => {
    if (tab === activeTab) return;
    window.history.pushState({ mindpsicTab: tab }, '', window.location.href);
    setActiveTab(tab);
  };

  // Logo → inicio; nombre/foto del Navbar → Mi perfil (ver navRequest en App.tsx).
  useEffect(() => {
    if (!navRequest || navRequest.n === 0) return;
    goToTab(navRequest.target === 'profile' ? 'mi_perfil' : 'dashboard');
  }, [navRequest?.n]);

  const [patients, setPatients] = useState<Patient[]>(initialPatients);
  const [progressNotes, setProgressNotes] = useState<ProgressNote[]>(initialProgressNotes);
  const [clinicalFiles, setClinicalFiles] = useState<ClinicalFile[]>(initialClinicalFiles);
  const [patientTests, setPatientTests] = useState<PatientTestState[]>(initialPatientTests);
  const [videoSessions, setVideoSessions] = useState<VideoSession[]>(initialVideoSessions);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(patients[0]);
  const [fileSearchQuery, setFileSearchQuery] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(patients[0].id);
  const [activeVideoCall, setActiveVideoCall] = useState<VideoSession | null>(null);
  // Hueco de la pestaña de video donde se acopla la ventana de la sesión (ver SesionFlotante).
  const anclaVideoRef = useRef<HTMLDivElement>(null);
  const [sesionCompleta, setSesionCompleta] = useState(false);
  // "Salir de la sesión" ocurre dentro del iframe de MindHealth: avisa con postMessage y aquí se
  // cierra la ventana (ya no hay botón "Cerrar sala" aparte). Solo se acepta el origen de MindHealth.
  useEffect(() => {
    const origen = new URL((import.meta.env.VITE_TELEMEDICINE_URL || 'https://mindhealthips.com/'), window.location.href).origin;
    const alMensaje = (e: MessageEvent) => {
      if (e.origin !== origen || e.data?.type !== 'mindhealth-session-left') return;
      setActiveVideoCall(null);
      setSesionCompleta(false);
    };
    window.addEventListener('message', alMensaje);
    return () => window.removeEventListener('message', alMensaje);
  }, []);

  // ── "Conectar con MindHealth" se divide en dos sub-pestañas: la
  // videollamada (ya existía) y los códigos de registro a línea24/7 por
  // convenio (decisión 2026-12-09, pedido de Oscar) — así quien entra a
  // esta pantalla, sin importar su rol, sabe dónde encontrar el código para
  // mandárselo a un paciente, sin necesitar el permiso de CEO/DIRECTIVO que
  // sí hace falta para CREAR códigos nuevos (ver AccessCodesPanel).
  const [videoSubTab, setVideoSubTab] = useState<'llamada' | 'codigos'>('llamada');
  const [l247Loading, setL247Loading] = useState(false);
  const [l247Companies, setL247Companies] = useState<{ id: string; name: string; isDefault: boolean; incluye24x7: boolean }[]>([]);
  const [l247Codes, setL247Codes] = useState<{ id: string; companyId: string; code: string; status: string }[]>([]);
  const [copiedL247, setCopiedL247] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab !== 'video' || videoSubTab !== 'codigos') return;
    let cancelled = false;
    (async () => {
      setL247Loading(true);
      try {
        const token = localStorage.getItem('mind_token');
        const headers = { Authorization: `Bearer ${token}` };
        const [companiesRes, codesRes] = await Promise.all([
          fetch(`${getApiBase()}/api/companies`, { headers }),
          fetch(`${getApiBase()}/api/access-codes?purpose=LINEA247`, { headers }),
        ]);
        const companies = companiesRes.ok ? await companiesRes.json() : [];
        const codes = codesRes.ok ? await codesRes.json() : [];
        if (cancelled) return;
        setL247Companies(Array.isArray(companies) ? companies.filter((c: { incluye24x7?: boolean }) => c.incluye24x7) : []);
        setL247Codes(Array.isArray(codes) ? codes : []);
      } catch {
        if (!cancelled) { setL247Companies([]); setL247Codes([]); }
      } finally {
        if (!cancelled) setL247Loading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeTab, videoSubTab]);

  // Misma base pública que ya usan VideollamadaVercel/InviteToVideoSessionButton
  // en este mismo portal — para armar el enlace con el código precargado
  // (?code=XXXX).
  const linea24x7Url = (import.meta.env.VITE_TELEMEDICINE_URL as string | undefined || 'https://mindhealthips.com/').replace(/\/$/, '');

  function copyL247(id: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedL247(id);
      setTimeout(() => setCopiedL247((current) => (current === id ? null : current)), 1500);
    });
  }
  const [noteForm, setNoteForm] = useState({
    reason: '',
    mentalStatus: '',
    intervention: '',
    evolution: '',
    diagnosis: 'F41.1 Trastorno de Ansiedad Generalizada',
    recommendations: '',
  });
  const [isSigningNote, setIsSigningNote] = useState(false);
  const [noteAlert, setNoteAlert] = useState<string | null>(null);
  const [view, setView] = useState<'month' | 'week' | 'day'>('month');
  const [currentDate, setCurrentDate] = useState(new Date());
  const [calendarPatientFilter, setCalendarPatientFilter] = useState('todos');
  const [calendarStatusFilter, setCalendarStatusFilter] = useState<ApptStatusKey | 'todos'>('todos');

  useEffect(() => {
    refetchAppointments();
  }, [currentDate, view]);

  const weeklyAppointments = (realAppointments || []).map((appt) => {
    const appDate = new Date(appt?.date || appt?.dateTime || Date.now());
    return {
      id: appt?.id || 'unknown',
      patientName: `${appt?.patient?.firstName || ''} ${appt?.patient?.lastName || ''}`.trim() || 'Paciente Desconocido',
      patientId: appt?.patient?.id || 'unknown',
      documentId: appt?.patient?.documentId || '',
      documentType: appt?.patient?.documentType || '',
      phone: appt?.patient?.phone || '',
      corporateClient: appt?.patient?.corporateClient || '',
      notes: appt?.notes || '',
      appDate,
      dayIndex: appDate.getDay(),
      timeSlot: appt.timeSlot || `${appDate.getHours().toString().padStart(2, '0')}:${appDate.getMinutes().toString().padStart(2, '0')} - ${(appDate.getHours() + 1).toString().padStart(2, '0')}:${appDate.getMinutes().toString().padStart(2, '0')}`,
      atencionType: appt.specialty?.name || appt.type || 'psicología clínica',
      estatus: appt.status || 'Confirmada',
      modalidad: appt.type === 'Virtual' || appt.type === 'Presencial' ? appt.type : 'Virtual',
      roomUrl: appt.roomUrl || 'https://meet.jit.si/mind_psic_default',
      startHour: parseInt(appt.timeSlot ? appt.timeSlot.split(':')[0] : appDate.getHours().toString()),
      startMinute: parseInt(appt.timeSlot ? appt.timeSlot.split(':')[1] : appDate.getMinutes().toString())
    };
  });

  // Filtro por paciente en el calendario — mismo patrón que el filtro por
  // psicólogo del calendario general de AdminPortal.
  const calendarPatientOptions = Array.from(
    new Set(weeklyAppointments.map((a) => a.patientName))
  ).sort((a, b) => a.localeCompare(b));

  const filteredWeeklyAppointments = weeklyAppointments
    .filter((a) => calendarPatientFilter === 'todos' || a.patientName === calendarPatientFilter)
    .filter((a) => calendarStatusFilter === 'todos' || normalizeStatus(a.estatus) === calendarStatusFilter);

  const calendarKpis = (() => {
    const todayStr = new Date().toDateString();
    const counts = { pendiente: 0, atendida: 0, reprogramada: 0 };
    let hoy = 0;
    weeklyAppointments.forEach(app => {
      counts[normalizeStatus(app.estatus)]++;
      if (app.appDate.toDateString() === todayStr) hoy++;
    });
    return { hoy, total: weeklyAppointments.length, ...counts };
  })();

  const [showNewAppointmentModal, setShowNewAppointmentModal] = useState(false);

  const [reprogramaciones, setReprogramaciones] = useState([
    { id: 'rep_1', patientName: 'Valeria Sotomayor', originalTime: 'Mar 15:00', requestedTime: 'Mar 17:30', reason: 'Cruce imprevisto con horario laboral unificado' },
    { id: 'rep_2', patientName: 'Mauricio Gómez Ruiz', originalTime: 'Jue 09:00', requestedTime: 'Vier 11:30', reason: 'Incapacidad médica certificada por migraña' },
    { id: 'rep_3', patientName: 'Daniela Castro Pérez', originalTime: 'Sáb 08:30', requestedTime: 'Sáb 14:00', reason: 'Falla técnica de traslado / calamidad vial' },
  ]);
  const [showExportReportModal, setShowExportReportModal] = useState(false);
  const [selectedPdfPatient, setSelectedPdfPatient] = useState<Patient | null>(null);
  const [calendarSearchQuery, setCalendarSearchQuery] = useState('');
  const [calendarTypeFilter, setCalendarTypeFilter] = useState('todos');

  // Research state
  const [researchData] = useState<ResearchProject[]>(researchProjects);
  const [subjects, setSubjects] = useState<ResearchSubject[]>(researchSubjects);
  const [screeningData] = useState<ScreeningData[]>(screeningDataCollection);
  const [appointments] = useState<ResearchAppointment[]>(researchAppointments);
  const [selectedProject, setSelectedProject] = useState<ResearchProject | null>(researchProjects[0]);
  const [selectedSubject, setSelectedSubject] = useState<ResearchSubject | null>(researchSubjects[0]);

  // Document pipeline state
  const [myDocuments, setMyDocuments] = useState<any[]>([]);

  const fetchDocuments = async (type: 'clinico' | 'investigacion' = 'clinico') => {
    try {
      const token = localStorage.getItem('mind_token');
      const res = await fetch(`${getApiBase()}/api/documents/list?type=${type}`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setMyDocuments(data.documents || []);
      }
    } catch (error) {
      console.error('Error fetching documents:', error);
    }
  };

  const uploadDocument = async (file: File, type: 'clinico' | 'investigacion') => {
    const token = localStorage.getItem('mind_token');
    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    try {
      await fetch(`${getApiBase()}/api/documents/upload`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData,
      });
      await fetchDocuments(type);
      toast.success(`Documento "${file.name}" subido correctamente`);
    } catch (error) {
      console.error('Upload error:', error);
      toast.error('Error al subir el documento');
    }
  };

  const processDocument = async (documentId: string) => {
    const token = localStorage.getItem('mind_token');
    try {
      await fetch(`${getApiBase()}/api/documents/process`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ documentId }),
      });
      toast.success('Procesamiento iniciado en segundo plano');
      setTimeout(() => fetchDocuments(), 2000);
    } catch (error) {
      console.error('Process error:', error);
      toast.error('Error al procesar el documento');
    }
  };

  useEffect(() => {
    if (activeTab === 'drive') {
      fetchDocuments('clinico');
    }
  }, [activeTab]);

  // Mientras se verifica la sesión o currentUser es null, mostramos carga
  if (authLoading || !currentUser || apptsLoading) {
    return (
      <PortalLoadingSkeleton
        sidebarTone="charcoal"
        view={PSYCH_TAB_SKELETON_VIEW[activeTab] || 'generic'}
      />
    );
  }

  // ---------------------------------------------------------------
  // Funciones clínicas (actualizadas con currentUser)
  // ---------------------------------------------------------------
  const handleSignNote = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedPatient) return;

    if (!noteForm.reason || !noteForm.mentalStatus || !noteForm.intervention || !noteForm.evolution) {
      setNoteAlert('⚠️ Completa los campos core obligatorios para poder estampar la firma de auditoría.');
      return;
    }

    setIsSigningNote(true);

    setTimeout(() => {
      const newNoteId = 'note_' + Date.now();
      const nextSessionNumber = (progressNotes.filter(n => n.patientId === selectedPatient.id).length || 0) + 1;

      const signedNote: ProgressNote = {
        id: newNoteId,
        patientId: selectedPatient.id,
        date: new Date().toISOString().split('T')[0],
        psychologistId: currentUser.id,
        psychologistName: currentUser.name,
        sessionNumber: nextSessionNumber,
        reason: noteForm.reason,
        mentalStatus: noteForm.mentalStatus,
        intervention: noteForm.intervention,
        evolution: noteForm.evolution,
        diagnosis: noteForm.diagnosis,
        recommendations: noteForm.recommendations,
      };

      setProgressNotes(prev => [signedNote, ...prev]);

      setPatients(prev => prev.map(p => {
        if (p.id === selectedPatient.id) {
          return {
            ...p,
            progressNotesCount: p.progressNotesCount + 1,
            lastSessionDate: signedNote.date,
          };
        }
        return p;
      }));

      const newFileDoc: ClinicalFile = {
        id: 'file_' + Date.now(),
        name: `Evolucion_Sesion_${nextSessionNumber}_${selectedPatient.name.replace(/\s+/g, '_')}_Firmado.pdf`,
        type: 'pdf',
        size: '1.2 MB',
        uploadedAt: signedNote.date,
        uploadedBy: currentUser.name,
        patientId: selectedPatient.id,
        category: 'Historia Clínica',
      };
      setClinicalFiles(prev => [newFileDoc, ...prev]);

      setNoteForm({
        reason: '',
        mentalStatus: '',
        intervention: '',
        evolution: '',
        diagnosis: 'F41.1 Trastorno de Ansiedad Generalizada',
        recommendations: '',
      });
      setIsSigningNote(false);
      setNoteAlert('✅ ¡Nota clínica firmada y estampada digitalmente con éxito!');

      setSelectedPatient(prev => prev ? {
        ...prev,
        progressNotesCount: prev.progressNotesCount + 1,
        lastSessionDate: signedNote.date,
      } : null);

      setTimeout(() => setNoteAlert(null), 5000);
    }, 1500);
  };

  const startVideoSession = (session: VideoSession) => {
    console.log('[TELEHEALTH HOOK] Inicializando videoconsulta con:', session.patientName);
    setActiveVideoCall(session);
    goToTab('video');
  };

  const handleRequestAISuggestion = () => {
    if (!selectedPatient) return;
    onOpenDrMindWithPatient(selectedPatient);

    setNoteForm(prev => ({
      ...prev,
      reason: `Paciente de ${selectedPatient.age} años en convenio ${selectedPatient.agreement}. Presenta insomnio recurrente y miedos asociados al bajo rendimiento.`,
      mentalStatus: 'Lúcido, cooperador, discurre de forma ordenada y consciente de sus gatillos de ansiedad. Afecto ansioso moderado.',
      intervention: 'Enfoque reflexivo, ejercicios cognitivo-conductuales, técnicas de respiración.',
      evolution: 'Evolución moderadamente favorable, ha logrado reducir sus autojuicios severos.',
    }));
  };

  // ---------------------------------------------------------------
  // Render principal con información dinámica del usuario
  // ---------------------------------------------------------------
  return (
    <div className="flex h-full bg-slate-50 overflow-hidden font-sans">

      {/* SIDEBAR NAVIGATION */}
      <aside className="w-16 md:w-64 bg-charcoal-950 text-slate-300 flex flex-col justify-between shrink-0 border-r border-charcoal-800 overflow-y-auto">
        <div className="py-6 flex flex-col space-y-2">
          <button
            onClick={() => goToTab('dashboard')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'dashboard' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <LayoutDashboard className="w-5 h-5 shrink-0" />
            <span className="ml-3 text-xs hidden md:block">Tablero de Gestión (EHR)</span>
            {activeTab === 'dashboard' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => goToTab('video')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'video' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <div className="relative">
              <Video className="w-5 h-5 shrink-0" />
              {videoSessions.some(v => v.status === 'en_progreso') && (
                <span className="absolute -top-1.5 -right-1.5 w-2 h-2 rounded-full bg-toast-500 animate-ping" />
              )}
            </div>
            <span className="ml-3 text-xs hidden md:block flex-1 text-left">Conectar con MindHealth</span>
            {videoSessions.some(v => v.status === 'en_progreso') && (
              <span className="hidden md:inline bg-toast-500 text-[9px] text-white px-1.5 py-0.2 rounded-full font-bold animate-pulse">LIVE</span>
            )}
            {activeTab === 'video' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => goToTab('evaluations')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'evaluations' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <ClipboardList className="w-5 h-5 shrink-0" />
            <span className="ml-3 text-xs hidden md:block">Pruebas y Evaluaciones</span>
            {activeTab === 'evaluations' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => goToTab('patients')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'patients' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <Users className="w-5 h-5 shrink-0" />
            <span className="ml-3 text-xs hidden md:block">Pacientes</span>
            {activeTab === 'patients' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => {
              // Clic en el menú siempre debe llevar al LISTADO — antes, si ya
              // estabas dentro de la ficha de un paciente (activeTab ya era
              // 'clinical_history'), el clic no hacía nada porque el tab no
              // cambiaba, y selectedPatientId seguía apuntando a esa ficha.
              setSelectedPatientId(null);
              setClinicalHistoryReturnTab(null);
              goToTab('clinical_history');
            }}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'clinical_history' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <FileText className="w-5 h-5 shrink-0" />
            <span className="ml-3 text-xs hidden md:block">Historias Clínicas</span>
            {activeTab === 'clinical_history' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => goToTab('chat')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'chat' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <div className="relative">
              <MessageSquare className="w-5 h-5 shrink-0" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold h-4 w-4 flex items-center justify-center rounded-full animate-bounce">
                  {unreadCount}
                </span>
              )}
              {unreadCount === 0 && (
                <span className="absolute -top-1.5 -right-1.5 w-2 h-2 rounded-full bg-toast-500 animate-pulse" />
              )}
            </div>
            <span className="ml-3 text-xs hidden md:block">Mensajería Clínica</span>
            {activeTab === 'chat' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          <button
            onClick={() => goToTab('reports')}
            className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
              activeTab === 'reports' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
            }`}
          >
            <BarChart3 className="w-5 h-5 shrink-0" />
            <span className="ml-3 text-xs hidden md:block">Reportes</span>
            {activeTab === 'reports' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
          </button>

          {workspaceContext === 'research' && (
            <>
              <div className="my-2 mx-3 border-t border-charcoal-700" />
              <button
                onClick={() => goToTab('research')}
                className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
                  activeTab === 'research' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
                }`}
              >
                <Beaker className="w-5 h-5 shrink-0" />
                <span className="ml-3 text-xs hidden md:block">Proyectos de Investigación</span>
                {activeTab === 'research' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
              </button>
              <button
                onClick={() => goToTab('screening')}
                className={`w-full flex items-center p-3 px-4 transition-all duration-150 relative cursor-pointer ${
                  activeTab === 'screening' ? 'bg-charcoal-900 text-white font-semibold' : 'hover:bg-charcoal-900 hover:text-white'
                }`}
              >
                <TrendingUp className="w-5 h-5 shrink-0" />
                <span className="ml-3 text-xs hidden md:block">Tamizaje y Datos</span>
                {activeTab === 'screening' && <div className="absolute right-0 top-0 bottom-0 w-1 bg-toast-400" />}
              </button>
            </>
          )}

        </div>

        {/* Pie del menú — mismo diseño compacto que AdminPortal (decisión
            2026-10-27): consolida "Mi perfil" acá (ya no vive duplicado en
            la lista de arriba) y quita el panel "Infraestructura Segura"
            (Ley 1581/ISO 27001/HIPAA/Tratamiento de Datos), que AdminPortal
            tampoco tiene — paridad real, no solo visual. */}
        <div className="p-4 border-t border-charcoal-800 hidden md:block bg-charcoal-950/40 text-left">
          <div className="flex items-center space-x-1.5 text-toast-450 mb-2">
            <ShieldCheck className="w-3.5 h-3.5 text-toast-400" />
            <span className="text-[10px] font-bold uppercase tracking-wider text-toast-300">
              Sesión activa
            </span>
          </div>
          <button
            onClick={() => goToTab('mi_perfil')}
            id="tab-psych-mi-perfil"
            className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition-colors cursor-pointer ${
              activeTab === 'mi_perfil' ? 'bg-white/10 text-white font-semibold' : 'text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <UserRound className="w-4 h-4 shrink-0" />
            Mi perfil
          </button>
          {currentUser.licenseNumber && (
            <p className="text-[9px] text-slate-500 font-mono mt-1">
              Lic. {currentUser.licenseNumber}
            </p>
          )}
          <div className="flex items-center space-x-1.5 text-toast-450 mt-2 pt-1 border-t border-charcoal-800/50">
            <Server className="w-3 h-3 text-slate-500" />
            <span className="text-[9px] text-slate-500">Cloud Run Cluster</span>
          </div>
        </div>
      </aside>

      {/* MAIN CONTENT AREA */}
      <main className="flex-1 overflow-y-auto p-6 md:p-8">
        
        {/* VIEW: INTERNAL CHAT */}
        {activeTab === 'mi_perfil' && currentUser && (
          <MiPerfilPage
            user={currentUser}
            onUserUpdated={(u) => { setCurrentUser(u); onUserUpdated?.(u); }}
            onBack={() => window.history.back()}
          />
        )}

        {activeTab === 'chat' && (
          <div className="max-w-7xl mx-auto">
            <InternalChat currentUser={currentUser} />
          </div>
        )}

        {/* DASHBOARD HISTORY FALLBACK (Kept for backwards compatibility) */}
        {activeTab === 'dashboard' && currentView === 'history' && selectedPatientId && (
          <div className="max-w-7xl mx-auto">
            <ClinicalPatientChart
              patientId={selectedPatientId}
              onBack={() => setCurrentView('dashboard')}
            />
          </div>
        )}

        {activeTab === 'dashboard' && currentView === 'dashboard' && (
          <div className="max-w-7xl mx-auto space-y-6">
            {/* Aquí iría el resto del dashboard (calendario, pacientes recientes, notas clínicas, etc.)
                Por razones de espacio no se replica todo, pero la estructura es idéntica a la original,
                usando currentUser en lugar de valores estáticos. */}
            {/* KPIs DE AGENDAMIENTO */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <CalendarKpiCard
                icon={CalendarDays}
                label="Citas hoy"
                value={calendarKpis.hoy}
                tone="charcoal"
                onClick={() => {
                  setCurrentDate(new Date());
                  setView('day');
                }}
              />
              <CalendarKpiCard
                icon={LayoutGrid}
                label="Todas"
                value={calendarKpis.total}
                tone="slate"
                onClick={() => setView('month')}
              />
              <CalendarKpiCard icon={CircleDot} label="Pendientes" value={calendarKpis.pendiente} tone="toast" />
              <CalendarKpiCard icon={CheckCircle2} label="Atendidas" value={calendarKpis.atendida} tone="emerald" />
              <CalendarKpiCard icon={RotateCcw} label="Reprogramadas" value={calendarKpis.reprogramada} tone="indigo" />
            </div>

            {/* PANEL DE AGENDAMIENTO */}
            <CalendarPanel
              appointments={filteredWeeklyAppointments as CalendarAppointment[]}
              loading={apptsRefreshing}
              view={view}
              setView={setView}
              currentDate={currentDate}
              setCurrentDate={setCurrentDate}
              onSelectAppointment={(app) => setSelectedSessionForModal(app)}
              onNewAppointment={() => setShowNewAppointmentModal(true)}
              onViewPatientProfile={(app) => {
                window.history.pushState({ mindpsicPatientChart: true }, '', window.location.href);
                setSelectedPatientId(app.patientId);
                setClinicalHistoryReturnTab(activeTab);
                setActiveTab('clinical_history');
              }}
              filterSlot={
                <CalendarFilterGroup>
                  <CalendarFilterSelect
                    icon={UserIcon}
                    label="Paciente"
                    value={calendarPatientFilter}
                    onChange={setCalendarPatientFilter}
                    options={calendarPatientOptions}
                    allLabel="Todos los pacientes"
                  />
                  <div className="hidden h-6 w-px bg-slate-200 sm:block" />
                  <StatusFilterPills value={calendarStatusFilter} onChange={setCalendarStatusFilter} />
                </CalendarFilterGroup>
              }
            />

            <DelegatedAppointmentModal
              isOpen={showNewAppointmentModal || !!rescheduleTarget}
              initialData={rescheduleTarget}
              onClose={() => {
                setShowNewAppointmentModal(false);
                setRescheduleTarget(null);
              }}
              onSuccess={() => {
                setShowNewAppointmentModal(false);
                setRescheduleTarget(null);
                refetchAppointments();
              }}
              onViewPatientProfile={(patientId) => {
                setShowNewAppointmentModal(false);
                setRescheduleTarget(null);
                window.history.pushState({ mindpsicPatientChart: true }, '', window.location.href);
                setSelectedPatientId(patientId);
                setClinicalHistoryReturnTab(activeTab);
                setActiveTab('clinical_history');
              }}
            />
          </div>
        )}

        {/* VIEW: VIDEO-CALL (usa activeVideoCall) — se mantiene montado y solo se
            oculta con CSS al cambiar de pestaña, para no reiniciar la sesión de
            MindHealth dentro del iframe en cada cambio de tab */}
        <div className={activeTab === 'video' ? 'max-w-7xl mx-auto space-y-6 text-left' : 'hidden'}>
          <div className="flex gap-2 border-b border-slate-200">
            <button
              type="button"
              onClick={() => setVideoSubTab('llamada')}
              className={`px-3 pb-2 text-sm font-semibold ${videoSubTab === 'llamada' ? 'border-b-2 border-indigo-700 text-indigo-700' : 'text-slate-500'}`}
            >
              Videollamada
            </button>
            <button
              type="button"
              onClick={() => setVideoSubTab('codigos')}
              className={`px-3 pb-2 text-sm font-semibold ${videoSubTab === 'codigos' ? 'border-b-2 border-indigo-700 text-indigo-700' : 'text-slate-500'}`}
            >
              Códigos de registro
            </button>
          </div>

          {videoSubTab === 'llamada' ? (
            <div className="relative">
              {/* Fila propia encima de la videollamada: así los botones no tapan su contenido. */}
              {activeVideoCall && (
                <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
                  <InviteToVideoSessionButton appointmentId={activeVideoCall.id} />
                  <button
                    type="button"
                    onClick={() => setSesionCompleta(true)}
                    className="bg-stone-900 text-white text-xs px-3 py-1.5 rounded-lg hover:bg-stone-700 transition cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <Maximize2 className="h-3.5 w-3.5" /> Maximizar
                  </button>
                </div>
              )}
              {/* Solo reserva el espacio: la videollamada vive en SesionFlotante (portal) para no
                  recargarse nunca, y se acopla aquí cuando esta pestaña está a la vista. */}
              <div ref={anclaVideoRef} className="w-full h-[600px]" />
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="mb-1 text-sm font-bold text-slate-900">Códigos de registro a línea24/7</h3>
              <p className="mb-4 text-xs text-slate-500">
                Comparte este código (o el enlace) con el paciente para que se autorregistre sin tener que buscar su convenio en una lista — útil cuando hay más de un convenio con nombre parecido.
              </p>
              {l247Loading ? (
                <p className="text-xs text-slate-500">Cargando…</p>
              ) : l247Companies.length === 0 ? (
                <p className="text-xs text-slate-500">No hay convenios con línea24/7 habilitada en este momento.</p>
              ) : (
                <div className="space-y-2">
                  {l247Companies.map((company) => {
                    const activeCode = l247Codes.find((c) => c.companyId === company.id && c.status === 'activo');
                    const link = activeCode ? `${linea24x7Url}/?code=${activeCode.code}` : '';
                    return (
                      <div key={company.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
                        <Building2 className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="min-w-0 flex-1 truncate font-semibold text-slate-900">
                          {company.name}{company.isDefault && <span className="ml-1.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">Tu organización</span>}
                        </span>
                        {activeCode ? (
                          <>
                            <span className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] font-bold tracking-wider text-slate-900">{activeCode.code}</span>
                            <button type="button" onClick={() => copyL247(`${activeCode.id}-code`, activeCode.code)} className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:text-indigo-900">
                              <Copy className="h-3.5 w-3.5" /> {copiedL247 === `${activeCode.id}-code` ? '¡Copiado!' : 'Copiar código'}
                            </button>
                            <button type="button" onClick={() => copyL247(`${activeCode.id}-link`, link)} className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:text-indigo-900">
                              <Link2 className="h-3.5 w-3.5" /> {copiedL247 === `${activeCode.id}-link` ? '¡Copiado!' : 'Copiar enlace'}
                            </button>
                          </>
                        ) : (
                          <span className="text-slate-500">Sin código — pídele a un CEO/DIRECTIVO que lo active en "Códigos de acceso".</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <SesionFlotante
          haySesion={!!activeVideoCall}
          acoplada={activeTab === 'video' && videoSubTab === 'llamada'}
          ancla={anclaVideoRef}
          completa={sesionCompleta}
          onCompleta={setSesionCompleta}
          onVolver={() => { setVideoSubTab('llamada'); goToTab('video'); }}
        >
          <VideollamadaVercel llenar appointmentId={activeVideoCall?.id} emailUsuario={currentUser?.email} />
        </SesionFlotante>

        {/* VIEW: EVALUATIONS */}
        {activeTab === 'evaluations' && <AssessmentsPanel />}

        {/* VIEW: PATIENTS — abre la ficha SIN cambiar de pestaña (decisión
            2026-10-26): antes, entrar a un paciente desde "Pacientes" saltaba
            a activeTab='clinical_history' y el lateral resaltaba "Historias
            Clínicas" aunque nunca saliste de "Pacientes". Ahora la ficha se
            renderiza adentro del mismo bloque, sin tocar activeTab — el
            tab "Historias Clínicas" (bandeja aparte) sigue intacto y usa su
            propio flujo de selectedPatientId. */}
        {activeTab === 'patients' && (
          selectedPatientId ? (
            <ClinicalPatientChart
              patientId={selectedPatientId}
              onBack={handleBackFromPatientChart}
            />
          ) : (
            <PacientesPanel
              token={token}
              userRole={currentUser?.role}
              userId={currentUser?.id}
              onSelectPatient={(id) => {
                window.history.pushState({ mindpsicPatientChart: true }, '', window.location.href);
                setSelectedPatientId(id);
                // clinicalHistoryReturnTab sigue en 'patients' (no cambia de
                // valor real) — solo para que el popstate del back del
                // navegador (ver más abajo) sepa cerrar la ficha sin saltar
                // a "dashboard".
                setClinicalHistoryReturnTab('patients');
              }}
            />
          )
        )}

        {/* VIEW: CLINICAL HISTORY */}
        {activeTab === 'clinical_history' && (
          <div className="max-w-7xl mx-auto space-y-6">
            {!selectedPatientId ? (
              <ClinicalRecordsPanel
                token={token}
                userRole={currentUser?.role}
                onSelectPatient={(id) => { setSelectedPatientId(id); setClinicalHistoryReturnTab(null); }}
              />
            ) : (
              <ClinicalPatientChart
                patientId={selectedPatientId}
                onBack={handleBackFromPatientChart}
              />
            )}
          </div>
        )}

        {/* VIEW: REPORTS */}
        {activeTab === 'reports' && (
          <ReportsPanel
            token={token}
            onSelectPatient={(id) => {
              window.history.pushState({ mindpsicPatientChart: true }, '', window.location.href);
              setSelectedPatientId(id);
              setClinicalHistoryReturnTab('reports');
              setActiveTab('clinical_history');
            }}
          />
        )}

        {/* VIEW: RESEARCH (solo si workspaceContext === 'research') */}
        {activeTab === 'research' && workspaceContext === 'research' && (
          <div className="max-w-7xl mx-auto space-y-6 text-left">
            <div className="bg-white rounded-xl border border-slate-100 p-5">
              <h2 className="text-sm font-bold text-slate-900 mb-4">Proyectos de Investigación</h2>
              {/* Contenido de investigación */}
              <p className="text-slate-500">Módulo en desarrollo</p>
            </div>
          </div>
        )}

        {/* VIEW: SCREENING (solo si workspaceContext === 'research') */}
        {activeTab === 'screening' && workspaceContext === 'research' && (
          <div className="max-w-7xl mx-auto space-y-6 text-left">
            <div className="bg-white rounded-xl border border-slate-100 p-5">
              <h2 className="text-sm font-bold text-slate-900 mb-4">Datos de Tamizaje</h2>
              <p className="text-slate-500">Módulo en desarrollo</p>
            </div>
          </div>
        )}
      </main>

      {/* MODAL DE DETALLES DE SESIÓN */}
      {selectedSessionForModal && (() => {
        const start: Date = selectedSessionForModal.appDate;
        const end = new Date(start.getTime() + 50 * 60000);
        const fmtTime = (d: Date) => d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true });
        const fmtDate = (d: Date) => {
          const s = d.toLocaleDateString('es-CO', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
          return s.charAt(0).toUpperCase() + s.slice(1);
        };
        const isVirtual = selectedSessionForModal.modalidad !== 'Presencial';
        const statusLabel = sessionDetailInfo?.statusLabel || 'Programada';
        // Una cita cancelada es un estado final — bloquea todas las acciones
        // que la alterarían (unirse, marcar asistencia, cancelar de nuevo),
        // no solo la reprogramación.
        // Anulada/Reasignada (2026-11-18) también son finales: la cita ya no
        // es de este psicólogo o ya no existe.
        const isCancelled = statusLabel === 'Cancelada' || statusLabel === 'Anulada' || statusLabel === 'Reasignada a otro profesional';
        const STATUS_TONE: Record<string, string> = {
          Programada: 'bg-toast-500/15 text-toast-300 border-toast-500/30',
          Atendida: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
          'No Atendido': 'bg-rose-500/15 text-rose-300 border-rose-500/30',
          Reprogramada: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
          Cancelada: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
          Anulada: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
          'Reasignada a otro profesional': 'bg-slate-500/15 text-slate-300 border-slate-500/30',
          'Por reagendar': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        };

        return (
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            onClick={(e) => { if (e.target === e.currentTarget) setSelectedSessionForModal(null); }}
          >
            <div className="bg-white rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden text-left">

              {/* Header oscuro institucional */}
              <div className="px-6 py-4 bg-charcoal-900 flex justify-between items-start">
                <div>
                  <h3 className="text-base font-bold text-white">Detalles de la Cita</h3>
                  <p className="text-[10.5px] font-semibold uppercase tracking-widest text-slate-400 mt-0.5">
                    Gestión de sesión clínica
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${STATUS_TONE[statusLabel] || STATUS_TONE.Programada}`}>
                    {statusLabel}
                  </span>
                  <button
                    onClick={() => setSelectedSessionForModal(null)}
                    className="text-slate-400 hover:text-white text-lg leading-none cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-4">
                {/* Aviso de cancelación — quién y cuándo, para no confundir una
                    cancelación del paciente (autogestión, enlace de correo) con
                    una hecha por staff desde este mismo portal. */}
                {isCancelled && sessionDetailInfo?.cancelledByName && (
                  <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                    <XCircle className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Cancelada por <strong className="text-slate-800">{sessionDetailInfo.cancelledByName}</strong>
                      {sessionDetailInfo.cancelledAt && (
                        <> el {new Date(sessionDetailInfo.cancelledAt).toLocaleString('es-CO', { dateStyle: 'long', timeStyle: 'short' })}</>
                      )}
                      .
                    </p>
                  </div>
                )}

                {/* Paciente */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-toast-50 border border-toast-200">
                      <UserIcon className="h-5 w-5 text-toast-500" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-slate-900">{selectedSessionForModal.patientName}</p>
                      <p className="text-xs text-slate-500">
                        {(() => {
                          const documentId = selectedSessionForModal.documentId || sessionDetailInfo?.documentId;
                          const documentType = selectedSessionForModal.documentType || sessionDetailInfo?.documentType || 'CC';
                          const phone = selectedSessionForModal.phone || sessionDetailInfo?.phone;
                          return (
                            <>
                              {documentId ? `${documentType} ${documentId}` : (loadingSessionDetail ? 'Cargando documento…' : 'Sin documento')}
                              {phone ? ` • ${phone}` : ''}
                            </>
                          );
                        })()}
                      </p>
                    </div>
                  </div>
                  {selectedSessionForModal.corporateClient && (
                    <span className="shrink-0 rounded-md bg-toast-500 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
                      {selectedSessionForModal.corporateClient}
                    </span>
                  )}
                </div>

                {/* Grid de info */}
                <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex items-start gap-2">
                    <Stethoscope className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Especialista</p>
                      <p className="text-sm font-bold text-slate-800">{currentUser.name}</p>
                      <p className="text-xs text-slate-500">{currentUser.specialty || selectedSessionForModal.atencionType}</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <CalendarDays className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Programación</p>
                      <p className="text-sm font-bold text-slate-800">{fmtDate(start)}</p>
                      <p className="text-xs text-slate-500">{fmtTime(start)} – {fmtTime(end)} (50 min)</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Video className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Modalidad</p>
                      <p className="text-sm font-bold text-slate-800">{isVirtual ? 'Telepsicología' : 'Presencial'}</p>
                      <p className="text-xs text-slate-500">{isVirtual ? 'Sala virtual asignada' : 'Atención en sede'}</p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2">
                    <Clock className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Sesión</p>
                      <p className="text-sm font-bold text-slate-800">
                        {loadingSessionDetail ? 'Cargando…' : sessionDetailInfo?.sessionNumber ? `Sesión #${sessionDetailInfo.sessionNumber}` : 'Sin lote asociado'}
                      </p>
                      <p className="text-xs text-slate-500">
                        {loadingSessionDetail
                          ? ''
                          : sessionDetailInfo?.sessionsAuthorized === null && sessionDetailInfo?.companyName
                            ? 'Sesiones libres'
                            : sessionDetailInfo?.sessionsAuthorized
                              ? `${sessionDetailInfo.sessionsTaken} usadas de ${sessionDetailInfo.sessionsAuthorized}`
                              : 'Sin cupo vigente'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Notas */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">Notas / Observaciones</label>
                  <div className="text-sm text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200">
                    {selectedSessionForModal.notes || 'Sin observaciones previas para esta sesión.'}
                  </div>
                </div>

                {/* Acciones primarias */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    disabled={!isVirtual || isCancelled}
                    onClick={() => {
                      startVideoSession({
                        id: selectedSessionForModal.id,
                        patientId: selectedSessionForModal.patientId,
                        patientName: selectedSessionForModal.patientName,
                        time: fmtTime(start),
                        date: start.toISOString(),
                        status: 'programada',
                        roomUrl: selectedSessionForModal.roomUrl,
                      });
                      setSelectedSessionForModal(null);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-charcoal-900 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-charcoal-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Video className="h-4 w-4" /> Unirse a videollamada
                  </button>
                  <button
                    disabled={isCancelled}
                    onClick={() => handleMarkAttendance('Atendida')}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-emerald-600 cursor-pointer"
                  >
                    <CheckCircle2 className="h-4 w-4" /> Marcar asistencia
                  </button>
                </div>
              </div>

              {/* Acciones secundarias */}
              <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setSelectedSessionForModal(null);
                      // Mismo marcador de historial que los otros dos accesos
                      // a la ficha de un paciente (PacientesPanel/ReportsPanel)
                      // — a este le faltaba, así que "atrás" no volvía aquí.
                      window.history.pushState({ mindpsicPatientChart: true }, '', window.location.href);
                      setSelectedPatientId(selectedSessionForModal.patientId);
                      setClinicalHistoryReturnTab(activeTab);
                      setActiveTab('clinical_history');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    <FileText className="h-3.5 w-3.5" /> Historia clínica
                  </button>
                </div>
                <div className="flex items-center gap-4">
                  <button
                    disabled={isCancelled}
                    onClick={() => handleMarkAttendance('No Atendido')}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 hover:text-rose-800 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-rose-600 cursor-pointer"
                  >
                    <XCircle className="h-3.5 w-3.5" /> No asistió
                  </button>
                  <button
                    disabled={isCancelled}
                    onClick={handleCancelAppointment}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 hover:text-rose-800 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-rose-600 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" /> Cancelar cita
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}