/**
 * CreatePatientModal.tsx
 *
 * Registro rápido de un nuevo paciente (sin agendar cita) y edición de uno ya
 * existente — mismo formulario en ambos casos (pasar `patient` activa el modo
 * edición, precargado con sus datos actuales). Disponible tanto para
 * administradores/soporte operativo como para especialistas — cualquier
 * usuario autenticado del tenant puede crear/editar pacientes (el backend no
 * restringe estos endpoints por rol, solo exige tenant).
 *
 * Organizado en pestañas (no un solo formulario largo con scroll infinito):
 * Datos personales, Salud y residencia, Convenio y atención, Fechas y
 * seguimiento, Contacto de emergencia. Los campos de "Datos personales" y
 * "Salud y residencia" son los MISMOS que antes solo se pedían en la
 * Valoración Individual (paso 1 y parte del paso 2) — ahora se capturan aquí,
 * en Patient, y la Valoración los trae precargados (ver getAssessment →
 * patientDefaults) para que el psicólogo no los vuelva a teclear.
 *
 * El contacto de emergencia vive en InitialAssessment (Valoración Individual),
 * no en Patient — al crear, este modal lo manda dentro del POST /api/patients
 * (el backend arma el borrador de Valoración con esos datos). En modo edición
 * se lee y actualiza aparte, contra /api/initial-assessment/:patientId — si
 * esa valoración ya fue FIRMADA, esos 4 campos quedan de solo lectura (misma
 * regla de inmutabilidad clínica que rige el resto de la valoración).
 *
 * Endpoints consumidos:
 *   GET  /api/companies              → Convenios / clientes corporativos del tenant
 *   GET  /api/users/specialists      → Psicólogos del tenant (para asignar responsable)
 *   GET  /api/eps?q=                 → Catálogo de EPS (búsqueda por código/nombre)
 *   POST /api/patients               → Creación del paciente
 *   PUT  /api/patients/:id           → Actualización del paciente (modo edición)
 *   GET  /api/initial-assessment/:id → Contacto de emergencia actual (modo edición)
 *   PUT  /api/initial-assessment/:id → Actualización del contacto de emergencia (modo edición)
 *
 * Paso opcional post-creación — autorizar el cupo inicial de sesiones sin
 * tener que ir luego a "Agendar cita" (mismo método que usa
 * DelegatedAppointmentModal, ver authorizeControls ahí):
 *   GET  /api/patients/:id/schedule-summary   → canCallerSelfAuthorizeSessions del paciente recién creado
 *   GET  /api/session-changes/approvers?patientId= → aprobadores del tenant (solo CEO/DIRECTIVO)
 *   POST /api/patients/:id/authorize-sessions → aplica directo o arma la solicitud de código
 *   POST /api/session-changes/verify          → verifica el código y aplica el cambio
 */
import { useState, useEffect, useCallback } from 'react';
import {
  X, UserPlus, Save, Loader2, User, Building2, CalendarClock, BarChart3,
  Stethoscope, MapPin, Check, Plus, Info,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { useCompanies } from '../../hooks/useCompanies';
import { COLOMBIA_DEPARTAMENTOS, DEPARTAMENTOS_ORDENADOS } from '../../data/colombiaData';
import type { BackendPatient } from '../../types';

interface AgreementTypeOption {
  id: string;
  name: string;
}

interface RelationTypeOption {
  id: string;
  name: string;
}

interface SpecialtyOption {
  id: string;
  name: string;
}

// Sesiones del cupo vigente del paciente, agrupadas por estado — ver
// GET /api/patients/:id/schedule-summary. "aprobadas" es el total del lote
// activo (null = sesiones libres/ilimitadas); las otras cuatro son conteos
// reales de citas por estado, no valores editables a mano.
interface SessionStats {
  aprobadas: number | null;
  cumplidas: number;
  reprogramadas: number;
  canceladas: number;
  pendientes: number;
}

interface SpecialistOption {
  id: string;
  name: string;
}

interface EpsOption {
  code: string;
  nombre: string;
}

interface DuplicatePatientInfo {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string;
  status: string;
  recordNumber?: string | null;
}

interface CreatePatientModalProps {
  isOpen: boolean;
  onClose: () => void;
  // Modo creación (patient ausente): onCreated es obligatorio.
  // Modo edición (patient presente): onUpdated es obligatorio.
  patient?: BackendPatient | null;
  onCreated?: (
    patient: BackendPatient,
    wasReactivated?: boolean,
    appInvitation?: { sent: boolean; destino?: string | null; error?: string }
  ) => void;
  onUpdated?: (patient: BackendPatient) => void;
  // Autorizar sesiones es una decisión administrativa/financiera — mismo
  // gate de rol que exige el backend (ver authorizeSessions en
  // patient.controller.js): solo CEO/DIRECTIVO pueden asignar el cupo
  // inicial al crear. Sin este prop, el campo simplemente no se muestra.
  userRole?: string;
}

// Exportado — PacientesPanel.tsx lo reutiliza para el filtro y la columna
// "Estado" de la tabla, así las dos vistas nunca se desincronizan.
export const PATIENT_STATUS_LABELS: Record<string, string> = {
  notificado_1: 'Notificado 1°vez',
  notificado_2: 'Notificado 2°vez',
  notificado_3: 'Notificado 3°vez',
  notificado_4: 'Notificado 4°vez',
  anulado: 'Anulado',
  // "agendado" lo asigna automáticamente el backend al crear cualquier cita
  // para el paciente (ver createAppointment) — no tiene sentido elegirlo a
  // mano, pero sí debe verse/filtrarse como cualquier otro estado.
  agendado: 'Agendado',
  // Solo la etiqueta visible cambió (de "Activo" a "Atendida") — la clave
  // interna "activo" sigue igual en BD y en toda la lógica de negocio.
  activo: 'Atendida',
  alta: 'De alta',
  pausa: 'En pausa',
  finalizado: 'Finalizado',
};

// Estado con el que arranca un paciente creado desde este modal (registro sin
// agendar todavía) — no aplica al alta inline que hace el agendamiento, que
// sigue cayendo al default "activo" del backend porque ese flujo no manda
// este campo.
const INITIAL_CONTACT_STATUS_OPTIONS = [
  'notificado_1', 'notificado_2', 'notificado_3', 'notificado_4', 'anulado',
] as const;

// En modo edición se puede corregir a cualquier estado del ciclo de vida,
// incluidos los que no tiene sentido elegir al crear (activo/pausa porque
// son posteriores, finalizado porque es automático). "alta" se excluye a
// propósito (decisión 2026-12-04, Oscar pidió ocultarlo para todos los
// perfiles) — sigue en PATIENT_STATUS_LABELS para que un paciente que ya
// quedó en ese estado antes de este cambio se siga mostrando como "De alta"
// en vez de la clave cruda, pero ya no se puede elegir desde ningún selector.
const ALL_STATUS_OPTIONS = Object.keys(PATIENT_STATUS_LABELS).filter((s) => s !== 'alta');

// Píldora de "obligatorio" junto al label — más visible que un asterisco suelto.
function RequiredBadge() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded-full bg-rose-50 px-1.5 py-px align-middle text-[9px] font-bold uppercase tracking-wide text-rose-500">
      Requerido
    </span>
  );
}

const DOCUMENT_TYPE_OPTIONS = ['CC', 'TI', 'PEP', 'PA', 'CE'];
const ESTRATO_OPTIONS = [1, 2, 3, 4, 5, 6];
// Mismo catálogo que usa Valoración Individual (InitialAssessmentWizard) para
// el contacto de emergencia — se mantiene igual para no confundir con dos
// listas distintas de parentesco en la misma app.
const PARENTESCO_OPTIONS = ['Madre', 'Padre', 'Hermano/a', 'Cónyuge / Pareja', 'Hijo/a', 'Abuelo/a', 'Tutor legal', 'Otro'];
// Debe coincidir exactamente con PATIENT_TIPO_ATENCION_VALUES en patient.controller.js.
const TIPO_ATENCION_OPTIONS: { value: string; label: string }[] = [
  { value: 'Presencial', label: 'Presencial' },
  { value: 'Telepsicologia', label: 'Telepsicología' },
];
// Mismos catálogos que usa el paso 1/2 de Valoración Individual
// (InitialAssessmentWizard) — se repiten aquí a propósito (no exportados de
// allá) para que ambos formularios queden alineados sin acoplar los archivos.
const REGIMEN_OPTIONS = ['Contributivo', 'Subsidiado', 'Especial — Fuerzas Militares, Policía Nacional, entre otros', 'Excepcional — PPL, entre otros'];
const ESTADO_CIVIL_OPTIONS = ['Soltero/a', 'Casado/a', 'Unión libre', 'Viudo/a', 'Divorciado/a'];
const SEXO_OPTIONS = ['Hombre', 'Mujer', 'Intersexual'];
const GENERO_OPTIONS = ['Masculino', 'Femenino', 'Intersexual'];

// Filtrado en vivo — mismas reglas que valida el backend (validateName/
// validateDocumentId/validatePhone en patient.controller.js), para que el
// error aparezca al escribir en vez de recién al enviar el formulario.
function onlyLetters(value: string): string {
  return value.replace(/[^a-zA-ZÁÉÍÓÚÜÑáéíóúüñ\s-]/g, '');
}
function onlyDigits(value: string, maxLen: number): string {
  return value.replace(/\D/g, '').slice(0, maxLen);
}

function calculateAge(birthDate: string): number | null {
  if (!birthDate) return null;
  const b = new Date(birthDate);
  if (isNaN(b.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - b.getFullYear();
  const m = today.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < b.getDate())) age--;
  return age >= 0 ? age : null;
}

// ── UI genérica reutilizada en varias pestañas ──────────────────────────────
function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
      {children}{required && <RequiredBadge />}
    </label>
  );
}

const INPUT_CLASS = 'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20';
const SELECT_CLASS = 'w-full appearance-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20';

// Buscador de EPS por código o nombre — mismo patrón que EpsSelect en
// InitialAssessmentWizard, adaptado a apiFetch (wrapper que ya usa el resto
// de este archivo) en vez de fetch+authHeaders crudo.
function EpsPicker({ codigo, nombre, onChange }: { codigo: string; nombre: string; onChange: (codigo: string, nombre: string) => void }) {
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<EpsOption[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (query.trim().length < 2) { setOptions([]); return; }
    const timer = setTimeout(() => {
      apiFetch(`/api/eps?q=${encodeURIComponent(query.trim())}`)
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setOptions(Array.isArray(data) ? data : []))
        .catch(() => setOptions([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  if (codigo && nombre && !open) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm">
        <span><span className="font-mono font-semibold text-charcoal-900">{codigo}</span> — {nombre}</span>
        <button type="button" onClick={() => { setOpen(true); setQuery(''); }} className="shrink-0 text-xs font-semibold text-toast-500 hover:underline cursor-pointer">
          Cambiar
        </button>
      </div>
    );
  }

  return (
    <div className="relative">
      <input
        type="text"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Buscar por código o nombre de EPS…"
        className={INPUT_CLASS}
      />
      {open && options.length > 0 && (
        <div className="absolute z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {options.map((opt) => (
            <button
              key={opt.code}
              type="button"
              onMouseDown={() => { onChange(opt.code, opt.nombre); setOpen(false); setQuery(''); }}
              className="block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-toast-50"
            >
              <span className="font-mono font-semibold text-charcoal-900">{opt.code}</span> — {opt.nombre}
            </button>
          ))}
        </div>
      )}
      {open && query.trim().length >= 2 && options.length === 0 && (
        <p className="mt-1 text-[10.5px] text-slate-400">Sin resultados en el catálogo.</p>
      )}
    </div>
  );
}

// "fechas" (fechas y seguimiento de sesiones) solo aplica en modo edición —
// ver armado de TABS más abajo. "emergencia" se fusionó dentro de "personal"
// (decisión 2026-12-30), ya no es una pestaña propia.
type TabKey = 'personal' | 'salud' | 'convenio' | 'fechas';

