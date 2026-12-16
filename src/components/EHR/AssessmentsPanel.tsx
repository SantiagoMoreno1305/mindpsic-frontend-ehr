/**
 * AssessmentsPanel.tsx
 *
 * Tab "Pruebas y Evaluaciones". Tres piezas:
 *   1. Catálogo de instrumentos publicados (viene de la DB, no de mockData).
 *   2. Asignación de una prueba a un paciente del tenant, filtrable por convenio.
 *   3. Listado de aplicaciones: pendientes por resolver y ya calificadas.
 *
 * El catálogo se muestra COMPLETO aunque el instrumento no sea aplicable
 * digitalmente. Los de licencia propietaria (tier B) se aplican por fuera y
 * aquí solo se registra el puntaje — capar el catálogo escondería instrumentos
 * que el psicólogo sí usa en consulta.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import {
  ClipboardList, Search, X, Loader2, CheckCircle2, AlertTriangle,
  ShieldAlert, Lock, Send, Stethoscope, Clock, BookOpen, ChevronDown,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { useCompanies } from '../../hooks/useCompanies';
import AssessmentRunner from './AssessmentRunner';

interface CatalogItem {
  id: string;
  code: string;
  version: string;
  name: string;
  nameEs: string | null;
  domain: string;
  area: string;
  construct: string;
  tier: string;
  license: string;
  publisher: string | null;
  minAge: number;
  maxAge: number;
  /** "F" | "M" | null. Instrumentos que solo aplican a un sexo (la EPDS). */
  restrictedToSex?: string | null;
  durationMin: number | null;
  modality: string;
  itemCount: number;
  applicable: boolean;
}

interface AdministrationRow {
  id: string;
  status: 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'INVALID';
  assignedAt: string;
  completedAt: string | null;
  companyName: string | null;
  instrument: { code: string; name: string; version: string; tier: string; modality: string };
  patient: { id: string; firstName: string; lastName: string; recordNumber: string | null };
  ageAtTest: number | null;
  guardianAuthorizedAt: string | null;
  results: {
    scaleId: string; rawScore: number; maxTheoretical: number;
    label: string | null; isPrimary: boolean;
  }[];
  firedAlerts: { alertId: string; severity: string }[];
}