export default function CreatePatientModal({ isOpen, onClose, patient, onCreated, onUpdated, userRole }: CreatePatientModalProps) {
  const isEditMode = !!patient;
  const [activeTab, setActiveTab] = useState<TabKey>('personal');

  // Crear un convenio nuevo sin salir de este modal (decisión 2026-10-27) —
  // restringido a quien ya ve la pestaña "Convenios" en AdminPortal (CEO/
  // DIRECTIVO/OPERATIVO). Un especialista individual (ESPECIALISTA_B2B) solo
  // puede ELEGIR entre convenios existentes, no crear uno — esos registros
  // tienen implicaciones de facturación/tarifas que no son suyas para decidir.
  const canCreateCompany = userRole === 'CEO' || userRole === 'DIRECTIVO' || userRole === 'OPERATIVO';
  // Corregir el número de historia de un paciente YA creado (decisión
  // 2026-12-30) — mismo gate de rol que crear un convenio: es un
  // identificador clínico oficial que ya puede estar referenciado en
  // documentos/reportes, así que no cualquiera que edite la ficha debería
  // poder tocarlo. El backend valida esto también (ver updatePatient).
  const canCorrectRecordNumber = canCreateCompany;

  // ── Datos personales ──
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [documentType, setDocumentType] = useState('CC');
  const [documentId, setDocumentId] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [sexoBiologico, setSexoBiologico] = useState('');
  const [genero, setGenero] = useState('');
  const [estadoCivil, setEstadoCivil] = useState('');
  const [departamentoNacimiento, setDepartamentoNacimiento] = useState('');
  const [ciudadNacimiento, setCiudadNacimiento] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneAlternativo, setPhoneAlternativo] = useState('');
  const [status, setStatus] = useState<string>(INITIAL_CONTACT_STATUS_OPTIONS[0]);
  // Solo en creación — dispara POST /api/patients/:id/invitation justo
  // después de crear la ficha, para no tener que ir luego al menú de
  // acciones de la tabla (ver PacientesPanel) a enviarla aparte.
  const [includeAppAccess, setIncludeAppAccess] = useState(false);

  // ── Salud y residencia ──
  const [epsCodigo, setEpsCodigo] = useState('');
  const [epsNombre, setEpsNombre] = useState('');
  const [regimenSalud, setRegimenSalud] = useState('');
  const [direccionResidencia, setDireccionResidencia] = useState('');
  const [departamentoResidencia, setDepartamentoResidencia] = useState('');
  const [ciudadResidencia, setCiudadResidencia] = useState('');
  const [barrio, setBarrio] = useState('');
  const [estrato, setEstrato] = useState('');

  // ── Contacto de emergencia ──
  const [emergencyContactNombres, setEmergencyContactNombres] = useState('');
  const [emergencyContactApellidos, setEmergencyContactApellidos] = useState('');
  const [emergencyContactTelefono, setEmergencyContactTelefono] = useState('');
  const [emergencyContactParentesco, setEmergencyContactParentesco] = useState('');
  // Modo edición: el contacto de emergencia se lee/edita aparte (vive en
  // InitialAssessment). Si esa valoración ya está SIGNED, queda bloqueado.
  const [emergencyContactLocked, setEmergencyContactLocked] = useState(false);
  const [loadingEmergencyContact, setLoadingEmergencyContact] = useState(false);

  // ── Representante legal (menores de edad, tutelados, etc.) — mismo campo
  // que el paso 3 de la Valoración Individual (legalRep1*), capturable ya
  // desde este modal para no repetir la pregunta al psicólogo. Solo se
  // captura el representante PRINCIPAL aquí — un segundo representante (poco
  // frecuente) se sigue agregando desde la propia Valoración.
  const [requiereRepresentanteLegal, setRequiereRepresentanteLegal] = useState(false);
  // Toggle de UX, no se manda tal cual al backend — si está activo, al
  // guardar se copian los datos del contacto de emergencia de arriba en los
  // campos legalRep1* (salvo el correo, que es exclusivo del representante).
  const [legalRepSameAsEmergency, setLegalRepSameAsEmergency] = useState(true);
  const [legalRep1Nombres, setLegalRep1Nombres] = useState('');
  const [legalRep1Apellidos, setLegalRep1Apellidos] = useState('');
  const [legalRep1Telefono, setLegalRep1Telefono] = useState('');
  const [legalRep1Parentesco, setLegalRep1Parentesco] = useState('');
  const [legalRep1Correo, setLegalRep1Correo] = useState('');

  // ── Convenio y atención ──
  const [companyId, setCompanyId] = useState('');
  const { companies, loading: loadingCompanies, refetch: refetchCompanies } = useCompanies();
  // Crear convenio sin salir del modal (ver canCreateCompany más arriba) —
  // mismo patrón que "Agregar tipo de convenio" en DelegatedAppointmentModal.
  const [isCreatingCompany, setIsCreatingCompany] = useState(false);
  const [newCompanyName, setNewCompanyName] = useState('');
  const [savingCompany, setSavingCompany] = useState(false);
  const [companyCreateError, setCompanyCreateError] = useState<string | null>(null);
  const [psychologistId, setPsychologistId] = useState('');
  const [specialists, setSpecialists] = useState<SpecialistOption[]>([]);
  const [loadingSpecialists, setLoadingSpecialists] = useState(false);
  const [agreementType, setAgreementType] = useState('');
  const [agreementTypes, setAgreementTypes] = useState<AgreementTypeOption[]>([]);
  // Crear tipo de convenio sin salir del modal — mismo patrón que "Crear
  // nuevo convenio" arriba, pero sin gate de rol: el backend no exige
  // ninguno para este catálogo (ver comentario en company.controller.js).
  const [isCreatingAgreementType, setIsCreatingAgreementType] = useState(false);
  const [newAgreementTypeName, setNewAgreementTypeName] = useState('');
  const [savingAgreementType, setSavingAgreementType] = useState(false);
  const [agreementTypeCreateError, setAgreementTypeCreateError] = useState<string | null>(null);
  // Especialidad clínica del paciente — catálogo ÚNICO de la clínica (no por
  // convenio, a diferencia de agreementType), decisión 2026-10-13: antes solo
  // se elegía POR CITA, nunca al crear/editar el paciente.
  const [specialtyId, setSpecialtyId] = useState('');
  const [specialties, setSpecialties] = useState<SpecialtyOption[]>([]);
  const [relacion, setRelacion] = useState('');
  // Consecutivo manual del n.º de historia (decisión 2026-12-30) — al crear:
  // mientras se pone al día el historial de papel, quien da de alta puede
  // escribir el consecutivo de la historia física en vez del automático.
  // Vacío = sigue el automático de siempre (ver handleSubmit). Al editar un
  // paciente ya existente, este mismo campo sirve para CORREGIRLO — oculto
  // detrás de "correctingRecordNumber" (ver canCorrectRecordNumber) para no
  // arriesgar un cambio accidental en cada guardado normal de la ficha.
  const [recordSequence, setRecordSequence] = useState('');
  const [recordNumberPreview, setRecordNumberPreview] = useState<{ seq: number; initials: string; shortCode: string; suffix: string } | null>(null);
  const [loadingRecordNumberPreview, setLoadingRecordNumberPreview] = useState(false);
  const [correctingRecordNumber, setCorrectingRecordNumber] = useState(false);
  // Convenio+relación se mantienen tal cual (companyId/agreementType/relacion
  // sin tocar) pero este episodio llega por Consulta Externa en vez del
  // canal corporativo habitual — mantiene el costo que ya se le venía
  // manejando (tariff.service.js solo depende de companyId) y agrega el
  // indicativo " (CE)" al número de historia clínica, igual que se viene
  // haciendo a mano en el Excel histórico de cargue masivo.
  const [isConsultaExterna, setIsConsultaExterna] = useState(false);
  // Catálogo por TENANT (no por convenio, a diferencia de agreementType) —
  // ver RelationType en schema.prisma. Se carga una sola vez al abrir el
  // modal, no depende de companyId.
  const [relationTypes, setRelationTypes] = useState<RelationTypeOption[]>([]);
  const [isCreatingRelationType, setIsCreatingRelationType] = useState(false);
  const [newRelationTypeName, setNewRelationTypeName] = useState('');
  const [savingRelationType, setSavingRelationType] = useState(false);
  const [relationTypeCreateError, setRelationTypeCreateError] = useState<string | null>(null);
  const [tipoAtencion, setTipoAtencion] = useState('');

  // ── Autorización inicial de sesiones (solo al crear, opcional) ──
  // Mismo método que "Agendar cita" (ver authorizeControls en
  // DelegatedAppointmentModal): o se aplica directo (ESPECIALISTA_B2B con
  // allowSpecialistSelfAuthorizeSessions sobre su propio paciente) o pasa
  // por el control de dos personas (código a un aprobador). Solo tiene
  // sentido ofrecerlo DESPUÉS de crear el paciente real — authorize-sessions
  // necesita su id, que no existe antes de guardar — por eso el flujo pausa
  // en un paso extra (ver postCreatePatient) en vez de mandarlo en el mismo
  // POST de creación.
  const canAttemptInitialSessions = userRole === 'CEO' || userRole === 'DIRECTIVO' || userRole === 'ESPECIALISTA_B2B';
  const [initialSessionsLibres, setInitialSessionsLibres] = useState(false);
  const [initialSessionsCount, setInitialSessionsCount] = useState('');
  const [postCreatePatient, setPostCreatePatient] = useState<BackendPatient | null>(null);
  const [postCreateAppInvitation, setPostCreateAppInvitation] = useState<{ sent: boolean; destino?: string | null; error?: string } | undefined>(undefined);
  const [checkingSelfAuthorize, setCheckingSelfAuthorize] = useState(false);
  const [postCreateIsSelfAuthorize, setPostCreateIsSelfAuthorize] = useState(false);
  const [initialApprovers, setInitialApprovers] = useState<{ id: string; name: string; email: string }[]>([]);
  const [initialApproverId, setInitialApproverId] = useState('');
  const [authorizingInitialSessions, setAuthorizingInitialSessions] = useState(false);
  const [pendingInitialRequestId, setPendingInitialRequestId] = useState<string | null>(null);
  const [pendingInitialExpiresInMinutes, setPendingInitialExpiresInMinutes] = useState<number | null>(null);
  const [verifyInitialCodeInput, setVerifyInitialCodeInput] = useState('');
  const [verifyingInitialCode, setVerifyingInitialCode] = useState(false);
  const [initialSessionsError, setInitialSessionsError] = useState<string | null>(null);
  const [initialSessionsSuccessMsg, setInitialSessionsSuccessMsg] = useState<string | null>(null);

  // Al abrir el paso post-creación, se consulta si este caller puede
  // autoautorizar sobre el paciente recién creado (mismo endpoint que usa
  // DelegatedAppointmentModal) y, si no, la lista de aprobadores de SU
  // tenant — no tiene sentido pedirla antes porque depende del patientId.
  useEffect(() => {
    if (!postCreatePatient) return;
    setCheckingSelfAuthorize(true);
    apiFetch(`/api/patients/${postCreatePatient.id}/schedule-summary`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const selfAuth = !!data?.canCallerSelfAuthorizeSessions;
        setPostCreateIsSelfAuthorize(selfAuth);
        if (!selfAuth && (userRole === 'CEO' || userRole === 'DIRECTIVO')) {
          return apiFetch(`/api/session-changes/approvers?patientId=${postCreatePatient.id}`)
            .then((r) => (r.ok ? r.json() : []))
            .then((list) => setInitialApprovers(Array.isArray(list) ? list : []))
            .catch(() => setInitialApprovers([]));
        }
      })
      .catch(() => setPostCreateIsSelfAuthorize(false))
      .finally(() => setCheckingSelfAuthorize(false));
  }, [postCreatePatient, userRole]);

  // ── Fechas del proceso ──
  const [fechaSolicitud, setFechaSolicitud] = useState('');
  const [fechaAgendamiento, setFechaAgendamiento] = useState('');
  const [fechaFinalizacion, setFechaFinalizacion] = useState('');
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);
  const [loadingSessionStats, setLoadingSessionStats] = useState(false);
  // Lote de sesiones vigente (decisión 2026-12-30) — se usa para advertir
  // antes de cambiar el convenio de un paciente ya creado: cambiar companyId
  // desde este modal NO cierra ni traslada el lote abierto (solo
  // applySessionAuthorization lo hace, al autorizar sesiones nuevas), así
  // que el paciente puede quedar con un convenio visible distinto al que de
  // verdad tiene sesiones pendientes — ver confirmCompanyChangeValue.
  const [activeAuthorization, setActiveAuthorization] = useState<{ companyId: string; companyName: string; sessionsAuthorized: number | null; sessionsRemaining: number | null } | null>(null);
  const [confirmCompanyChangeValue, setConfirmCompanyChangeValue] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicatePatient, setDuplicatePatient] = useState<DuplicatePatientInfo | null>(null);
  const [reactivating, setReactivating] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setLoadingSpecialists(true);
    apiFetch('/api/users/specialists')
      .then(res => res.ok ? res.json() : [])
      .then(data => setSpecialists(Array.isArray(data?.specialists) ? data.specialists : Array.isArray(data) ? data : []))
      .catch(() => setSpecialists([]))
      .finally(() => setLoadingSpecialists(false));
  }, [isOpen]);

  // Propio de CADA convenio (companyId) — no un catálogo compartido de todo
  // el tenant, ver comentario en schema.prisma. Extraída de la función del
  // efecto (en vez de solo el cuerpo del efecto) para poder recargar el
  // catálogo también después de crear un tipo nuevo, sin duplicar el fetch.
  const fetchAgreementTypes = useCallback((id: string) => {
    if (!id) { setAgreementTypes([]); return; }
    apiFetch(`/api/agreement-types?companyId=${id}`)
      .then(res => res.ok ? res.json() : [])
      .then(data => setAgreementTypes(Array.isArray(data) ? data : []))
      .catch(() => setAgreementTypes([]));
  }, []);

  // Se recarga cada vez que cambia el convenio elegido arriba.
  useEffect(() => {
    if (!isOpen) { setAgreementTypes([]); return; }
    fetchAgreementTypes(companyId);
  }, [isOpen, companyId, fetchAgreementTypes]);

  // Sugerido del n.º de historia (decisión 2026-12-30) — al crear, siempre
  // activo. Al editar, solo mientras se tiene abierto el corrector del número
  // (ver canCorrectRecordNumber/correctingRecordNumber) — un paciente ya
  // creado no necesita este cálculo en el resto de la edición normal. Se
  // recalcula al cambiar convenio, nombre/apellido (definen las iniciales),
  // Consulta Externa (el sufijo " (CE)") o relación (puede cambiar el código
  // del convenio, ver resolveRecordShortCode).
  useEffect(() => {
    if (!isOpen || !companyId || (isEditMode && !correctingRecordNumber)) { setRecordNumberPreview(null); return; }
    setLoadingRecordNumberPreview(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ companyId, firstName, lastName, isConsultaExterna: String(isConsultaExterna) });
      if (relacion) params.set('relacion', relacion);
      apiFetch(`/api/patients/record-number/preview?${params.toString()}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => setRecordNumberPreview(data))
        .catch(() => setRecordNumberPreview(null))
        .finally(() => setLoadingRecordNumberPreview(false));
    }, 400);
    return () => clearTimeout(timer);
  }, [isOpen, isEditMode, correctingRecordNumber, companyId, firstName, lastName, isConsultaExterna, relacion]);

  // Catálogo de "Relación" — por TENANT, se carga una sola vez al abrir
  // (no depende de companyId, a diferencia de agreementType).
  const fetchRelationTypes = useCallback(() => {
    apiFetch('/api/relation-types')
      .then(res => res.ok ? res.json() : [])
      .then(data => setRelationTypes(Array.isArray(data) ? data : []))
      .catch(() => setRelationTypes([]));
  }, []);

  useEffect(() => {
    if (!isOpen) { setRelationTypes([]); return; }
    fetchRelationTypes();
  }, [isOpen, fetchRelationTypes]);

  // Catálogo único de la clínica (no depende del convenio elegido) — mismo
  // endpoint que usa el selector de "Especialidad" al agendar una cita.
  useEffect(() => {
    if (!isOpen) return;
    apiFetch('/api/specialties/options')
      .then(res => res.ok ? res.json() : [])
      .then(data => setSpecialties(Array.isArray(data) ? data : []))
      .catch(() => setSpecialties([]));
  }, [isOpen]);

  // Precarga los campos del paciente al abrir en modo edición. En modo
  // creación, fechaSolicitud arranca en "hoy" (editable) — es el default que
  // igual aplicaría el backend si se enviara vacía, pero mostrarla ya
  // rellenada deja claro de una vez cuál va a quedar.
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('personal');
    if (!patient) {
      setFechaSolicitud(new Date().toISOString().slice(0, 10));
      return;
    }
    setFirstName(patient.firstName || '');
    setLastName(patient.lastName || '');
    setDocumentType(patient.documentType || 'CC');
    setDocumentId(patient.documentId || '');
    setBirthDate(patient.birthDate ? patient.birthDate.slice(0, 10) : '');
    setSexoBiologico(patient.sexoBiologico || '');
    setGenero(patient.gender || '');
    setEstadoCivil(patient.estadoCivil || '');
    setDepartamentoNacimiento(patient.departamentoNacimiento || '');
    setCiudadNacimiento(patient.ciudadNacimiento || '');
    setEmail(patient.email || '');
    setPhone(patient.phone || '');
    setPhoneAlternativo(patient.phoneAlternativo || '');
    setStatus(patient.status || 'activo');
    setEpsCodigo(patient.epsCodigo || '');
    setEpsNombre(patient.epsNombre || '');
    setRegimenSalud(patient.regimenSalud || '');
    setDireccionResidencia(patient.direccionResidencia || '');
    setDepartamentoResidencia(patient.departamentoResidencia || '');
    setCiudadResidencia(patient.ciudadResidencia || '');
    setBarrio(patient.barrio || '');
    setEstrato(patient.estrato != null ? String(patient.estrato) : '');
    setCompanyId(patient.companyId || '');
    setPsychologistId(patient.psychologist?.id || '');
    setAgreementType(patient.agreementType || '');
    setSpecialtyId(patient.specialtyId || '');
    setRelacion(patient.relacion || '');
    setIsConsultaExterna(!!patient.isConsultaExterna);
    setTipoAtencion(patient.tipoAtencion || '');
    setFechaSolicitud(patient.fechaSolicitud ? patient.fechaSolicitud.slice(0, 10) : '');
    setFechaAgendamiento(patient.fechaAgendamiento ? patient.fechaAgendamiento.slice(0, 10) : '');
    setFechaFinalizacion(patient.fechaFinalizacion ? patient.fechaFinalizacion.slice(0, 10) : '');
    setError(null);
    setDuplicatePatient(null);
    // El corrector del número de historia arranca siempre cerrado — evita
    // mostrar por accidente el consecutivo de un paciente distinto al
    // reutilizar este mismo modal para abrir a otro.
    setCorrectingRecordNumber(false);
    setRecordSequence('');
  }, [isOpen, patient]);

  // Seguimiento de sesiones — solo en modo edición (un paciente nuevo no
  // tiene agendamientos todavía). Mismo endpoint que usa el modal de
  // agendamiento para el cupo vigente; aquí se reutiliza para mostrar los
  // conteos por estado, de solo lectura.
  useEffect(() => {
    if (!isOpen || !patient) {
      setSessionStats(null);
      setActiveAuthorization(null);
      return;
    }
    setLoadingSessionStats(true);
    apiFetch(`/api/patients/${patient.id}/schedule-summary`)
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!data) { setSessionStats(null); setActiveAuthorization(null); return; }
        const appointments: { status: string }[] = Array.isArray(data.appointments) ? data.appointments : [];
        setSessionStats({
          aprobadas: data.activeAuthorization?.sessionsAuthorized ?? null,
          cumplidas: appointments.filter(a => a.status === 'Atendida').length,
          reprogramadas: appointments.filter(a => a.status === 'Reprogramada').length,
          canceladas: appointments.filter(a => a.status === 'Cancelada').length,
          pendientes: appointments.filter(a => a.status === 'Pendiente' || a.status === 'Confirmada').length,
        });
        setActiveAuthorization(data.activeAuthorization ? {
          companyId: data.activeAuthorization.companyId,
          companyName: data.activeAuthorization.companyName,
          sessionsAuthorized: data.activeAuthorization.sessionsAuthorized,
          sessionsRemaining: data.sessionsRemaining ?? null,
        } : null);
      })
      .catch(() => { setSessionStats(null); setActiveAuthorization(null); })
      .finally(() => setLoadingSessionStats(false));
  }, [isOpen, patient]);

  // Contacto de emergencia — se lee aparte porque vive en InitialAssessment,
  // no en Patient. Si la valoración ya fue firmada, los campos se muestran
  // pero bloqueados (misma regla que el resto de la valoración).
  useEffect(() => {
    if (!isOpen || !patient) {
      setEmergencyContactLocked(false);
      return;
    }
    setLoadingEmergencyContact(true);
    apiFetch(`/api/initial-assessment/${patient.id}`)
      .then(res => res.ok ? res.json() : { assessment: null })
      .then(data => {
        const a = data?.assessment;
        setEmergencyContactNombres(a?.contactoEmergenciaNombres || '');
        setEmergencyContactApellidos(a?.contactoEmergenciaApellidos || '');
        setEmergencyContactTelefono(a?.contactoEmergenciaTelefono || '');
        setEmergencyContactParentesco(a?.contactoEmergenciaParentesco || '');
        setEmergencyContactLocked(a?.status === 'SIGNED');
        setRequiereRepresentanteLegal(!!a?.requiereRepresentanteLegal);
        setLegalRep1Nombres(a?.legalRep1Nombres || '');
        setLegalRep1Apellidos(a?.legalRep1Apellidos || '');
        setLegalRep1Telefono(a?.legalRep1Telefono || '');
        setLegalRep1Parentesco(a?.legalRep1Parentesco || '');
        setLegalRep1Correo(a?.legalRep1Correo || '');
        // Heurística: si nombres/apellidos/teléfono del representante coinciden
        // con los del contacto de emergencia, asumimos que se guardaron como
        // "la misma persona" (no hay un flag dedicado en el schema para esto).
        setLegalRepSameAsEmergency(
          !!a?.legalRep1Nombres &&
          a.legalRep1Nombres === a?.contactoEmergenciaNombres &&
          a.legalRep1Apellidos === a?.contactoEmergenciaApellidos &&
          a.legalRep1Telefono === a?.contactoEmergenciaTelefono
        );
      })
      .catch(() => {
        setEmergencyContactNombres('');
        setEmergencyContactApellidos('');
        setEmergencyContactTelefono('');
        setEmergencyContactParentesco('');
        setEmergencyContactLocked(false);
        setRequiereRepresentanteLegal(false);
        setLegalRep1Nombres('');
        setLegalRep1Apellidos('');
        setLegalRep1Telefono('');
        setLegalRep1Parentesco('');
        setLegalRep1Correo('');
        setLegalRepSameAsEmergency(true);
      })
      .finally(() => setLoadingEmergencyContact(false));
  }, [isOpen, patient]);

  function reset() {
    setActiveTab('personal');
    setFirstName('');
    setLastName('');
    setDocumentType('CC');
    setDocumentId('');
    setBirthDate('');
    setSexoBiologico('');
    setGenero('');
    setEstadoCivil('');
    setDepartamentoNacimiento('');
    setCiudadNacimiento('');
    setEmail('');
    setPhone('');
    setPhoneAlternativo('');
    setStatus(INITIAL_CONTACT_STATUS_OPTIONS[0]);
    setIncludeAppAccess(false);
    setEpsCodigo('');
    setEpsNombre('');
    setRegimenSalud('');
    setDireccionResidencia('');
    setDepartamentoResidencia('');
    setCiudadResidencia('');
    setBarrio('');
    setEstrato('');
    setEmergencyContactNombres('');
    setEmergencyContactApellidos('');
    setEmergencyContactTelefono('');
    setEmergencyContactParentesco('');
    setEmergencyContactLocked(false);
    setRequiereRepresentanteLegal(false);
    setLegalRepSameAsEmergency(true);
    setLegalRep1Nombres('');
    setLegalRep1Apellidos('');
    setLegalRep1Telefono('');
    setLegalRep1Parentesco('');
    setLegalRep1Correo('');
    setCompanyId('');
    setIsCreatingCompany(false);
    setNewCompanyName('');
    setCompanyCreateError(null);
    setPsychologistId('');
    setAgreementType('');
    setIsCreatingAgreementType(false);
    setNewAgreementTypeName('');
    setAgreementTypeCreateError(null);
    setSpecialtyId('');
    setRelacion('');
    setRecordSequence('');
    setRecordNumberPreview(null);
    setCorrectingRecordNumber(false);
    setIsCreatingRelationType(false);
    setNewRelationTypeName('');
    setRelationTypeCreateError(null);
    setTipoAtencion('');
    setFechaSolicitud('');
    setFechaAgendamiento('');
    setFechaFinalizacion('');
    setSessionStats(null);
    setActiveAuthorization(null);
    setConfirmCompanyChangeValue(null);
    setError(null);
    setDuplicatePatient(null);
    setInitialSessionsLibres(false);
    setInitialSessionsCount('');
    setPostCreatePatient(null);
    setPostCreateAppInvitation(undefined);
    setCheckingSelfAuthorize(false);
    setPostCreateIsSelfAuthorize(false);
    setInitialApprovers([]);
    setInitialApproverId('');
    setAuthorizingInitialSessions(false);
    setPendingInitialRequestId(null);
    setPendingInitialExpiresInMinutes(null);
    setVerifyInitialCodeInput('');
    setVerifyingInitialCode(false);
    setInitialSessionsError(null);
    setInitialSessionsSuccessMsg(null);
  }

  // Punto de entrada del selector de convenio: si el paciente ya existe y
  // tiene un lote de sesiones vigente, pide confirmación explícita antes de
  // aplicar el cambio al formulario — editar companyId no cierra ni traslada
  // ese lote (ver comentario de activeAuthorization), así que el usuario
  // debe saberlo antes de guardar, no después de perder el remanente sin
  // aviso. Si no hay lote vigente, o el valor no cambia realmente, no hay
  // nada que explicar y se aplica directo.
  function requestCompanyChange(newCompanyId: string) {
    if (isEditMode && activeAuthorization && newCompanyId !== companyId) {
      setConfirmCompanyChangeValue(newCompanyId);
      return;
    }
    setCompanyId(newCompanyId);
    setAgreementType('');
  }

  function handleClose() {
    reset();
    onClose();
  }

  async function handleCreateCompany() {
    const name = newCompanyName.trim();
    if (!name) return;
    setSavingCompany(true);
    setCompanyCreateError(null);
    try {
      const res = await apiFetch('/api/companies', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCompanyCreateError(data.error || 'Error al crear el convenio.');
        return;
      }
      // Invalida el caché compartido (PacientesPanel, DelegatedAppointmentModal,
      // el panel de Convenios) para que todos vean el convenio nuevo, no solo
      // este modal.
      await refetchCompanies();
      setCompanyId(data.id);
      setAgreementType('');
      setNewCompanyName('');
      setIsCreatingCompany(false);
    } catch (err: any) {
      setCompanyCreateError('Error de red: ' + (err?.message || 'intenta de nuevo.'));
    } finally {
      setSavingCompany(false);
    }
  }

  async function handleCreateAgreementType() {
    const name = newAgreementTypeName.trim();
    if (!name || !companyId) return;
    setSavingAgreementType(true);
    setAgreementTypeCreateError(null);
    try {
      const res = await apiFetch('/api/agreement-types', {
        method: 'POST',
        body: JSON.stringify({ name, companyId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAgreementTypeCreateError(data.error || 'Error al crear el tipo de convenio.');
        return;
      }
      fetchAgreementTypes(companyId);
      setAgreementType(data.name);
      setNewAgreementTypeName('');
      setIsCreatingAgreementType(false);
    } catch (err: any) {
      setAgreementTypeCreateError('Error de red: ' + (err?.message || 'intenta de nuevo.'));
    } finally {
      setSavingAgreementType(false);
    }
  }

  async function handleCreateRelationType() {
    const name = newRelationTypeName.trim();
    if (!name) return;
    setSavingRelationType(true);
    setRelationTypeCreateError(null);
    try {
      const res = await apiFetch('/api/relation-types', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRelationTypeCreateError(data.error || 'Error al crear el tipo de relación.');
        return;
      }
      fetchRelationTypes();
      setRelacion(data.name);
      setNewRelationTypeName('');
      setIsCreatingRelationType(false);
    } catch (err: any) {
      setRelationTypeCreateError('Error de red: ' + (err?.message || 'intenta de nuevo.'));
    } finally {
      setSavingRelationType(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim() || !documentId.trim()) {
      setActiveTab('personal');
      setError('Nombre, apellido y documento son obligatorios.');
      return;
    }
    if (!companyId) {
      setActiveTab('convenio');
      setError('Convenio / Cliente corporativo es obligatorio.');
      return;
    }
    if (documentId.trim().length < 1 || documentId.trim().length > 10) {
      setActiveTab('personal');
      setError('El documento debe tener máximo 10 dígitos.');
      return;
    }
    if (phone.trim() && phone.trim().length !== 10) {
      setActiveTab('personal');
      setError('El teléfono debe tener exactamente 10 dígitos.');
      return;
    }
    if (emergencyContactTelefono.trim() && emergencyContactTelefono.trim().length !== 10) {
      setActiveTab('personal');
      setError('El teléfono de contacto de emergencia debe tener exactamente 10 dígitos.');
      return;
    }
    if (requiereRepresentanteLegal && !legalRepSameAsEmergency && legalRep1Telefono.trim() && legalRep1Telefono.trim().length !== 10) {
      setActiveTab('personal');
      setError('El teléfono del representante legal debe tener exactamente 10 dígitos.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setDuplicatePatient(null);
    try {
      const selectedCompany = companies.find(c => c.id === companyId);
      // Si el representante legal es "la misma persona" del contacto de
      // emergencia, se reutilizan esos datos — el correo es el único campo
      // exclusivo del representante (el contacto de emergencia no tiene uno).
      const effectiveLegalRep = requiereRepresentanteLegal
        ? {
            nombres: legalRepSameAsEmergency ? emergencyContactNombres.trim() : legalRep1Nombres.trim(),
            apellidos: legalRepSameAsEmergency ? emergencyContactApellidos.trim() : legalRep1Apellidos.trim(),
            telefono: legalRepSameAsEmergency ? emergencyContactTelefono.trim() : legalRep1Telefono.trim(),
            parentesco: legalRepSameAsEmergency ? emergencyContactParentesco : legalRep1Parentesco,
            correo: legalRep1Correo.trim(),
          }
        : null;

      if (isEditMode && patient) {
        const res = await apiFetch(`/api/patients/${patient.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            documentType: documentType || undefined,
            documentId: documentId.trim(),
            birthDate: birthDate || null,
            gender: genero || null,
            sexoBiologico: sexoBiologico || null,
            estadoCivil: estadoCivil || null,
            departamentoNacimiento: departamentoNacimiento || null,
            ciudadNacimiento: ciudadNacimiento || null,
            email: email.trim() || undefined,
            phone: phone.trim() || undefined,
            phoneAlternativo: phoneAlternativo.trim() || undefined,
            epsCodigo: epsCodigo || null,
            regimenSalud: regimenSalud || null,
            direccionResidencia: direccionResidencia || null,
            departamentoResidencia: departamentoResidencia || null,
            ciudadResidencia: ciudadResidencia || null,
            barrio: barrio || null,
            estrato: estrato || null,
            status,
            companyId: companyId || null,
            corporateClient: selectedCompany?.name || 'Particular',
            psychologistId: psychologistId || null,
            agreementType: agreementType || null,
            specialtyId: specialtyId || null,
            relacion: relacion || null,
            tipoAtencion: tipoAtencion || null,
            isConsultaExterna,
            // Corrección del número de historia (decisión 2026-12-30) — solo
            // se manda si se abrió el corrector Y se escribió algo; si no, el
            // backend no toca el recordNumber ya asignado.
            recordSequence: (correctingRecordNumber && recordSequence.trim()) ? recordSequence.trim() : undefined,
            fechaSolicitud: fechaSolicitud || null,
            fechaAgendamiento: fechaAgendamiento || null,
            fechaFinalizacion: fechaFinalizacion || null,
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          // El consecutivo corregido a mano ya está en uso bajo este convenio
          // — se vuelve a la pestaña donde está el corrector para que se vea
          // el error junto al número que lo causó.
          if (errBody.code === 'DUPLICATE_RECORD_NUMBER') {
            setActiveTab('convenio');
            throw new Error(errBody.error);
          }
          throw new Error(errBody.error || `HTTP ${res.status}`);
        }
        const updated = await res.json();

        // Contacto de emergencia — best-effort aparte, no bloquea el guardado
        // del paciente si falla (ej. alguien la firmó justo en este instante).
        if (!emergencyContactLocked) {
          const contactRes = await apiFetch(`/api/initial-assessment/${patient.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              contactoEmergenciaNombres: emergencyContactNombres.trim() || undefined,
              contactoEmergenciaApellidos: emergencyContactApellidos.trim() || undefined,
              contactoEmergenciaTelefono: emergencyContactTelefono.trim() || undefined,
              contactoEmergenciaParentesco: emergencyContactParentesco || undefined,
              requiereRepresentanteLegal,
              legalRep1Nombres: effectiveLegalRep?.nombres || null,
              legalRep1Apellidos: effectiveLegalRep?.apellidos || null,
              legalRep1Telefono: effectiveLegalRep?.telefono || null,
              legalRep1Parentesco: effectiveLegalRep?.parentesco || null,
              legalRep1Correo: effectiveLegalRep?.correo || null,
            }),
          }).catch(() => null);
          if (!contactRes?.ok) {
            console.warn('[CreatePatientModal] No se pudo guardar el contacto de emergencia.');
          }
        }

        onUpdated?.(updated);
        onClose();
        return;
      }

      const res = await apiFetch('/api/patients', {
        method: 'POST',
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          documentType: documentType || undefined,
          documentId: documentId.trim(),
          birthDate: birthDate || undefined,
          gender: genero || undefined,
          sexoBiologico: sexoBiologico || undefined,
          estadoCivil: estadoCivil || undefined,
          departamentoNacimiento: departamentoNacimiento || undefined,
          ciudadNacimiento: ciudadNacimiento || undefined,
          email: email.trim() || undefined,
          phone: phone.trim() || undefined,
          phoneAlternativo: phoneAlternativo.trim() || undefined,
          epsCodigo: epsCodigo || undefined,
          regimenSalud: regimenSalud || undefined,
          direccionResidencia: direccionResidencia || undefined,
          departamentoResidencia: departamentoResidencia || undefined,
          ciudadResidencia: ciudadResidencia || undefined,
          barrio: barrio || undefined,
          estrato: estrato || undefined,
          status,
          emergencyContactNombres: emergencyContactNombres.trim() || undefined,
          emergencyContactApellidos: emergencyContactApellidos.trim() || undefined,
          emergencyContactTelefono: emergencyContactTelefono.trim() || undefined,
          emergencyContactParentesco: emergencyContactParentesco || undefined,
          requiereRepresentanteLegal: requiereRepresentanteLegal || undefined,
          legalRep1Nombres: effectiveLegalRep?.nombres || undefined,
          legalRep1Apellidos: effectiveLegalRep?.apellidos || undefined,
          legalRep1Telefono: effectiveLegalRep?.telefono || undefined,
          legalRep1Parentesco: effectiveLegalRep?.parentesco || undefined,
          legalRep1Correo: effectiveLegalRep?.correo || undefined,
          companyId: companyId || undefined,
          corporateClient: selectedCompany?.name || 'Particular',
          psychologistId: psychologistId || undefined,
          agreementType: agreementType || undefined,
          specialtyId: specialtyId || undefined,
          relacion: relacion || undefined,
          tipoAtencion: tipoAtencion || undefined,
          isConsultaExterna,
          // Consecutivo manual del n.º de historia (decisión 2026-12-30) —
          // vacío = sigue el automático de siempre, ver record-number-preview.
          recordSequence: recordSequence.trim() || undefined,
          fechaSolicitud: fechaSolicitud || undefined,
          fechaAgendamiento: fechaAgendamiento || undefined,
          fechaFinalizacion: fechaFinalizacion || undefined,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        // Un paciente que ya existió (p. ej. dado de alta hace años y vuelve)
        // no debe duplicarse — su historia clínica sigue enlazada al registro
        // original. En vez de un error genérico, se ofrece reactivarlo.
        if (errBody.code === 'DUPLICATE_DOCUMENT' && errBody.existingPatient) {
          setDuplicatePatient(errBody.existingPatient);
          return;
        }
        // El consecutivo manual escrito a mano ya está en uso bajo este
        // convenio — se vuelve a la pestaña donde está el campo para que se
        // vea el error junto al número que lo causó.
        if (errBody.code === 'DUPLICATE_RECORD_NUMBER') {
          setActiveTab('convenio');
          setError(errBody.error);
          return;
        }
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }

      const created = await res.json();

      // Best-effort: la ficha ya quedó creada aunque esto falle — se informa
      // aparte (ver onCreated en PacientesPanel) en vez de hacer fallar toda
      // la creación por un problema de envío de correo/WhatsApp.
      let appInvitation: { sent: boolean; destino?: string | null; error?: string } | undefined;
      if (includeAppAccess) {
        try {
          const invRes = await apiFetch(`/api/patients/${created.id}/invitation`, { method: 'POST' });
          const invData = await invRes.json();
          if (invRes.ok) {
            const destino = invData.sentTo?.email || invData.sentTo?.phone || null;
            appInvitation = destino
              ? { sent: true, destino }
              : { sent: false, error: 'el paciente no tiene correo ni teléfono registrado para enviarla' };
          } else {
            appInvitation = { sent: false, error: invData?.error || 'no se pudo enviar la invitación a la app' };
          }
        } catch {
          appInvitation = { sent: false, error: 'no se pudo contactar el servidor para enviar la invitación' };
        }
      }

      // Si se pidió cupo inicial, no se cierra todavía — se pausa en el paso
      // de autorización (mismo método que al agendar) para no obligar a
      // volver a entrar después desde "Agendar cita" a hacer esto mismo.
      const wantsInitialSessions = canAttemptInitialSessions
        && (initialSessionsLibres || initialSessionsCount.trim() !== '');
      if (wantsInitialSessions) {
        setPostCreatePatient(created);
        setPostCreateAppInvitation(appInvitation);
        return;
      }

      onCreated?.(created, false, appInvitation);
      reset();
      onClose();
    } catch (err: any) {
      setError(err.message || (isEditMode ? 'Error al actualizar el paciente.' : 'Error al crear el paciente.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReactivate() {
    if (!duplicatePatient) return;
    setReactivating(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/patients/${duplicatePatient.id}/reactivate`, { method: 'POST' });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const reactivated = await res.json();
      onCreated?.(reactivated, true);
      reset();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Error al reactivar el paciente.');
    } finally {
      setReactivating(false);
    }
  }

  // Cierra el modal después del paso de autorización (se haya aplicado,
  // pedido un código, o el usuario haya elegido omitirlo) — recién acá se
  // avisa al llamador que el paciente quedó creado, igual que antes cuando
  // no había cupo inicial de por medio.
  function finalizePostCreate() {
    if (postCreatePatient) {
      onCreated?.(postCreatePatient, false, postCreateAppInvitation);
    }
    reset();
    onClose();
  }

  // Aplica el cupo inicial — mismo endpoint y misma lógica de dos caminos
  // que handleAuthorizeSessions en DelegatedAppointmentModal (self-authorize
  // directo vs. código de un aprobador), adaptada a un único "Agregar"
  // porque un paciente recién creado no tiene nada que restar todavía.
  async function handleApplyInitialSessions() {
    if (!postCreatePatient) return;
    const n = Number(initialSessionsCount);
    if (!initialSessionsLibres && (!Number.isInteger(n) || n <= 0)) {
      setInitialSessionsError('Ingresa un número entero de sesiones mayor a 0 (o marca "sesiones libres").');
      return;
    }
    if (!postCreateIsSelfAuthorize && !initialApproverId) {
      setInitialSessionsError('Elige a quién le va a llegar el código de confirmación.');
      return;
    }
    setAuthorizingInitialSessions(true);
    setInitialSessionsError(null);
    try {
      const res = await apiFetch(`/api/patients/${postCreatePatient.id}/authorize-sessions`, {
        method: 'POST',
        body: JSON.stringify({
          changeType: 'ADD',
          companyId,
          unlimited: initialSessionsLibres,
          sessionsAuthorized: initialSessionsLibres ? undefined : n,
          ...(postCreateIsSelfAuthorize ? {} : { approverId: initialApproverId }),
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.applied) {
        setInitialSessionsSuccessMsg('Sesiones autorizadas.');
        return;
      }
      setPendingInitialRequestId(data.requestId);
      setPendingInitialExpiresInMinutes(data.expiresInMinutes);
      const approverName = initialApprovers.find((a) => a.id === initialApproverId)?.name || 'el aprobador elegido';
      setInitialSessionsSuccessMsg(`Código enviado a ${approverName} — pídele que te lo dicte.`);
    } catch (err: any) {
      setInitialSessionsError(`Error al solicitar la autorización: ${err.message}`);
    } finally {
      setAuthorizingInitialSessions(false);
    }
  }

  // Verifica el código del aprobador — mismo endpoint que
  // handleVerifySessionChange en DelegatedAppointmentModal.
  async function handleVerifyInitialSessionsCode() {
    if (!pendingInitialRequestId || !verifyInitialCodeInput.trim()) {
      setInitialSessionsError('Ingresa el código que te dictaron.');
      return;
    }
    setVerifyingInitialCode(true);
    setInitialSessionsError(null);
    try {
      const res = await apiFetch('/api/session-changes/verify', {
        method: 'POST',
        body: JSON.stringify({ requestId: pendingInitialRequestId, code: verifyInitialCodeInput.trim() }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      setInitialSessionsSuccessMsg('Sesiones autorizadas.');
      setPendingInitialRequestId(null);
    } catch (err: any) {
      setInitialSessionsError(`Error al verificar el código: ${err.message}`);
    } finally {
      setVerifyingInitialCode(false);
    }
  }

  if (!isOpen) return null;

  // Paciente ya creado, pausado en el paso de autorización del cupo inicial
  // — reemplaza TODO el formulario de pestañas por este paso único, mismo
  // patrón visual que authorizeControls en DelegatedAppointmentModal.
  if (postCreatePatient) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-4 backdrop-blur-xs sm:p-6"
        onClick={(e) => { if (e.target === e.currentTarget) finalizePostCreate(); }}
      >
        <div className="relative my-auto flex max-h-[92vh] w-full max-w-md flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-charcoal-900">Paciente creado</h2>
              <p className="mt-0.5 text-sm text-slate-500">
                {postCreatePatient.firstName} {postCreatePatient.lastName} — autoriza el cupo inicial de sesiones, o hazlo después desde "Agendar cita".
              </p>
            </div>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto px-6 py-5">
            {checkingSelfAuthorize ? (
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Verificando permisos…
              </div>
            ) : !canAttemptInitialSessions ? (
              <div className="rounded-lg border border-slate-200 bg-slate-100 p-2.5 text-[11px] leading-relaxed text-slate-500">
                No puedes agregar sesiones — contacta al centro administrativo.
              </div>
            ) : initialSessionsSuccessMsg && !pendingInitialRequestId ? (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700">{initialSessionsSuccessMsg}</p>
            ) : pendingInitialRequestId ? (
              <div className="space-y-1.5 rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                <p className="text-[11px] font-semibold text-indigo-700">
                  Código enviado{pendingInitialExpiresInMinutes ? ` — vence en ${pendingInitialExpiresInMinutes} min` : ''}. Pídele el código a quien lo recibió.
                </p>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text" inputMode="numeric" maxLength={6} value={verifyInitialCodeInput}
                    onChange={(e) => setVerifyInitialCodeInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="Código de 6 dígitos"
                    className="min-w-0 flex-1 rounded-lg border border-indigo-300 p-2 text-xs font-mono tracking-widest outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleVerifyInitialSessionsCode}
                    disabled={verifyingInitialCode}
                    className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-2 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {verifyingInitialCode ? '...' : 'Confirmar'}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => { setPendingInitialRequestId(null); setPendingInitialExpiresInMinutes(null); setVerifyInitialCodeInput(''); }}
                  className="text-[10px] font-semibold text-slate-500 hover:text-slate-700"
                >
                  Cancelar y pedir un código nuevo
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  {initialSessionsLibres ? (
                    <div className="flex-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-sm font-semibold text-emerald-700">Libres (sin tope)</div>
                  ) : (
                    <input
                      type="number" min={1} value={initialSessionsCount}
                      onChange={(e) => setInitialSessionsCount(e.target.value)}
                      placeholder="Ej. 3"
                      className={INPUT_CLASS}
                    />
                  )}
                  <button
                    type="button"
                    onClick={handleApplyInitialSessions}
                    disabled={authorizingInitialSessions}
                    className="shrink-0 rounded-lg bg-indigo-600 px-3 py-2.5 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {authorizingInitialSessions ? '...' : postCreateIsSelfAuthorize ? 'Autorizar sesiones' : 'Solicitar código'}
                  </button>
                </div>
                <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-500">
                  <input
                    type="checkbox" checked={initialSessionsLibres}
                    onChange={(e) => { setInitialSessionsLibres(e.target.checked); if (e.target.checked) setInitialSessionsCount(''); }}
                  />
                  Libres (sin tope)
                </label>
                {postCreateIsSelfAuthorize ? (
                  <p className="text-[10px] text-emerald-600">Se aplica directo — tienes el permiso de autoautorizar sesiones de tus propios pacientes.</p>
                ) : (
                  <>
                    <select
                      value={initialApproverId}
                      onChange={(e) => setInitialApproverId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white p-2 text-[11px] outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">¿A quién le llega el código?</option>
                      {initialApprovers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                    {initialApprovers.length === 0 && (
                      <p className="text-[10px] text-amber-600">Nadie en tu equipo tiene el permiso de aprobador todavía — actívalo desde Equipo y Accesos.</p>
                    )}
                  </>
                )}
              </div>
            )}
            {initialSessionsError && (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{initialSessionsError}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-3 border-t border-slate-100 px-6 py-4">
            <button
              type="button"
              onClick={finalizePostCreate}
              className="rounded-lg px-4 py-2.5 text-sm font-semibold text-slate-500 transition-colors hover:text-charcoal-900 cursor-pointer"
            >
              {initialSessionsSuccessMsg && !pendingInitialRequestId ? 'Listo' : 'Omitir por ahora'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const age = calculateAge(birthDate);

  // "Fechas y seguimiento" solo aplica en modo edición — en creación las
  // fechas se autocompletan solas y no hay sesiones todavía que mostrar
  // (decisión 2026-12-30). "Contacto de emergencia" ya no es una pestaña
  // propia, ver dentro de "Datos personales".
  const TABS: { key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { key: 'personal', label: 'Datos personales', icon: User },
    { key: 'salud', label: 'Salud y residencia', icon: Stethoscope },
    { key: 'convenio', label: 'Convenio y atención', icon: Building2 },
    ...(isEditMode ? [{ key: 'fechas' as const, label: 'Fechas y seguimiento', icon: CalendarClock }] : []),
  ];
  const activeTabIndex = Math.max(0, TABS.findIndex((t) => t.key === activeTab));
  const activeTabInfo = TABS[activeTabIndex];
  const isLastTab = activeTabIndex === TABS.length - 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-4 backdrop-blur-xs sm:p-6"
      onClick={(e) => { if (e.target === e.currentTarget && !submitting) handleClose(); }}
    >
      {/* Alto fijo (no max-height) — decisión 2026-12-30: con solo un tope
          máximo, el modal se encogía o crecía según cuánto contenido tuviera
          CADA sección, y saltaba de tamaño al cambiar entre pestañas. Con
          alto fijo, el que cambia es el scroll interno de la columna de
          contenido, no el modal entero. */}
      <div className="relative my-auto flex h-[min(92vh,46rem)] w-full max-w-4xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-charcoal-900">
              {isEditMode ? 'Editar paciente' : 'Crear nuevo paciente'}
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {isEditMode
                ? `Actualiza los datos de ${patient?.firstName} ${patient?.lastName}.`
                : 'Los datos se precargarán en su valoración individual.'}
            </p>
          </div>
          <button
            onClick={handleClose}
            aria-label="Cerrar"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-charcoal-900 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {/* ── Barra lateral de secciones — reemplaza las pestañas tipo
                píldora (decisión 2026-12-30, mismo diseño para crear y editar).
                Cambiar de sección conserva los datos de las demás: no es un
                wizard lineal, "Guardar" siempre está disponible. ──────────── */}
            <div className="hidden w-60 shrink-0 flex-col overflow-y-auto border-r border-slate-100 bg-slate-50/60 p-3 sm:flex">
              <p className="mb-2 px-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">Secciones de la ficha</p>
              <div className="flex flex-col gap-1">
                {TABS.map(({ key, label }, idx) => {
                  const isActive = activeTab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setActiveTab(key)}
                      className={`flex items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-colors cursor-pointer ${
                        isActive ? 'border border-toast-200 bg-toast-50' : 'border border-transparent hover:bg-white'
                      }`}
                    >
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                          isActive ? 'bg-toast-500 text-white' : 'bg-slate-200 text-slate-500'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span>
                        <span className={`block text-sm font-semibold ${isActive ? 'text-charcoal-900' : 'text-slate-600'}`}>{label}</span>
                        {isActive && <span className="block text-[10.5px] font-semibold text-toast-500">En edición</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 flex items-start gap-1.5 px-2 text-[10.5px] leading-snug text-slate-400">
                <Info className="mt-px h-3 w-3 shrink-0" />
                Al cambiar de sección se conservan los datos.
              </p>
            </div>

            {/* Pestañas tipo píldora — fallback para pantallas angostas donde la barra lateral se oculta */}
            <div className="flex shrink-0 flex-wrap gap-2 border-b border-slate-100 px-6 py-3 sm:hidden">
              {TABS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    activeTab === key
                      ? 'bg-charcoal-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-500 hover:border-toast-300 hover:text-charcoal-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div className="flex min-h-0 flex-1 flex-col">
              <div className="hidden shrink-0 items-center justify-between border-b border-slate-100 px-6 py-3 sm:flex">
                <h3 className="text-sm font-bold text-charcoal-900">{activeTabInfo?.label}</h3>
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Sección {activeTabIndex + 1} de {TABS.length}
                </span>
              </div>
              <div className="flex-1 overflow-y-auto px-6 py-5">

            {/* ── Pestaña: Datos personales ───────────────────────────────── */}
            {activeTab === 'personal' && (
              <div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="patient-firstName" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Nombres<RequiredBadge />
                  </label>
                  <input
                    id="patient-firstName"
                    name="patient-firstName"
                    autoComplete="off"
                    value={firstName}
                    onChange={(e) => setFirstName(onlyLetters(e.target.value))}
                    placeholder="Ej. Juan"
                    autoFocus
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="patient-lastName" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Apellidos<RequiredBadge />
                  </label>
                  <input
                    id="patient-lastName"
                    name="patient-lastName"
                    autoComplete="off"
                    value={lastName}
                    onChange={(e) => setLastName(onlyLetters(e.target.value))}
                    placeholder="Ej. Pérez"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <FieldLabel required>Documento</FieldLabel>
                  <div className="flex gap-2">
                    <select
                      value={documentType}
                      onChange={(e) => setDocumentType(e.target.value)}
                      className="w-20 shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2 py-2.5 text-sm text-charcoal-900 outline-none transition-colors focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20"
                    >
                      {DOCUMENT_TYPE_OPTIONS.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                    </select>
                    <input
                      value={documentId}
                      onChange={(e) => { setDocumentId(onlyDigits(e.target.value, 10)); setDuplicatePatient(null); }}
                      placeholder="Ej. 1024556778"
                      inputMode="numeric"
                      maxLength={10}
                      className="w-full min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20"
                    />
                  </div>
                </div>
                <div>
                  <FieldLabel>Fecha de nacimiento</FieldLabel>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      value={birthDate}
                      onChange={(e) => setBirthDate(e.target.value)}
                      max={new Date().toISOString().slice(0, 10)}
                      className={`${INPUT_CLASS} flex-1`}
                    />
                    {age !== null && (
                      <span className="flex shrink-0 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs text-slate-500">
                        {age} años
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <FieldLabel>Sexo biológico</FieldLabel>
                  <select value={sexoBiologico} onChange={(e) => setSexoBiologico(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {SEXO_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <FieldLabel>Género</FieldLabel>
                  <select value={genero} onChange={(e) => setGenero(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {GENERO_OPTIONS.map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
                <div>
                  <FieldLabel>Estado civil</FieldLabel>
                  <select value={estadoCivil} onChange={(e) => setEstadoCivil(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {ESTADO_CIVIL_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div />
                <div>
                  <FieldLabel>Lugar de nacimiento — Departamento</FieldLabel>
                  <select
                    value={departamentoNacimiento}
                    onChange={(e) => { setDepartamentoNacimiento(e.target.value); setCiudadNacimiento(''); }}
                    className={SELECT_CLASS}
                  >
                    <option value="">Sin especificar</option>
                    {DEPARTAMENTOS_ORDENADOS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <FieldLabel>Lugar de nacimiento — Ciudad / Municipio</FieldLabel>
                  <select
                    value={ciudadNacimiento}
                    onChange={(e) => setCiudadNacimiento(e.target.value)}
                    disabled={!departamentoNacimiento}
                    className={`${SELECT_CLASS} disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <option value="">{departamentoNacimiento ? 'Sin especificar' : 'Seleccione primero el departamento'}</option>
                    {(departamentoNacimiento ? (COLOMBIA_DEPARTAMENTOS[departamentoNacimiento] ?? []) : []).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="patient-phone" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Teléfono</label>
                  <input
                    id="patient-phone"
                    name="patient-phone"
                    autoComplete="off"
                    value={phone}
                    onChange={(e) => setPhone(onlyDigits(e.target.value, 10))}
                    placeholder="Ej. 3132220587"
                    inputMode="numeric"
                    maxLength={10}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor="patient-phone-2" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Teléfono alternativo</label>
                  <input
                    id="patient-phone-2"
                    name="patient-phone-2"
                    autoComplete="off"
                    value={phoneAlternativo}
                    onChange={(e) => setPhoneAlternativo(onlyDigits(e.target.value, 10))}
                    placeholder="Ej. 3132220587 — opcional"
                    inputMode="numeric"
                    maxLength={10}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <FieldLabel>Correo electrónico</FieldLabel>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="juan@correo.com"
                    className={INPUT_CLASS}
                  />
                </div>
                {!isEditMode && (
                  <div className="sm:col-span-2">
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={includeAppAccess}
                        onChange={(e) => setIncludeAppAccess(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-toast-500 focus:ring-toast-500/30"
                      />
                      <span className="text-sm text-charcoal-900">
                        <span className="font-medium">Incluir Acceso a la App</span>
                        <span className="block text-xs text-slate-500">
                          Al guardar, se le envía al paciente (correo o WhatsApp) el enlace de invitación con su código, para que registre su contraseña en el primer inicio de sesión.
                        </span>
                      </span>
                    </label>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {isEditMode ? 'Estado' : <>Estado de contacto<RequiredBadge /></>}
                  </label>
                  {isEditMode && userRole === 'ESPECIALISTA_B2B' ? (
                    <span
                      title="Cambiar el estado del paciente es una acción exclusiva del área administrativa."
                      className="flex min-h-[42px] w-full items-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900"
                    >
                      {PATIENT_STATUS_LABELS[status] || status}
                    </span>
                  ) : (
                    <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${SELECT_CLASS} sm:max-w-xs`}>
                      {(isEditMode ? ALL_STATUS_OPTIONS : INITIAL_CONTACT_STATUS_OPTIONS).map((s) => (
                        <option key={s} value={s}>{PATIENT_STATUS_LABELS[s]}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {/* ── Contacto de emergencia — fusionado aquí (decisión 2026-12-30),
                  ya no es una pestaña aparte ──────────────────────────────── */}
              <div className="mt-6 border-t border-slate-100 pt-5">
                <div className="mb-3 flex items-center gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {isEditMode ? 'Contacto de emergencia' : 'Contacto de emergencia (opcional)'}
                  </p>
                  {isEditMode && loadingEmergencyContact && (
                    <Loader2 className="h-3 w-3 animate-spin text-slate-400" />
                  )}
                  {isEditMode && emergencyContactLocked && (
                    <span className="inline-flex items-center rounded-full bg-slate-100 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-slate-500">
                      Bloqueado
                    </span>
                  )}
                </div>
                {isEditMode && emergencyContactLocked && (
                  <p className="mb-3 text-xs text-slate-400">
                    La Valoración Individual de este paciente ya fue firmada — el contacto de emergencia no se puede editar aquí. Corrígelo desde una nueva valoración.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ec-nombres" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Nombres</label>
                    <input
                      id="ec-nombres"
                      name="ec-nombres"
                      autoComplete="off"
                      value={emergencyContactNombres}
                      onChange={(e) => setEmergencyContactNombres(onlyLetters(e.target.value))}
                      placeholder="Ej. María"
                      disabled={emergencyContactLocked}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label htmlFor="ec-apellidos" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Apellidos</label>
                    <input
                      id="ec-apellidos"
                      name="ec-apellidos"
                      autoComplete="off"
                      value={emergencyContactApellidos}
                      onChange={(e) => setEmergencyContactApellidos(onlyLetters(e.target.value))}
                      placeholder="Ej. Pérez"
                      disabled={emergencyContactLocked}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label htmlFor="ec-telefono" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Teléfono</label>
                    <input
                      id="ec-telefono"
                      name="ec-telefono"
                      autoComplete="off"
                      value={emergencyContactTelefono}
                      onChange={(e) => setEmergencyContactTelefono(onlyDigits(e.target.value, 10))}
                      placeholder="Ej. 3132220587"
                      inputMode="numeric"
                      maxLength={10}
                      disabled={emergencyContactLocked}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label htmlFor="ec-parentesco" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Parentesco</label>
                    <select
                      id="ec-parentesco"
                      name="ec-parentesco"
                      value={emergencyContactParentesco}
                      onChange={(e) => setEmergencyContactParentesco(e.target.value)}
                      disabled={emergencyContactLocked}
                      className="w-full appearance-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors focus:border-toast-400 focus:bg-white focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <option value="">Selecciona</option>
                      {PARENTESCO_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </div>
                </div>

                <div className="mt-6 border-t border-slate-100 pt-5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-charcoal-900">
                    <input
                      type="checkbox"
                      checked={requiereRepresentanteLegal}
                      onChange={(e) => setRequiereRepresentanteLegal(e.target.checked)}
                      disabled={emergencyContactLocked}
                    />
                    El paciente requiere representante legal (ej. menor de edad)
                  </label>

                  {requiereRepresentanteLegal && (
                    <div className="mt-4 space-y-4 rounded-lg bg-slate-50 p-4">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-500">
                        <input
                          type="checkbox"
                          checked={legalRepSameAsEmergency}
                          onChange={(e) => setLegalRepSameAsEmergency(e.target.checked)}
                          disabled={emergencyContactLocked}
                        />
                        Es la misma persona del contacto de emergencia
                      </label>

                      {!legalRepSameAsEmergency && (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <label htmlFor="lr-nombres" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Nombres</label>
                            <input
                              id="lr-nombres"
                              name="lr-nombres"
                              autoComplete="off"
                              value={legalRep1Nombres}
                              onChange={(e) => setLegalRep1Nombres(onlyLetters(e.target.value))}
                              placeholder="Ej. Carlos"
                              disabled={emergencyContactLocked}
                              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label htmlFor="lr-apellidos" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Apellidos</label>
                            <input
                              id="lr-apellidos"
                              name="lr-apellidos"
                              autoComplete="off"
                              value={legalRep1Apellidos}
                              onChange={(e) => setLegalRep1Apellidos(onlyLetters(e.target.value))}
                              placeholder="Ej. Gómez"
                              disabled={emergencyContactLocked}
                              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label htmlFor="lr-telefono" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Teléfono</label>
                            <input
                              id="lr-telefono"
                              name="lr-telefono"
                              autoComplete="off"
                              value={legalRep1Telefono}
                              onChange={(e) => setLegalRep1Telefono(onlyDigits(e.target.value, 10))}
                              placeholder="Ej. 3132220587"
                              inputMode="numeric"
                              maxLength={10}
                              disabled={emergencyContactLocked}
                              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label htmlFor="lr-parentesco" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Parentesco</label>
                            <select
                              id="lr-parentesco"
                              name="lr-parentesco"
                              value={legalRep1Parentesco}
                              onChange={(e) => setLegalRep1Parentesco(e.target.value)}
                              disabled={emergencyContactLocked}
                              className="w-full appearance-none rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <option value="">Selecciona</option>
                              {PARENTESCO_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                            </select>
                          </div>
                        </div>
                      )}

                      <div>
                        <label htmlFor="lr-correo" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">Correo del representante legal (opcional)</label>
                        <input
                          id="lr-correo"
                          name="lr-correo"
                          type="email"
                          autoComplete="off"
                          value={legalRep1Correo}
                          onChange={(e) => setLegalRep1Correo(e.target.value)}
                          placeholder="carlos@correo.com"
                          disabled={emergencyContactLocked}
                          className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-charcoal-900 outline-none transition-colors placeholder:text-slate-400 focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
              </div>
            )}

            {/* ── Pestaña: Salud y residencia ─────────────────────────────── */}
            {activeTab === 'salud' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <FieldLabel>Entidad prestadora de servicios de salud (EPS)</FieldLabel>
                  <EpsPicker codigo={epsCodigo} nombre={epsNombre} onChange={(c, n) => { setEpsCodigo(c); setEpsNombre(n); }} />
                </div>
                <div>
                  <FieldLabel>Régimen de salud</FieldLabel>
                  <select value={regimenSalud} onChange={(e) => setRegimenSalud(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {REGIMEN_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                <div>
                  <FieldLabel>Estrato</FieldLabel>
                  <select value={estrato} onChange={(e) => setEstrato(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {ESTRATO_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <FieldLabel>Dirección de residencia</FieldLabel>
                  <input
                    value={direccionResidencia}
                    onChange={(e) => setDireccionResidencia(e.target.value)}
                    placeholder="Ej. Calle 10 # 5-23"
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <FieldLabel>Residencia — Departamento</FieldLabel>
                  <select
                    value={departamentoResidencia}
                    onChange={(e) => { setDepartamentoResidencia(e.target.value); setCiudadResidencia(''); }}
                    className={SELECT_CLASS}
                  >
                    <option value="">Sin especificar</option>
                    {DEPARTAMENTOS_ORDENADOS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <FieldLabel>Residencia — Ciudad / Municipio</FieldLabel>
                  <select
                    value={ciudadResidencia}
                    onChange={(e) => setCiudadResidencia(e.target.value)}
                    disabled={!departamentoResidencia}
                    className={`${SELECT_CLASS} disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <option value="">{departamentoResidencia ? 'Sin especificar' : 'Seleccione primero el departamento'}</option>
                    {(departamentoResidencia ? (COLOMBIA_DEPARTAMENTOS[departamentoResidencia] ?? []) : []).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <FieldLabel>Barrio</FieldLabel>
                  <input
                    value={barrio}
                    onChange={(e) => setBarrio(e.target.value)}
                    placeholder="Ej. El Poblado"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>
            )}

            {/* ── Pestaña: Convenio y atención ─────────────────────────────── */}
            {activeTab === 'convenio' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <FieldLabel required>Convenio / Cliente corporativo</FieldLabel>
                    {canCreateCompany && !isCreatingCompany && (
                      <button
                        type="button"
                        onClick={() => { setIsCreatingCompany(true); setCompanyCreateError(null); }}
                        className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-toast-500 transition-colors hover:text-toast-600 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> Crear nuevo convenio
                      </button>
                    )}
                  </div>

                  {isCreatingCompany ? (
                    <div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={newCompanyName}
                          onChange={(e) => setNewCompanyName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateCompany(); } }}
                          placeholder="Nombre del convenio / cliente corporativo..."
                          className={INPUT_CLASS}
                        />
                        <button
                          type="button"
                          onClick={handleCreateCompany}
                          disabled={savingCompany || !newCompanyName.trim()}
                          className="shrink-0 rounded-lg bg-charcoal-900 px-3 py-2.5 text-xs font-bold text-white transition-colors hover:bg-charcoal-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          {savingCompany ? '...' : 'Guardar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setIsCreatingCompany(false); setNewCompanyName(''); setCompanyCreateError(null); }}
                          disabled={savingCompany}
                          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      {companyCreateError && (
                        <p className="mt-1.5 text-xs font-medium text-rose-600">{companyCreateError}</p>
                      )}
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        Solo el nombre — tarifas, tipos de convenio y datos de contacto se completan después desde "Convenios".
                      </p>
                    </div>
                  ) : (
                    <select
                      value={companyId}
                      onChange={(e) => requestCompanyChange(e.target.value)}
                      disabled={loadingCompanies}
                      className={SELECT_CLASS}
                    >
                      <option value="">Selecciona un convenio / cliente corporativo</option>
                      {companies.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                </div>
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <FieldLabel>Tipo de convenio</FieldLabel>
                    {companyId && !isCreatingAgreementType && (
                      <button
                        type="button"
                        onClick={() => { setIsCreatingAgreementType(true); setAgreementTypeCreateError(null); }}
                        className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-toast-500 transition-colors hover:text-toast-600 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> Crear nuevo tipo
                      </button>
                    )}
                  </div>

                  {isCreatingAgreementType ? (
                    <div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={newAgreementTypeName}
                          onChange={(e) => setNewAgreementTypeName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateAgreementType(); } }}
                          placeholder="Nombre del tipo de convenio..."
                          className={INPUT_CLASS}
                        />
                        <button
                          type="button"
                          onClick={handleCreateAgreementType}
                          disabled={savingAgreementType || !newAgreementTypeName.trim()}
                          className="shrink-0 rounded-lg bg-charcoal-900 px-3 py-2.5 text-xs font-bold text-white transition-colors hover:bg-charcoal-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          {savingAgreementType ? '...' : 'Guardar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setIsCreatingAgreementType(false); setNewAgreementTypeName(''); setAgreementTypeCreateError(null); }}
                          disabled={savingAgreementType}
                          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      {agreementTypeCreateError && (
                        <p className="mt-1.5 text-xs font-medium text-rose-600">{agreementTypeCreateError}</p>
                      )}
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        Queda asociado a "{companies.find((c) => c.id === companyId)?.name}" — otros convenios no lo verán.
                      </p>
                    </div>
                  ) : (
                    <select
                      value={agreementType}
                      onChange={(e) => setAgreementType(e.target.value)}
                      disabled={!companyId}
                      title={!companyId ? 'Elige primero un convenio / cliente corporativo.' : undefined}
                      className={`${SELECT_CLASS} disabled:cursor-not-allowed disabled:opacity-60`}
                    >
                      <option value="">Sin especificar</option>
                      {agreementTypes.map((t) => (
                        <option key={t.id} value={t.name}>{t.name}</option>
                      ))}
                    </select>
                  )}
                </div>
                <div>
                  <FieldLabel>Especialidad</FieldLabel>
                  <select value={specialtyId} onChange={(e) => setSpecialtyId(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {specialties.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <FieldLabel>Relación</FieldLabel>
                    {!isCreatingRelationType && (
                      <button
                        type="button"
                        onClick={() => { setIsCreatingRelationType(true); setRelationTypeCreateError(null); }}
                        className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-toast-500 transition-colors hover:text-toast-600 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> Crear nuevo tipo
                      </button>
                    )}
                  </div>

                  {isCreatingRelationType ? (
                    <div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={newRelationTypeName}
                          onChange={(e) => setNewRelationTypeName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateRelationType(); } }}
                          placeholder="Nombre de la relación..."
                          className={INPUT_CLASS}
                        />
                        <button
                          type="button"
                          onClick={handleCreateRelationType}
                          disabled={savingRelationType || !newRelationTypeName.trim()}
                          className="shrink-0 rounded-lg bg-charcoal-900 px-3 py-2.5 text-xs font-bold text-white transition-colors hover:bg-charcoal-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          {savingRelationType ? '...' : 'Guardar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setIsCreatingRelationType(false); setNewRelationTypeName(''); setRelationTypeCreateError(null); }}
                          disabled={savingRelationType}
                          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      {relationTypeCreateError && (
                        <p className="mt-1.5 text-xs font-medium text-rose-600">{relationTypeCreateError}</p>
                      )}
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        Queda disponible para cualquier paciente de este tenant, no solo este convenio.
                      </p>
                    </div>
                  ) : (
                    <select value={relacion} onChange={(e) => setRelacion(e.target.value)} className={SELECT_CLASS}>
                      <option value="">Sin especificar</option>
                      {relationTypes.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
                    </select>
                  )}
                </div>
                <div>
                  <FieldLabel>Tipo de atención</FieldLabel>
                  <select value={tipoAtencion} onChange={(e) => setTipoAtencion(e.target.value)} className={SELECT_CLASS}>
                    <option value="">Sin especificar</option>
                    {TIPO_ATENCION_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={isConsultaExterna}
                      onChange={(e) => setIsConsultaExterna(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-toast-500 focus:ring-toast-400"
                    />
                    <span>
                      <span className="block text-xs font-bold text-charcoal-900">¿Consulta externa?</span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">
                        El convenio y la relación de arriba se mantienen sin cambios — solo marca que este
                        episodio llegó por Consulta Externa en vez del canal corporativo, para mantener el
                        costo que se le venía manejando y agregar el indicativo &quot;(CE)&quot; a la historia clínica.
                      </span>
                    </span>
                  </label>
                </div>
                {!isEditMode && (
                  <div className="sm:col-span-2">
                    <FieldLabel>Número de historia clínica</FieldLabel>
                    <div className={`flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 ${!companyId ? 'opacity-60' : ''}`}>
                      <span className="shrink-0 font-mono text-sm font-semibold text-slate-500">
                        {recordNumberPreview?.initials || '--'}-
                      </span>
                      <input
                        type="text"
                        inputMode="numeric"
                        disabled={!companyId}
                        value={recordSequence}
                        onChange={(e) => setRecordSequence(onlyDigits(e.target.value, 6))}
                        placeholder={loadingRecordNumberPreview ? '…' : recordNumberPreview ? String(recordNumberPreview.seq).padStart(2, '0') : '--'}
                        className="w-16 shrink-0 border-0 bg-transparent p-0 text-center font-mono text-sm font-semibold text-charcoal-900 outline-none placeholder:text-slate-300 disabled:cursor-not-allowed"
                      />
                      <span className="shrink-0 font-mono text-sm font-semibold text-slate-500">
                        -{recordNumberPreview?.shortCode || '--'}{recordNumberPreview?.suffix || ''}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      {companyId
                        ? `Déjalo vacío para asignar el siguiente automático (${loadingRecordNumberPreview ? '…' : recordNumberPreview ? String(recordNumberPreview.seq).padStart(2, '0') : '--'}), o escribe el consecutivo de la historia física mientras se pone al día el archivo.`
                        : 'Elige primero un convenio para ver el número sugerido.'}
                    </p>
                  </div>
                )}
                {isEditMode && canCorrectRecordNumber && (
                  <div className="sm:col-span-2">
                    <FieldLabel>Número de historia clínica</FieldLabel>
                    {!correctingRecordNumber ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                        <span className="font-mono text-sm font-semibold text-charcoal-900">{patient?.recordNumber || '—'}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const m = /-(\d+)-/.exec(patient?.recordNumber || '');
                            setRecordSequence(m ? String(Number(m[1])) : '');
                            setCorrectingRecordNumber(true);
                          }}
                          className="shrink-0 text-xs font-semibold text-toast-500 hover:underline cursor-pointer"
                        >
                          Corregir
                        </button>
                      </div>
                    ) : (
                      <div>
                        <div className="flex items-center gap-1.5 rounded-lg border border-toast-200 bg-toast-50 px-3 py-2.5">
                          <span className="shrink-0 font-mono text-sm font-semibold text-slate-500">
                            {recordNumberPreview?.initials || '--'}-
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            autoFocus
                            value={recordSequence}
                            onChange={(e) => setRecordSequence(onlyDigits(e.target.value, 6))}
                            placeholder={loadingRecordNumberPreview ? '…' : '--'}
                            className="w-16 shrink-0 border-0 bg-transparent p-0 text-center font-mono text-sm font-semibold text-charcoal-900 outline-none placeholder:text-slate-300"
                          />
                          <span className="shrink-0 font-mono text-sm font-semibold text-slate-500">
                            -{recordNumberPreview?.shortCode || '--'}{recordNumberPreview?.suffix || ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => { setCorrectingRecordNumber(false); setRecordSequence(''); }}
                            className="ml-auto shrink-0 text-xs font-semibold text-slate-400 transition-colors hover:text-slate-600 cursor-pointer"
                          >
                            Deshacer
                          </button>
                        </div>
                        <p className="mt-1.5 text-[11px] text-slate-400">
                          Esto corrige directamente la historia clínica ya registrada — úsalo solo para arreglar un error de digitación, no para renumerar por rutina.
                        </p>
                      </div>
                    )}
                  </div>
                )}
                <div className="sm:col-span-2">
                  <FieldLabel>Psicólogo asignado</FieldLabel>
                  <select
                    value={psychologistId}
                    onChange={(e) => setPsychologistId(e.target.value)}
                    disabled={loadingSpecialists}
                    className={SELECT_CLASS}
                  >
                    <option value="">Sin asignar (se define después)</option>
                    {specialists.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10.5px] text-slate-400">Opcional — si no lo eliges ahora, se asignará automáticamente al agendar la primera cita.</p>
                </div>
                {!isEditMode && canAttemptInitialSessions && (
                  <div className="sm:col-span-2">
                    <FieldLabel>Sesiones iniciales (opcional)</FieldLabel>
                    <div className="flex items-center gap-2">
                      {initialSessionsLibres ? (
                        <div className="flex-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-sm font-semibold text-emerald-700">Libres (sin tope)</div>
                      ) : (
                        <input
                          type="number" min={1}
                          value={initialSessionsCount}
                          onChange={(e) => setInitialSessionsCount(e.target.value)}
                          placeholder="Ej. 3"
                          disabled={!companyId}
                          className={`${INPUT_CLASS} disabled:cursor-not-allowed disabled:opacity-60`}
                        />
                      )}
                      <label className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-slate-500">
                        <input
                          type="checkbox" checked={initialSessionsLibres}
                          onChange={(e) => { setInitialSessionsLibres(e.target.checked); if (e.target.checked) setInitialSessionsCount(''); }}
                          disabled={!companyId}
                        />
                        Libres
                      </label>
                    </div>
                    <p className="mt-1 text-[10.5px] text-slate-400">
                      {companyId
                        ? 'Al guardar, se te pedirá confirmar la autorización — mismo control de dos personas que al agendar (o aplicación directa si tienes el permiso de autoautorizar). Déjalo vacío para autorizarlo después desde "Agendar cita".'
                        : 'Elige primero un convenio para poder autorizar sesiones.'}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* ── Pestaña: Fechas y seguimiento ────────────────────────────── */}
            {activeTab === 'fechas' && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <FieldLabel>Fecha de solicitud</FieldLabel>
                    <input type="date" value={fechaSolicitud} onChange={(e) => setFechaSolicitud(e.target.value)} className={INPUT_CLASS} />
                  </div>
                  <div>
                    <FieldLabel>Fecha de agendamiento</FieldLabel>
                    <input type="date" value={fechaAgendamiento} onChange={(e) => setFechaAgendamiento(e.target.value)} className={INPUT_CLASS} />
                    <p className="mt-1 text-[10.5px] text-slate-400">Se completa sola con la primera cita agendada.</p>
                  </div>
                  <div>
                    <FieldLabel>Fecha de finalización</FieldLabel>
                    <input type="date" value={fechaFinalizacion} onChange={(e) => setFechaFinalizacion(e.target.value)} className={INPUT_CLASS} />
                    <p className="mt-1 text-[10.5px] text-slate-400">Se completa sola al cerrar el proceso.</p>
                  </div>
                </div>

                {isEditMode && (sessionStats || loadingSessionStats) && (
                  <div className="border-t border-slate-100 pt-4">
                    <div className="mb-3 flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-toast-50 text-toast-500">
                        <BarChart3 className="h-3.5 w-3.5" />
                      </span>
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Seguimiento de sesiones</p>
                      {loadingSessionStats && <Loader2 className="h-3 w-3 animate-spin text-slate-400" />}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                      <SessionStatCard label="Aprobadas" value={sessionStats?.aprobadas ?? null} tone="neutral" />
                      <SessionStatCard label="Cumplidas" value={sessionStats?.cumplidas ?? 0} tone="success" />
                      <SessionStatCard label="Reprogramadas" value={sessionStats?.reprogramadas ?? 0} tone="warning" />
                      <SessionStatCard label="Canceladas" value={sessionStats?.canceladas ?? 0} tone="danger" />
                      <SessionStatCard label="Pendientes" value={sessionStats?.pendientes ?? 0} tone="neutral" />
                    </div>
                  </div>
                )}
              </div>
            )}

            {duplicatePatient && (
              <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
                <p className="font-semibold">
                  Ya existe un paciente con este documento: {duplicatePatient.firstName} {duplicatePatient.lastName}
                </p>
                <p className="mt-0.5 text-xs text-amber-700">
                  Estado actual: {PATIENT_STATUS_LABELS[duplicatePatient.status] || duplicatePatient.status}
                  {duplicatePatient.recordNumber ? ` · ${duplicatePatient.recordNumber}` : ''}
                </p>
                <p className="mt-1.5 text-xs text-amber-700">
                  Su historia clínica sigue intacta — no se crea un paciente nuevo. Si es la misma persona que vuelve, reactívalo en vez de duplicarlo.
                </p>
                <button
                  type="button"
                  onClick={handleReactivate}
                  disabled={reactivating}
                  className="mt-2.5 inline-flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                >
                  {reactivating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                  {reactivating ? 'Reactivando...' : 'Reactivar paciente existente'}
                </button>
              </div>
            )}

            {error && (
              <p className="mt-5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{error}</p>
            )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-6 py-4">
            <div className="hidden items-center gap-1.5 text-[10.5px] text-slate-400 sm:flex">
              <Check className="h-3.5 w-3.5 text-emerald-500" />
              Estos datos se precargan en la Valoración Individual del paciente.
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleClose}
                className="rounded-lg px-4 py-2.5 text-sm font-semibold text-slate-500 transition-colors hover:text-charcoal-900 cursor-pointer"
              >
                Cancelar
              </button>
              {!isLastTab && (
                <button
                  type="button"
                  onClick={() => setActiveTab(TABS[activeTabIndex + 1].key)}
                  className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-charcoal-900 transition-colors hover:border-toast-300 hover:bg-toast-50 cursor-pointer"
                >
                  Siguiente sección →
                </button>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-lg bg-charcoal-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-charcoal-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : isEditMode ? <Save className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
                {submitting ? 'Guardando...' : isEditMode ? 'Guardar cambios' : 'Guardar paciente'}
              </button>
            </div>
          </div>
        </form>
      </div>
      {confirmCompanyChangeValue !== null && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/40 p-4" onClick={() => setConfirmCompanyChangeValue(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="confirm-company-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start gap-3 border-b border-slate-100 px-6 py-5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-600"><Info className="h-4.5 w-4.5" /></span>
              <div>
                <h3 id="confirm-company-title" className="text-base font-bold text-charcoal-900">¿Cambiar el convenio de este paciente?</h3>
                <p className="mt-0.5 text-sm text-slate-500">
                  {companies.find((c) => c.id === companyId)?.name || 'Sin convenio'} → {companies.find((c) => c.id === confirmCompanyChangeValue)?.name || '—'}
                </p>
              </div>
            </div>
            <div className="space-y-3 px-6 py-5 text-sm leading-relaxed text-slate-600">
              <p>
                Cambiar el convenio aquí <strong className="text-charcoal-900">no</strong> cierra ni traslada el lote
                de sesiones vigente — solo actualiza el convenio visible de la ficha.
              </p>
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-xs font-semibold text-slate-600">Lote vigente con {activeAuthorization?.companyName || 'el convenio actual'}</p>
                <p className="mt-0.5 font-bold text-amber-700">
                  {activeAuthorization?.sessionsAuthorized === null ? 'Sesiones libres' : `${activeAuthorization?.sessionsRemaining ?? 0} sesiones disponibles`}
                </p>
              </div>
              <p>
                Ese lote seguirá abierto con {activeAuthorization?.companyName || 'el convenio actual'} hasta que alguien
                autorice sesiones nuevas — en ese momento se <strong className="text-charcoal-900">cerrará</strong> y se
                abrirá uno nuevo con el convenio que quede guardado. Las sesiones sin usar del lote cerrado{' '}
                <strong className="text-charcoal-900">no pasan</strong> al nuevo.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">
              <button type="button" onClick={() => setConfirmCompanyChangeValue(null)} className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50 cursor-pointer">Cancelar</button>
              <button
                type="button"
                onClick={() => { setCompanyId(confirmCompanyChangeValue); setAgreementType(''); setConfirmCompanyChangeValue(null); }}
                className="rounded-lg bg-charcoal-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-charcoal-800 cursor-pointer"
              >
                Entendido, continuar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Tarjeta de solo lectura para un conteo de sesiones — value === null se
// muestra como "Libres" (lote sin tope, ver activeAuthorization.sessionsAuthorized).
const SESSION_STAT_TONES: Record<string, string> = {
  neutral: 'border-slate-200 bg-slate-50 text-charcoal-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-700',
  danger: 'border-rose-200 bg-rose-50 text-rose-700',
};
function SessionStatCard({ label, value, tone }: { label: string; value: number | null; tone: keyof typeof SESSION_STAT_TONES }) {
  return (
    <div className={`rounded-lg border px-2.5 py-2 text-center ${SESSION_STAT_TONES[tone]}`}>
      <p className="text-lg font-bold leading-tight">{value === null ? 'Libres' : value}</p>
      <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide opacity-70">{label}</p>
    </div>
  );
}