interface PatientOption {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string;
  recordNumber?: string | null;
  companyId?: string | null;
  birthDate?: string | null;
  sexoBiologico?: string | null;
  gender?: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Edad del paciente y reglas asociadas
//
// Dos reglas distintas, y conviene no confundirlas:
//   · Rango etario del instrumento — es propiedad del instrumento; fuera de él
//     no se puede aplicar, no es criterio del profesional.
//   · Minoría de edad — sí se puede aplicar EN CONSULTA; lo que exige
//     autorización del representante legal es enviarle el enlace para que
//     responda solo.
// ─────────────────────────────────────────────────────────────────────────────
const MAYORIA_DE_EDAD = 18;

function calcularEdad(birthDate?: string | null): number | null {
  if (!birthDate) return null;
  const nacimiento = new Date(birthDate);
  if (Number.isNaN(nacimiento.getTime())) return null;
  const hoy = new Date();
  let edad = hoy.getFullYear() - nacimiento.getFullYear();
  const mes = hoy.getMonth() - nacimiento.getMonth();
  if (mes < 0 || (mes === 0 && hoy.getDate() < nacimiento.getDate())) edad -= 1;
  return edad >= 0 ? edad : null;
}

type MotivoBloqueo = { bloquea: boolean; razon: string | null };

/**
 * Espejo de normalizeSex() del backend. El EHR guarda el sexo en texto libre
 * ("Femenino", "Mujer", "F"…) y aquí solo se usa para avisar antes de pulsar
 * Asignar — quien decide de verdad es el servidor.
 */
function normalizarSexo(valor?: string | null): 'F' | 'M' | null {
  if (!valor) return null;
  const v = String(valor).trim().toUpperCase();
  if (v.startsWith('MUJER') || v.startsWith('FEM') || v === 'F') return 'F';
  if (v.startsWith('HOMBRE') || v.startsWith('MASC') || v === 'M') return 'M';
  return null;
}

const SEXO_LARGO: Record<string, string> = { F: 'mujeres', M: 'hombres' };

function evaluarPaciente(
  paciente: Pick<PatientOption, 'birthDate' | 'sexoBiologico' | 'gender'>,
  instrumento: Pick<CatalogItem, 'minAge' | 'maxAge' | 'restrictedToSex'>,
): MotivoBloqueo {
  const edad = calcularEdad(paciente.birthDate);
  if (edad === null) {
    return { bloquea: true, razon: 'Sin fecha de nacimiento registrada' };
  }
  if (edad < instrumento.minAge || edad > instrumento.maxAge) {
    return {
      bloquea: true,
      razon: `${edad} años — el instrumento es para ${instrumento.minAge}-${instrumento.maxAge}`,
    };
  }
  // El criterio es el sexo biológico, no el género: la EPDS mide depresión
  // posparto, así que una persona trans en posparto SÍ debe poder recibirla.
  if (instrumento.restrictedToSex) {
    const sexo = normalizarSexo(paciente.sexoBiologico || paciente.gender);
    if (!sexo) {
      return { bloquea: true, razon: 'Sin sexo biológico registrado — la prueba lo requiere' };
    }
    if (sexo !== instrumento.restrictedToSex) {
      return {
        bloquea: true,
        razon: `El instrumento está validado solo para ${SEXO_LARGO[instrumento.restrictedToSex]}`,
      };
    }
  }
  return { bloquea: false, razon: null };
}

const STATUS_LABEL: Record<string, string> = {
  ASSIGNED: 'Asignada',
  IN_PROGRESS: 'En progreso',
  COMPLETED: 'Calificada',
  INVALID: 'Inválida',
};

const STATUS_STYLE: Record<string, string> = {
  ASSIGNED: 'bg-slate-100 text-slate-600',
  IN_PROGRESS: 'bg-amber-50 text-amber-700',
  COMPLETED: 'bg-emerald-50 text-emerald-700',
  INVALID: 'bg-red-50 text-red-700',
};

function formatDate(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('es-CO', {
    day: '2-digit', month: 'short', year: 'numeric',
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Vencimiento del enlace de autoaplicación
//
// La unidad que viaja al backend es el MINUTO. La casilla "Una semana" cubre el
// caso normal sin hacer pensar al profesional; al desmarcarla se pide el valor
// exacto, y en minutos se puede fijar un vencimiento corto para comprobar de
// verdad que el enlace caduca.
// ─────────────────────────────────────────────────────────────────────────────
const WEEK_IN_MINUTES = 7 * 24 * 60;
const MAX_MINUTES = 30 * 24 * 60;

function useLinkExpiry() {
  const [useWeek, setUseWeek] = useState(true);
  const [customMinutes, setCustomMinutes] = useState('10');

  const minutes = useWeek ? WEEK_IN_MINUTES : Number(customMinutes);
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_MINUTES;

  return { useWeek, setUseWeek, customMinutes, setCustomMinutes, minutes, valid };
}

function describeExpiry(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  const when = new Date(Date.now() + minutes * 60 * 1000);
  return when.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
}

function LinkExpiryFields({ expiry, autoFocus }: {
  expiry: ReturnType<typeof useLinkExpiry>;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={expiry.useWeek}
          onChange={(e) => expiry.setUseWeek(e.target.checked)}
          className="h-4 w-4 accent-toast-500"
        />
        <span className="font-semibold text-slate-900">Semana</span>
        <span className="text-xs text-slate-500">— el enlace vence en 7 días</span>
      </label>

      {!expiry.useWeek && (
        <label className="mt-3 block text-xs font-semibold text-slate-600">
          Vence en (minutos) <span className="text-red-600">*</span>
          <input
            autoFocus={autoFocus}
            type="number"
            min={1}
            max={MAX_MINUTES}
            value={expiry.customMinutes}
            onChange={(e) => expiry.setCustomMinutes(e.target.value)}
            className="mt-1 w-32 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-normal text-slate-900 outline-none focus:border-toast-500"
          />
        </label>
      )}

      <p className="mt-2 text-xs text-slate-400">
        {expiry.valid
          ? <>Vence el <span className="font-semibold text-slate-600">{describeExpiry(expiry.minutes)}</span>.</>
          : <span className="text-red-600">Indica un número de minutos entre 1 y {MAX_MINUTES}.</span>}
      </p>
    </div>
  );
}

type PanelTab = 'pending' | 'completed' | 'catalog';
const TAB_STORAGE_KEY = 'mind_assessments_panel_tab';
const PAGE_SIZE = 6;

function readStoredTab(): PanelTab | null | undefined {
  try {
    const v = sessionStorage.getItem(TAB_STORAGE_KEY);
    if (v === 'none') return null;
    if (v === 'pending' || v === 'completed' || v === 'catalog') return v;
  } catch { /* sin sessionStorage */ }
  return undefined;
}

// El área llega como slug sin tildes ("depresion") porque es la llave con la
// que se agrupa y se filtra; la tilde vive aquí, en lo que se muestra. Un área
// nueva que no esté en el diccionario se pinta capitalizada: aparece en el
// filtro sin tocar código, solo sin acento.
const ETIQUETA_AREA: Record<string, string> = {
  depresion: 'Depresión',
  ansiedad: 'Ansiedad',
  transdiagnostico: 'Transdiagnóstico',
  estres: 'Estrés',
  estres_laboral: 'Estrés laboral',
  agotamiento_laboral: 'Agotamiento laboral',
  resiliencia: 'Resiliencia',
  bienestar: 'Bienestar',
  calidad_de_vida: 'Calidad de vida',
  neuropsicologia: 'Neuropsicología',
  psicooncologia: 'Psicooncología',
};

function etiquetaArea(slug: string): string {
  return ETIQUETA_AREA[slug] || (slug.charAt(0).toUpperCase() + slug.slice(1));
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
        active
          ? 'border-toast-400 bg-toast-50 text-toast-500'
          : 'border-slate-200 text-slate-500 hover:border-slate-300 hover:text-slate-700'
      }`}
    >
      {children}
    </button>
  );
}

function ShowMore({ total, visible, onMore }: { total: number; visible: number; onMore: () => void }) {
  if (total <= visible) return null;
  return (
    <button
      type="button"
      onClick={onMore}
      className="w-full rounded-lg border border-dashed border-slate-300 py-2 text-xs font-semibold text-slate-500 transition-colors hover:border-toast-400 hover:text-toast-500"
    >
      Ver {Math.min(PAGE_SIZE, total - visible)} más · mostrando {visible} de {total}
    </button>
  );
}

export default function AssessmentsPanel() {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [administrations, setAdministrations] = useState<AdministrationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const [assignTarget, setAssignTarget] = useState<CatalogItem | null>(null);
  const [linkTarget, setLinkTarget] = useState<AdministrationRow | null>(null);

  // Guard de petición en curso — mismo motivo que ResearchProjectsPanel.tsx
  // (ver su comentario): sin esto, el doble montaje de efectos de StrictMode
  // en desarrollo dispara dos fetch seguidos y se ve como un "doble reload".
  const loadRequestIdRef = useRef(0);
  const load = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    setLoading(true);
    try {
      const [catalogRes, adminRes] = await Promise.all([
        apiFetch('/api/assessments/catalog'),
        apiFetch('/api/assessments/administrations'),
      ]);
      if (loadRequestIdRef.current !== requestId) return;
      if (catalogRes.ok) setCatalog((await catalogRes.json()).instruments || []);
      if (adminRes.ok) setAdministrations((await adminRes.json()).administrations || []);
    } catch (err) {
      console.error('[AssessmentsPanel] Error cargando:', err);
      toast.error('No se pudo cargar el módulo de pruebas.');
    } finally {
      if (loadRequestIdRef.current === requestId) setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Las áreas se derivan del catálogo, no se declaran: al publicar un
  // instrumento de un área nueva aparece sola en el filtro.
  const areas = useMemo(() => {
    const cuenta = new Map<string, number>();
    catalog.forEach((t) => cuenta.set(t.area, (cuenta.get(t.area) || 0) + 1));
    return [...cuenta.entries()]
      .map(([slug, n]) => ({ slug, n, label: etiquetaArea(slug) }))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  }, [catalog]);

  // Área y búsqueda se combinan: filtrar por Depresión y escribir "beck"
  // busca dentro de esa área, no en todo el catálogo.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((t) => {
      if (areaFilter !== 'all' && t.area !== areaFilter) return false;
      if (!q) return true;
      return (
        t.code.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        (t.nameEs || '').toLowerCase().includes(q) ||
        t.area.toLowerCase().includes(q) ||
        t.construct.toLowerCase().includes(q)
      );
    });
  }, [catalog, query, areaFilter]);

  const pending = administrations.filter((a) => a.status !== 'COMPLETED');
  const completed = administrations.filter((a) => a.status === 'COMPLETED');
  const inProgress = pending.filter((a) => a.status === 'IN_PROGRESS').length;
  const criticalCount = completed.filter((a) => a.firedAlerts.some((x) => x.severity === 'CRITICA')).length;

  // undefined = el usuario aún no eligió (se abre "Pendientes" si hay, si no
  // el catálogo); null = eligió ocultar todo.
  const [openTab, setOpenTab] = useState<PanelTab | null | undefined>(readStoredTab);
  const [pendingFilter, setPendingFilter] = useState<'all' | 'ASSIGNED' | 'IN_PROGRESS'>('all');
  const [completedFilter, setCompletedFilter] = useState<'all' | 'critical'>('all');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const lastTab = useRef<PanelTab>('pending');

  const activeTab: PanelTab | null = openTab === undefined
    ? (pending.length > 0 ? 'pending' : 'catalog')
    : openTab;
  // Al ocultar, el contenido sigue pintado mientras se pliega (si no, la
  // animación de cierre mostraría un recuadro vacío).
  if (activeTab) lastTab.current = activeTab;
  const shownTab = activeTab ?? lastTab.current;

  const selectTab = (tab: PanelTab) => {
    const next = activeTab === tab ? null : tab;
    setOpenTab(next);
    setVisible(PAGE_SIZE);
    try { sessionStorage.setItem(TAB_STORAGE_KEY, next ?? 'none'); } catch { /* sin sessionStorage: solo no se recuerda */ }
  };

  const q = query.trim().toLowerCase();
  const matchesAdministration = (a: AdministrationRow) =>
    !q ||
    a.instrument.code.toLowerCase().includes(q) ||
    `${a.patient.firstName} ${a.patient.lastName}`.toLowerCase().includes(q) ||
    (a.companyName || '').toLowerCase().includes(q);
  const pendingView = pending.filter((a) =>
    (pendingFilter === 'all' || a.status === pendingFilter) && matchesAdministration(a));
  const completedView = completed.filter((a) =>
    (completedFilter === 'all' || a.firedAlerts.some((x) => x.severity === 'CRITICA')) && matchesAdministration(a));

  const tabs: { id: PanelTab; label: string; count: number; hint: string; icon: typeof Clock; danger?: boolean }[] = [
    { id: 'pending', label: 'Pendientes', count: pending.length, icon: Clock,
      hint: inProgress > 0 ? `${inProgress} en progreso` : 'Por resolver' },
    { id: 'completed', label: 'Calificadas', count: completed.length, icon: CheckCircle2,
      hint: criticalCount > 0 ? `${criticalCount} con alerta crítica` : 'Con resultado', danger: criticalCount > 0 },
    { id: 'catalog', label: 'Catálogo', count: catalog.length, icon: BookOpen, hint: 'Asignar una prueba' },
  ];

  if (runnerId) {
    return (
      <AssessmentRunner
        administrationId={runnerId}
        onBack={() => { setRunnerId(null); load(); }}
        onCompleted={load}
      />
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4 text-left">
      {/* ── Menú: las tarjetas son las pestañas ─────────────────────────
          Cada una muestra su conteo y, al tocar la que ya está abierta, el
          contenido se pliega — así la pantalla no arranca con tres listas
          largas apiladas. La elección se recuerda mientras dure la pestaña. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="tablist" aria-label="Pruebas y evaluaciones">
        {tabs.map((t) => {
          const active = activeTab === t.id;
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(t.id)}
              className={`group flex items-center gap-3 rounded-xl border p-4 text-left transition-all ${
                active
                  ? 'border-toast-400 bg-toast-50 ring-2 ring-toast-500/20'
                  : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                active ? 'bg-toast-500 text-white' : 'bg-slate-100 text-slate-500'
              }`}>
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="text-2xl font-black leading-none text-slate-900">{t.count}</span>
                  <span className="text-sm font-bold text-slate-900">{t.label}</span>
                </span>
                <span className={`mt-1 block truncate text-[11px] ${t.danger ? 'font-semibold text-red-600' : 'text-slate-400'}`}>
                  {active ? 'Toca para ocultar' : t.hint}
                </span>
              </span>
              <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-300 ${active ? 'rotate-180' : ''}`} />
            </button>
          );
        })}
      </div>

      {/* ── Contenido plegable ──────────────────────────────────────── */}
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
          activeTab ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
        aria-hidden={!activeTab}
        inert={!activeTab}
      >
        <div className="overflow-hidden">
          <section className="rounded-xl border border-slate-100 bg-white p-5">
            {/* Barra de herramientas: buscador + filtros de la pestaña abierta */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {shownTab === 'pending' && (
                  <>
                    <FilterChip active={pendingFilter === 'all'} onClick={() => { setPendingFilter('all'); setVisible(PAGE_SIZE); }}>
                      Todas ({pending.length})
                    </FilterChip>
                    <FilterChip active={pendingFilter === 'ASSIGNED'} onClick={() => { setPendingFilter('ASSIGNED'); setVisible(PAGE_SIZE); }}>
                      Asignadas ({pending.length - inProgress})
                    </FilterChip>
                    <FilterChip active={pendingFilter === 'IN_PROGRESS'} onClick={() => { setPendingFilter('IN_PROGRESS'); setVisible(PAGE_SIZE); }}>
                      En progreso ({inProgress})
                    </FilterChip>
                  </>
                )}
                {shownTab === 'completed' && (
                  <>
                    <FilterChip active={completedFilter === 'all'} onClick={() => { setCompletedFilter('all'); setVisible(PAGE_SIZE); }}>
                      Todas ({completed.length})
                    </FilterChip>
                    <FilterChip active={completedFilter === 'critical'} onClick={() => { setCompletedFilter('critical'); setVisible(PAGE_SIZE); }}>
                      Alerta crítica ({criticalCount})
                    </FilterChip>
                  </>
                )}
                {shownTab === 'catalog' && (
                  <>
                    <h2 className="text-sm font-bold text-slate-900">Catálogo de Pruebas Psicotécnicas</h2>
                    {/* Con una sola área el filtro no filtra nada: no se pinta. */}
                    {areas.length > 1 && (
                      <>
                        <FilterChip
                          active={areaFilter === 'all'}
                          onClick={() => { setAreaFilter('all'); setVisible(PAGE_SIZE); }}
                        >
                          Todas ({catalog.length})
                        </FilterChip>
                        {areas.map((a) => (
                          <FilterChip
                            key={a.slug}
                            active={areaFilter === a.slug}
                            onClick={() => { setAreaFilter(a.slug); setVisible(PAGE_SIZE); }}
                          >
                            {a.label} ({a.n})
                          </FilterChip>
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => { setQuery(e.target.value); setVisible(PAGE_SIZE); }}
                  placeholder={shownTab === 'catalog' ? 'Buscar por sigla, nombre o constructo…' : 'Buscar por prueba, paciente o convenio…'}
                  className="w-72 max-w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-toast-500"
                />
              </div>
            </div>

            {/* ── Pendientes ─────────────────────────────────────────── */}
            {shownTab === 'pending' && (
              pendingView.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">
                  {pending.length === 0 ? 'No hay pruebas pendientes.' : 'Ninguna prueba pendiente coincide con el filtro.'}
                </p>
              ) : (
                <div className="space-y-2">
                  {pendingView.slice(0, visible).map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                    >
                      <button
                        onClick={() => setRunnerId(a.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-sm font-semibold text-slate-900 hover:text-toast-500">
                          {a.instrument.code} · {a.patient.firstName} {a.patient.lastName}
                        </p>
                        <p className="truncate text-xs text-slate-500">
                          Asignada {formatDate(a.assignedAt)}
                          {a.companyName && ` · ${a.companyName}`}
                        </p>
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        {a.instrument.modality === 'heteroaplicada' ? (
                          <span
                            title="Escala heteroaplicada: la puntúa el profesional en consulta"
                            className="inline-flex items-center gap-1 rounded-md bg-toast-50 px-2 py-1 text-[10px] font-bold uppercase text-toast-500"
                          >
                            <Stethoscope className="h-3 w-3" /> En consulta
                          </span>
                        ) : (
                          <button
                            onClick={() => setLinkTarget(a)}
                            title="Enviar enlace al paciente"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[10px] font-bold uppercase text-slate-600 hover:border-toast-500 hover:text-toast-500"
                          >
                            <Send className="h-3 w-3" /> Enlace
                          </button>
                        )}
                        <span className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase ${STATUS_STYLE[a.status]}`}>
                          {STATUS_LABEL[a.status]}
                        </span>
                      </div>
                    </div>
                  ))}
                  <ShowMore total={pendingView.length} visible={visible} onMore={() => setVisible((v) => v + PAGE_SIZE)} />
                </div>
              )
            )}

            {/* ── Catálogo ───────────────────────────────────────────── */}
            {shownTab === 'catalog' && (
              loading ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {Array.from({ length: 6 }, (_, i) => (
                    <div key={i} className="h-20 rounded-lg border border-slate-200 p-3">
                      <div className="h-full w-full animate-pulse rounded bg-slate-100" style={{ animationDelay: `${i * 40}ms` }} />
                    </div>
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">
                  {catalog.length === 0
                    ? 'Aún no hay instrumentos publicados. Cárgalos con scripts/seed-instruments.js.'
                    : areaFilter !== 'all' && query.trim()
                      ? `Ningún instrumento de ${etiquetaArea(areaFilter)} coincide con la búsqueda.`
                      : 'Ningún instrumento coincide con la búsqueda.'}
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {filtered.slice(0, visible).map((test) => (
                      <div key={test.id} className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 p-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900">
                            {test.code}
                            <span className="ml-2 text-xs font-normal text-slate-400">v{test.version}</span>
                          </p>
                          <p className="truncate text-xs text-slate-500">{test.nameEs || test.name}</p>
                          <p className="mt-1 text-xs text-slate-400">
                            {etiquetaArea(test.area)} · {test.itemCount} ítems · {test.minAge}-{test.maxAge} años
                            {test.durationMin && ` · ~${test.durationMin} min`}
                          </p>
                          {/* La restricción se ve en el catálogo y no solo al fallar
                              el envío: evita que el profesional abra el modal, busque
                              al paciente y recién ahí descubra que no aplica. */}
                          {test.restrictedToSex && (
                            <p className="mt-1.5 inline-flex items-center gap-1 rounded bg-toast-50 px-1.5 py-0.5 text-[10px] font-semibold text-toast-500">
                              Solo {SEXO_LARGO[test.restrictedToSex] ?? test.restrictedToSex}
                            </p>
                          )}
                          {!test.applicable && (
                            <p className="mt-1.5 inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                              <Lock className="h-3 w-3" />
                              {test.license === 'propietaria' ? 'Licencia propietaria — solo registro' : 'Solo catálogo'}
                            </p>
                          )}
                        </div>
                        <button
                          onClick={() => setAssignTarget(test)}
                          className="shrink-0 text-xs font-bold text-toast-500 hover:underline"
                        >
                          Asignar
                        </button>
                      </div>
                    ))}
                  </div>
                  <ShowMore total={filtered.length} visible={visible} onMore={() => setVisible((v) => v + PAGE_SIZE)} />
                </div>
              )
            )}

            {/* ── Calificadas ────────────────────────────────────────── */}
            {shownTab === 'completed' && (
              completedView.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-400">
                  {completed.length === 0 ? 'Aún no hay aplicaciones calificadas.' : 'Ninguna aplicación coincide con el filtro.'}
                </p>
              ) : (
                <div className="space-y-2">
                  {completedView.slice(0, visible).map((a) => {
                    // La escala principal, no la primera por orden alfabético: para
                    // el BDI-II eso mostraba la dimensión cognitiva (x/39) en lugar
                    // de la puntuación total (x/63).
                    const primary = a.results.find((r) => r.isPrimary) || a.results[0];
                    const critical = a.firedAlerts.some((x) => x.severity === 'CRITICA');
                    return (
                      <button
                        key={a.id}
                        onClick={() => setRunnerId(a.id)}
                        className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-50"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {critical
                            ? <ShieldAlert className="h-5 w-5 shrink-0 text-red-600" />
                            : <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />}
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900">
                              {a.instrument.code} · {a.patient.firstName} {a.patient.lastName}
                            </p>
                            <p className="truncate text-xs text-slate-500">
                              {formatDate(a.completedAt)}
                              {primary?.label && ` · ${primary.label}`}
                            </p>
                          </div>
                        </div>
                        {primary && (
                          <span className="shrink-0 rounded-lg bg-toast-100 px-3 py-1 text-sm font-bold text-toast-500">
                            {primary.rawScore} / {primary.maxTheoretical}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <ShowMore total={completedView.length} visible={visible} onMore={() => setVisible((v) => v + PAGE_SIZE)} />
                </div>
              )
            )}
          </section>
        </div>
      </div>

      {!activeTab && (
        <p className="py-6 text-center text-xs text-slate-400">
          Listados ocultos — toca una tarjeta para volver a verlos.
        </p>
      )}

      {linkTarget && (
        <SendLinkModal
          administration={linkTarget}
          onClose={() => setLinkTarget(null)}
          onSent={() => { setLinkTarget(null); load(); }}
        />
      )}

      {assignTarget && (
        <AssignModal
          instrument={assignTarget}
          onClose={() => setAssignTarget(null)}
          onAssigned={(administrationId, sentToPatient) => {
            setAssignTarget(null);
            load();
            // Si la responde el paciente por enlace, el profesional no abre el
            // runner: quedaría respondiendo la prueba de su propio paciente.
            if (!sentToPatient) setRunnerId(administrationId);
          }}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Modal de asignación — busca pacientes del tenant, filtrables por convenio
// ─────────────────────────────────────────────────────────────────────────────
function AssignModal({
  instrument, onClose, onAssigned,
}: {
  instrument: CatalogItem;
  onClose: () => void;
  onAssigned: (administrationId: string, sentToPatient: boolean) => void;
}) {
  const { companies } = useCompanies();
  const [query, setQuery] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [patients, setPatients] = useState<PatientOption[]>([]);
  const [selected, setSelected] = useState<PatientOption | null>(null);
  const [appliedMode, setAppliedMode] = useState(instrument.modality);
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [assigning, setAssigning] = useState(false);
  // Autoaplicación por enlace. El vencimiento es obligatorio para poder
  // enviarlo — depende de la situación clínica, así que no se asume.
  const [sendLink, setSendLink] = useState(false);
  // La modalidad es del instrumento: solo "mixta" deja elegir. En una
  // heteroaplicada el enlace ni siquiera se ofrece — el backend lo rechaza, y
  // ofrecerlo para después fallar se siente roto.
  const esHetero = instrument.modality === 'heteroaplicada';
  const esMixta = instrument.modality === 'mixta';
  const [avisoMenor, setAvisoMenor] = useState<{ paciente: PatientOption; edad: number } | null>(null);
  const [guardianAuthorized, setGuardianAuthorized] = useState(false);
  const expiry = useLinkExpiry();

  const edadSeleccionado = calcularEdad(selected?.birthDate);
  const esMenor = edadSeleccionado !== null && edadSeleccionado < MAYORIA_DE_EDAD;
  // Cambiar de paciente reinicia la autorización: se otorga para un menor
  // concreto, no para el formulario.
  useEffect(() => { setGuardianAuthorized(false); }, [selected?.id]);

  useEffect(() => {
    const handle = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ page: '1', limit: '10' });
        if (query.trim()) params.set('q', query.trim());
        if (companyId) params.set('companyId', companyId);
        const res = await apiFetch(`/api/patients?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          setPatients(Array.isArray(data.patients) ? data.patients : []);
        }
      } catch (err) {
        console.error('[AssignModal] Error buscando pacientes:', err);
      } finally {
        setLoading(false);
      }
    }, query ? 300 : 0);
    return () => clearTimeout(handle);
  }, [query, companyId]);

  const assign = async () => {
    if (!selected) return;
    setAssigning(true);
    try {
      const res = await apiFetch('/api/assessments/administrations', {
        method: 'POST',
        body: JSON.stringify({
          instrumentCode: instrument.code,
          patientId: selected.id,
          appliedMode,
          notes: notes.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo asignar la prueba.');
        return;
      }
      const administrationId = data.administration.id;

      if (sendLink) {
        const linkRes = await apiFetch(
          `/api/assessments/administrations/${administrationId}/link`,
          { method: 'POST', body: JSON.stringify({ expiresInMinutes: expiry.minutes, guardianAuthorized }) }
        );
        const linkData = await linkRes.json();
        if (!linkRes.ok) {
          // La aplicación ya quedó creada; solo falló el envío. Se informa sin
          // perder el trabajo — el profesional puede reenviar desde la lista.
          toast.error(linkData?.error || 'Se asignó, pero no se pudo enviar el enlace.');
          onAssigned(administrationId, true);
          return;
        }
        const destino = linkData.sentTo?.email || linkData.sentTo?.phone;
        toast.success(destino
          ? `Enlace enviado a ${destino}.`
          : 'Enlace generado (el paciente no tiene correo ni teléfono registrado).');
      } else {
        toast.success(`${instrument.code} asignada a ${selected.firstName} ${selected.lastName}.`);
      }

      onAssigned(administrationId, sendLink);
    } catch (err) {
      console.error('[AssignModal] Error asignando:', err);
      toast.error('No se pudo asignar la prueba.');
    } finally {
      setAssigning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !assigning) onClose(); }}
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Asignar {instrument.code}
            </h3>
            <p className="text-xs text-slate-500">{instrument.nameEs || instrument.name}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-900">
            <X className="h-5 w-5" />
          </button>
        </div>

        {!instrument.applicable && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p className="text-xs leading-relaxed text-amber-800">
              Instrumento de licencia {instrument.license}
              {instrument.publisher && ` (${instrument.publisher})`}. Se aplica por fuera de MindPsic
              y aquí solo se registra el resultado.
            </p>
          </div>
        )}

        {/* Filtros */}
        <div className="mb-3 grid gap-2 sm:grid-cols-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar paciente por nombre o documento…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:border-toast-500"
            />
          </div>
          <select
            value={companyId}
            onChange={(e) => setCompanyId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-toast-500"
          >
            <option value="">Todos los convenios</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>

        {/* Resultados */}
        <div className="mb-4 max-h-64 space-y-1.5 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-6 text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : patients.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">Sin pacientes que coincidan.</p>
          ) : (
            patients.map((p) => {
              const active = selected?.id === p.id;
              const edad = calcularEdad(p.birthDate);
              const { bloquea, razon } = evaluarPaciente(p, instrument);
              const menor = edad !== null && edad < MAYORIA_DE_EDAD;
              return (
                <button
                  key={p.id}
                  disabled={bloquea}
                  title={razon || undefined}
                  onClick={() => {
                    setSelected(p);
                    // El aviso aparece al SELECCIONAR, que es cuando la
                    // información sirve, no al intentar enviar.
                    if (menor) setAvisoMenor({ paciente: p, edad: edad as number });
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                    bloquea
                      ? 'cursor-not-allowed border-slate-100 bg-slate-50 opacity-60'
                      : active
                        ? 'border-toast-500 bg-toast-50'
                        : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span className="min-w-0">
                    <span className={`block truncate font-semibold ${bloquea ? 'text-slate-500' : 'text-slate-900'}`}>
                      {p.firstName} {p.lastName}
                    </span>
                    {bloquea ? (
                      <span className="text-xs text-red-600">{razon}</span>
                    ) : (
                      <span className="text-xs text-slate-400">
                        {edad} años{menor && ' · menor de edad'}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">
                    {p.recordNumber || p.documentId}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Modo de aplicación */}
        <div className="mb-4 grid gap-2 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">
            Modo de aplicación
            {esMixta ? (
              <select
                value={appliedMode}
                onChange={(e) => setAppliedMode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-normal text-slate-900 outline-none focus:border-toast-500"
              >
                <option value="autoaplicada">Autoaplicada (responde el paciente)</option>
                <option value="heteroaplicada">Heteroaplicada (responde el profesional)</option>
              </select>
            ) : (
              // No es una elección: el instrumento lo define. Se muestra para
              // que el profesional lo sepa, no para que lo cambie.
              <p className="mt-1 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-sm font-normal text-slate-500">
                {esHetero
                  ? 'Heteroaplicada — la puntúa el profesional'
                  : 'Autoaplicada — la responde el paciente'}
              </p>
            )}
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Nota (opcional)
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Motivo de la aplicación"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-normal text-slate-900 outline-none focus:border-toast-500"
            />
          </label>
        </div>

        {/* Autoaplicación por enlace — no aplica a heteroaplicadas */}
        {esHetero ? (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-toast-300 bg-toast-50 p-3">
            <Stethoscope className="mt-0.5 h-4 w-4 shrink-0 text-toast-500" />
            <p className="text-xs leading-relaxed text-slate-700">
              <span className="font-bold text-toast-500">Escala heteroaplicada.</span>{' '}
              La puntúa el profesional durante la entrevista, con el paciente presente.
              No se le puede enviar al paciente para que la responda por su cuenta.
            </p>
          </div>
        ) : (
        <div className="mb-4 rounded-lg border border-slate-200 p-3">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={sendLink}
              onChange={(e) => setSendLink(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-toast-500"
            />
            <span>
              <span className="font-semibold text-slate-900">Enviar enlace al paciente</span>
              <span className="block text-xs text-slate-500">
                Lo responde por su cuenta. Abre el enlace con su número de documento.
              </span>
            </span>
          </label>

          {sendLink && (
            <div className="mt-3 border-t border-slate-100 pt-3">
              {esMenor && (
                <label className="mb-3 flex items-start gap-2 rounded-lg border-2 border-amber-300 bg-amber-50 p-3 text-sm">
                  <input
                    type="checkbox"
                    checked={guardianAuthorized}
                    onChange={(e) => setGuardianAuthorized(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-amber-600"
                  />
                  <span>
                    <span className="font-semibold text-amber-900">
                      Confirmo que cuento con la autorización del representante legal
                    </span>
                    <span className="block text-xs leading-relaxed text-amber-800">
                      {selected?.firstName} tiene {edadSeleccionado} años. Un menor no otorga
                      consentimiento por sí mismo para responder una evaluación sin acompañamiento.
                    </span>
                  </span>
                </label>
              )}
              <LinkExpiryFields expiry={expiry} />
              <p className="mt-1.5 text-xs text-slate-400">
                Ten en cuenta el periodo que evalúa la prueba: si el paciente responde muy
                tarde, el resultado ya no refleja el momento en que la asignaste.
              </p>
            </div>
          )}
        </div>
        )}

        {avisoMenor && (
          <AvisoMenorModal
            paciente={avisoMenor.paciente}
            edad={avisoMenor.edad}
            instrument={instrument}
            onClose={() => setAvisoMenor(null)}
          />
        )}

        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            onClick={assign}
            disabled={
              !selected || assigning
              || (sendLink && !expiry.valid)
              || (sendLink && esMenor && !guardianAuthorized)
            }
            className="inline-flex items-center gap-2 rounded-lg bg-toast-500 px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-40"
          >
            {assigning
              ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Asignando…</>
              : <><ClipboardList className="h-3.5 w-3.5" /> {sendLink ? 'Asignar y enviar' : 'Asignar prueba'}</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Reenvío del enlace de autoaplicación — para cuando el anterior venció o el
// paciente lo perdió. Generar uno nuevo revoca el anterior, así que nunca hay
// dos enlaces válidos para la misma prueba.
// ─────────────────────────────────────────────────────────────────────────────
function SendLinkModal({
  administration, onClose, onSent,
}: {
  administration: AdministrationRow;
  onClose: () => void;
  onSent: () => void;
}) {
  const expiry = useLinkExpiry();
  const [sending, setSending] = useState(false);
  const [guardianAuthorized, setGuardianAuthorized] = useState(false);

  // El enlace también se puede generar desde aquí, no solo al asignar, así que
  // la regla de menores tiene que estar en los dos caminos. La edad se toma del
  // snapshot guardado al asignar, no se recalcula.
  const edad = administration.ageAtTest;
  const esMenor = edad !== null && edad < MAYORIA_DE_EDAD;
  const yaAutorizado = !!administration.guardianAuthorizedAt;
  const requiereAutorizacion = esMenor && !yaAutorizado;

  const send = async () => {
    setSending(true);
    try {
      const res = await apiFetch(
        `/api/assessments/administrations/${administration.id}/link`,
        { method: 'POST', body: JSON.stringify({ expiresInMinutes: expiry.minutes, guardianAuthorized }) }
      );
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo enviar el enlace.');
        return;
      }
      const destino = data.sentTo?.email || data.sentTo?.phone;
      toast.success(destino
        ? `Enlace enviado a ${destino}.`
        : 'Enlace generado (el paciente no tiene correo ni teléfono registrado).');
      onSent();
    } catch (err) {
      console.error('[SendLinkModal] Error enviando enlace:', err);
      toast.error('No se pudo enviar el enlace.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !sending) onClose(); }}
    >
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Enviar enlace al paciente</h3>
            <p className="text-xs text-slate-500">
              {administration.instrument.code} · {administration.patient.firstName}{' '}
              {administration.patient.lastName}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-900">
            <X className="h-5 w-5" />
          </button>
        </div>

        {esMenor && (
          <div className="mb-4 rounded-lg border-2 border-amber-300 bg-amber-50 p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-amber-800">
              Paciente menor de edad · {edad} años
            </p>
            {yaAutorizado ? (
              <p className="mt-1.5 text-xs leading-relaxed text-amber-900">
                La autorización del representante legal ya quedó registrada para esta aplicación.
              </p>
            ) : (
              <label className="mt-2 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={guardianAuthorized}
                  onChange={(e) => setGuardianAuthorized(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-600"
                />
                <span className="text-xs leading-relaxed text-amber-900">
                  Confirmo que cuento con la <strong>autorización del representante legal</strong> para
                  que {administration.patient.firstName} responda esta evaluación por su cuenta.
                </span>
              </label>
            )}
          </div>
        )}

        <LinkExpiryFields expiry={expiry} autoFocus />
        <p className="mt-2 text-xs text-slate-400">
          El paciente abrirá el enlace con su número de documento. Si ya existía un enlace
          para esta prueba, quedará anulado.
        </p>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            onClick={send}
            disabled={sending || !expiry.valid || (requiereAutorizacion && !guardianAuthorized)}
            className="inline-flex items-center gap-2 rounded-lg bg-toast-500 px-4 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-40"
          >
            {sending
              ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Enviando…</>
              : <><Send className="h-3.5 w-3.5" /> Enviar enlace</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Aviso al seleccionar un paciente menor de edad.
//
// Deliberadamente ESPECÍFICO y no genérico. Un cartel que diga "algunas
// evaluaciones no se envían a menores" se vuelve un clic reflejo en una semana:
// no dice nada que el profesional no sepa. Este nombra al paciente, su edad, el
// instrumento y qué sí y qué no procede — eso sí se lee.
//
// No bloquea: aplicar la prueba en consulta con el menor delante es práctica
// clínica normal. Lo que queda condicionado es el envío del enlace.
// ─────────────────────────────────────────────────────────────────────────────
function AvisoMenorModal({
  paciente, edad, instrument, onClose,
}: {
  paciente: PatientOption;
  edad: number;
  instrument: CatalogItem;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
          <div className="min-w-0">
            <h3 className="text-base font-bold text-slate-900">
              {paciente.firstName} {paciente.lastName} tiene {edad} años
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              El <strong>{instrument.code}</strong> está normado para {instrument.minAge}-{instrument.maxAge} años,
              así que <strong>puedes aplicárselo en consulta</strong> con normalidad.
            </p>
            <p className="mt-3 text-sm leading-relaxed text-slate-700">
              Lo que no procede sin autorización es <strong>enviarle el enlace</strong> para que
              lo responda por su cuenta: un menor no otorga consentimiento por sí mismo, y varios
              de estos instrumentos indagan ideación suicida sin un adulto presente.
            </p>
            <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
              Si vas a enviar el enlace, tendrás que confirmar que cuentas con la autorización
              del representante legal. Queda registrado en la aplicación con tu usuario y la fecha.
            </p>
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            onClick={onClose}
            className="rounded-lg bg-toast-500 px-5 py-2 text-xs font-bold text-white hover:opacity-90"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  );
}
