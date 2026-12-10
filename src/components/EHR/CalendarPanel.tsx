/**
 * CalendarPanel.tsx
 *
 * Panel de agendamiento (Día / Semana / Mes) del portal de psicólogos.
 * Tema claro institucional (toast + charcoal), consistente con el resto de ehr.
 */
import { useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Video,
  MapPin,
  Clock,
  CalendarDays,
  User2,
  UserRound,
  Send,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';

export type CalendarView = 'day' | 'week' | 'month';

export interface CalendarAppointment {
  id: string;
  patientName: string;
  patientId: string;
  appDate: Date;
  timeSlot: string;
  atencionType: string;
  estatus: string;
  modalidad: string;
  [key: string]: any;
}

// "No Atendido" se retiró como estado — un no-show ahora se registra como
// Cancelada (ver normalizeStatus). Etiquetas: Pendiente→Agendado,
// Reprogramada→Aplazado (solo el rótulo visible, el string guardado sigue
// siendo el mismo internamente).
export type ApptStatusKey = 'pendiente' | 'atendida' | 'reprogramada' | 'cancelada';

export const STATUS_STYLES: Record<ApptStatusKey, { chip: string; dot: string; label: string }> = {
  pendiente:    { chip: 'border-toast-300 bg-toast-100 text-toast-500',      dot: 'bg-toast-500',   label: 'Agendado' },
  atendida:     { chip: 'border-emerald-300 bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500', label: 'Atendida' },
  reprogramada: { chip: 'border-indigo-300 bg-indigo-50 text-indigo-700',    dot: 'bg-indigo-500',  label: 'Aplazado' },
  cancelada:    { chip: 'border-slate-300 bg-slate-100 text-slate-500',      dot: 'bg-slate-400',   label: 'Cancelada' },
};

const STATUS_FILTER_KEYS: ApptStatusKey[] = ['pendiente', 'atendida', 'reprogramada', 'cancelada'];

export function normalizeStatus(status: string): ApptStatusKey {
  const s = (status || '').toLowerCase();
  // Un "no atendido" histórico (statuses previos ya guardados así) cae en
  // Cancelada — la categoría más cercana ahora que el estado se retiró.
  // 'Anulada' y 'Reasignada' (cierres administrativos, 2026-11-18) tampoco
  // son citas vivas — sin esto caían al default "pendiente".
  if (s.includes('cancel') || s.includes('no atend') || s.includes('anulad') || s.includes('reasignad')) return 'cancelada';
  if (s.includes('atend')) return 'atendida';
  // 'Por reagendar' (2026-11-18): viva pero sin hora válida — se agrupa con
  // las reprogramadas, que es la acción que la resuelve.
  if (s.includes('reprogram') || s.includes('reagend')) return 'reprogramada';
  return 'pendiente';
}

// Filtro por estado reutilizable — pills con los mismos colores/labels que las
// chips del propio calendario, para que ambos portales (admin y psicólogo) lo
// usen sin reimplementar el mapeo de estilos.
export function StatusFilterPills({
  value,
  onChange,
}: {
  value: ApptStatusKey | 'todos';
  onChange: (v: ApptStatusKey | 'todos') => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => onChange('todos')}
        className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
          value === 'todos'
            ? 'border-charcoal-900 bg-charcoal-900 text-white'
            : 'border-slate-200 bg-white text-charcoal-500 hover:border-slate-300 hover:bg-slate-50'
        }`}
      >
        Todos
      </button>
      {STATUS_FILTER_KEYS.map((key) => {
        const s = STATUS_STYLES[key];
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
              active ? `${s.chip} ring-1 ring-inset ring-current` : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:bg-slate-50'
            }`}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
            {s.label}
          </button>
        );
      })}
    </div>
  );
}

// Agrupa los filtros del header del calendario (selector + StatusFilterPills)
// dentro de la toolbar unificada que ya provee CalendarPanel — sin borde propio
// para no anidar "cajas" dentro de la barra.
export function CalendarFilterGroup({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>;
}

export function CalendarFilterSelect({
  icon: Icon,
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  allLabel: string;
}) {
  return (
    <label className="flex items-center gap-1.5">
      <Icon className="h-3.5 w-3.5 shrink-0 text-charcoal-400" />
      <span className="hidden text-xs font-semibold text-charcoal-400 sm:inline">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-medium text-charcoal-900 focus:ring-2 focus:ring-toast-500 outline-none cursor-pointer"
      >
        <option value="todos">{allLabel}</option>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function fmtTime(d: Date) {
  return d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: true });
}

interface CalendarPanelProps {
  appointments: CalendarAppointment[];
  view: CalendarView;
  setView: (v: CalendarView) => void;
  currentDate: Date;
  setCurrentDate: (d: Date) => void;
  onSelectAppointment: (app: CalendarAppointment) => void;
  onNewAppointment: () => void;
  // Ir directo al perfil del paciente desde la tarjeta de la cita, sin tener
  // que abrir el detalle primero (decisión 2026-10-29, pedido explícito:
  // "afuera, no tener que entrar a la tarjeta de la cita"). Opcional — si no
  // se pasa, la tarjeta no muestra el ícono.
  onViewPatientProfile?: (app: CalendarAppointment) => void;
  // Slot libre en el header, entre la navegación de fecha y el selector de
  // vista (Día/Semana/Mes) — p. ej. un filtro por psicólogo. CalendarPanel no
  // conoce ese concepto a propósito (lo usan tanto el calendario general del
  // admin como el personal del psicólogo, que no necesita filtrar por sí mismo).
  filterSlot?: ReactNode;
  // Refetch en curso (no la carga inicial del portal, esa ya la bloquea la
  // pantalla completa de "Cargando entorno seguro…") — p. ej. al re-entrar a
  // la pestaña o recibir un evento de cita nueva. Solo tapa la grilla del
  // calendario con un skeleton; el header/filtros siguen interactivos.
  loading?: boolean;
}

export default function CalendarPanel({
  appointments,
  view,
  setView,
  currentDate,
  setCurrentDate,
  onSelectAppointment,
  onNewAppointment,
  onViewPatientProfile,
  filterSlot,
  loading,
}: CalendarPanelProps) {
  const today = new Date();

  const sorted = useMemo(
    () => [...appointments].sort((a, b) => a.appDate.getTime() - b.appDate.getTime()),
    [appointments],
  );

  function move(dir: -1 | 1) {
    const next = new Date(currentDate);
    if (view === 'month') next.setMonth(next.getMonth() + dir);
    else if (view === 'week') next.setDate(next.getDate() + dir * 7);
    else next.setDate(next.getDate() + dir);
    setCurrentDate(next);
  }

  function goToday() {
    setCurrentDate(new Date());
  }

  const title =
    view === 'day'
      ? `${currentDate.getDate()} de ${MONTHS[currentDate.getMonth()]} ${currentDate.getFullYear()}`
      : `${MONTHS[currentDate.getMonth()]} de ${currentDate.getFullYear()}`;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 md:p-6 shadow-sm text-left">
      {/* Header: título + navegación de fecha (izq.) y selector de vista + nueva cita (der.) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-xl md:text-2xl font-bold text-charcoal-900">{title}</h2>
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-toast-50 p-0.5">
            <button
              onClick={() => move(-1)}
              aria-label="Anterior"
              className="rounded-md p-1.5 text-charcoal-400 transition-colors hover:bg-white hover:text-charcoal-900 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              onClick={goToday}
              className="rounded-md px-3 py-1 text-sm font-medium text-charcoal-700 transition-colors hover:bg-white cursor-pointer"
            >
              Hoy
            </button>
            <button
              onClick={() => move(1)}
              aria-label="Siguiente"
              className="rounded-md p-1.5 text-charcoal-400 transition-colors hover:bg-white hover:text-charcoal-900 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-lg border border-slate-200 bg-toast-50 p-0.5">
            {(['day', 'week', 'month'] as CalendarView[]).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer ${
                  view === v ? 'bg-toast-500 text-white shadow-sm' : 'text-charcoal-400 hover:text-charcoal-900'
                }`}
              >
                {v === 'day' ? 'Día' : v === 'week' ? 'Semana' : 'Mes'}
              </button>
            ))}
          </div>
          <button
            onClick={onNewAppointment}
            className="flex items-center gap-1.5 rounded-lg bg-charcoal-900 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-charcoal-800 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Nueva cita</span>
          </button>
        </div>
      </div>

      {/* Barra de filtros, en su propia caja debajo del header */}
      {filterSlot && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5">
          {filterSlot}
        </div>
      )}

      <div className="mt-4">
        {loading ? (
          <CalendarSkeleton view={view} />
        ) : (
          <>
            {view === 'month' && (
              <MonthView currentDate={currentDate} appts={sorted} today={today} onSelectDay={(d) => { setCurrentDate(d); setView('day'); }} />
            )}
            {view === 'week' && (
              <WeekView currentDate={currentDate} appts={sorted} today={today} onSelectAppointment={onSelectAppointment} onViewPatientProfile={onViewPatientProfile} />
            )}
            {view === 'day' && (
              <DayView date={currentDate} appts={sorted} onSelectAppointment={onSelectAppointment} onViewPatientProfile={onViewPatientProfile} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- Skeleton (refetch en curso) ---------------- */

function CalendarSkeleton({ view }: { view: CalendarView }) {
  if (view === 'month') {
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="grid grid-cols-7 border-b border-slate-200 bg-toast-50">
          {WEEKDAYS.map((w) => (
            <div key={w} className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-wider text-charcoal-400">
              {w}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {Array.from({ length: 35 }, (_, i) => (
            <div key={i} className="min-h-24 animate-pulse border-b border-r border-slate-200 p-1.5 last:border-r-0">
              <div className="h-6 w-6 rounded-full bg-slate-200" />
              <div className="mt-2 h-2.5 w-3/4 rounded bg-slate-100" />
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (view === 'week') {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="rounded-xl border border-slate-200">
            <div className="animate-pulse border-b border-slate-200 px-2 py-2">
              <div className="mx-auto h-2 w-8 rounded bg-slate-100" />
              <div className="mx-auto mt-1.5 h-6 w-6 rounded-full bg-slate-200" />
            </div>
            <div className="flex min-h-24 flex-col gap-1.5 p-2">
              <div className="h-8 animate-pulse rounded-lg bg-slate-100" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="h-16 animate-pulse rounded-xl border border-slate-200 bg-slate-50" />
      ))}
    </div>
  );
}

/* ---------------- Month ---------------- */

function MonthView({
  currentDate,
  appts,
  today,
  onSelectDay,
}: {
  currentDate: Date;
  appts: CalendarAppointment[];
  today: Date;
  onSelectDay: (d: Date) => void;
}) {
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const startOffset = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const cells: (Date | null)[] = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <div className="min-w-[640px]">
      <div className="grid grid-cols-7 border-b border-slate-200 bg-toast-50">
        {WEEKDAYS.map((w) => (
          <div key={w} className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-wider text-charcoal-400">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((date, i) => {
          if (!date) return <div key={i} className="min-h-24 border-b border-r border-slate-200 bg-slate-50/60 last:border-r-0" />;
          const dayAppts = appts.filter((a) => sameDay(a.appDate, date));
          const isToday = sameDay(date, today);
          return (
            <button
              key={i}
              onClick={() => onSelectDay(date)}
              className="min-h-24 border-b border-r border-slate-200 p-1.5 text-left align-top transition-colors [&:nth-child(7n)]:border-r-0 hover:bg-toast-50/60 cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                    isToday ? 'bg-toast-500 text-white' : 'text-charcoal-700'
                  }`}
                >
                  {date.getDate()}
                </span>
                {dayAppts.length > 0 && <span className="text-[10px] font-medium text-slate-400">{dayAppts.length}</span>}
              </div>
              <div className="mt-1 flex flex-col gap-1">
                {dayAppts.slice(0, 3).map((a) => {
                  const s = STATUS_STYLES[normalizeStatus(a.estatus)];
                  return (
                    <span key={a.id} className={`flex items-center gap-1 truncate rounded border px-1 py-0.5 text-[10px] font-medium ${s.chip}`}>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
                      <span className="truncate">{fmtTime(a.appDate)} {a.patientName}</span>
                    </span>
                  );
                })}
                {dayAppts.length > 3 && <span className="pl-1 text-[10px] font-medium text-slate-400">+{dayAppts.length - 3} más</span>}
              </div>
            </button>
          );
        })}
      </div>
      </div>
    </div>
  );
}

/* ---------------- Week ---------------- */

function WeekView({
  currentDate,
  appts,
  today,
  onSelectAppointment,
  onViewPatientProfile,
}: {
  currentDate: Date;
  appts: CalendarAppointment[];
  today: Date;
  onSelectAppointment: (app: CalendarAppointment) => void;
  onViewPatientProfile?: (app: CalendarAppointment) => void;
}) {
  const start = new Date(currentDate);
  start.setDate(currentDate.getDate() - currentDate.getDay());
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7">
      {days.map((d) => {
        const dayAppts = appts.filter((a) => sameDay(a.appDate, d));
        const isToday = sameDay(d, today);
        return (
          <div key={d.toISOString()} className="rounded-xl border border-slate-200">
            <div className={`border-b border-slate-200 px-2 py-2 text-center ${isToday ? 'bg-toast-50' : ''}`}>
              <p className="text-[11px] uppercase tracking-wider text-charcoal-400">{WEEKDAYS[d.getDay()]}</p>
              <p className={`mx-auto mt-0.5 flex h-6 w-6 items-center justify-center rounded-full text-sm font-semibold ${isToday ? 'bg-toast-500 text-white' : 'text-charcoal-800'}`}>
                {d.getDate()}
              </p>
            </div>
            <div className="flex min-h-24 flex-col gap-1.5 p-2">
              {dayAppts.length === 0 && <p className="py-4 text-center text-[10px] text-slate-400">Sin citas</p>}
              {dayAppts.map((a) => (
                <ApptCard key={a.id} a={a} compact onClick={() => onSelectAppointment(a)} onViewProfile={onViewPatientProfile ? () => onViewPatientProfile(a) : undefined} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Day ---------------- */

function DayView({
  date,
  appts,
  onSelectAppointment,
  onViewPatientProfile,
}: {
  date: Date;
  appts: CalendarAppointment[];
  onSelectAppointment: (app: CalendarAppointment) => void;
  onViewPatientProfile?: (app: CalendarAppointment) => void;
}) {
  const dayAppts = appts.filter((a) => sameDay(a.appDate, date));

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-charcoal-400">
        {WEEKDAYS[date.getDay()]}, {date.getDate()} de {MONTHS[date.getMonth()]} — {dayAppts.length} cita(s)
      </p>
      {dayAppts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 py-12 text-center">
          <CalendarDays className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm text-slate-400">No hay citas agendadas para este día.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {dayAppts.map((a) => (
            <ApptCard key={a.id} a={a} onClick={() => onSelectAppointment(a)} onViewProfile={onViewPatientProfile ? () => onViewPatientProfile(a) : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Card / Chip ---------------- */

function StatusChip({ status }: { status: string }) {
  const s = STATUS_STYLES[normalizeStatus(status)];
  return (
    <span className={`inline-flex w-fit max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium leading-none ${s.chip}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
      <span className="truncate">{s.label}</span>
    </span>
  );
}

function ApptCard({ a, compact, onClick, onViewProfile }: { a: CalendarAppointment; compact?: boolean; onClick: () => void; onViewProfile?: () => void }) {
  const isVirtual = a.modalidad === 'Virtual' || a.modalidad === 'VIRTUAL';
  const [copyingLink, setCopyingLink] = useState(false);

  // Copia al portapapeles el link de un solo uso de la sala privada de esta
  // cita (decisión 2026-12-09, pedido de Oscar) — para cuando quien agenda ya
  // está hablando con el paciente por otro canal (llamada, WhatsApp personal)
  // y solo necesita pegarle el enlace ahí, sin pasar por el envío automático
  // de "Reenviar link". El link nunca se construye en el frontend: se pide al
  // backend (ver getAppointmentVideoRoomLink) cada vez, porque es un JWT con
  // vigencia hasta que cierre la ventana de la cita.
  async function copySessionLink(e: React.MouseEvent) {
    e.stopPropagation();
    setCopyingLink(true);
    try {
      const res = await apiFetch(`/api/appointments/${a.id}/video-session/room-link`);
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || 'No se pudo obtener el link de la sesión.');
        return;
      }
      await navigator.clipboard.writeText(data.link);
      toast.success('Link de sesión copiado.');
    } catch {
      toast.error('No se pudo contactar el servidor.');
    } finally {
      setCopyingLink(false);
    }
  }

  // Ir al perfil del paciente sin abrir la tarjeta (decisión 2026-10-29) —
  // stopPropagation para que el clic en el ícono no dispare también el
  // onClick de la tarjeta que lo envuelve. Ícono de persona (mismo que "Mi
  // perfil" en el resto de la app — una hoja/documento no comunicaba qué
  // hacía) — con texto "Perfil" donde hay espacio (tarjeta completa); en la
  // compacta, muy angosta, queda solo el ícono con tooltip.
  const viewProfileButton = onViewProfile && (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onViewProfile(); }}
      title="Ver perfil del paciente"
      className="shrink-0 inline-flex items-center gap-1 rounded-lg p-1.5 text-toast-500 transition-colors hover:bg-toast-50 hover:text-toast-600 cursor-pointer"
    >
      <UserRound className="h-4 w-4" />
      {!compact && <span className="text-xs font-semibold">Perfil</span>}
    </button>
  );

  const copyLinkButton = isVirtual && (
    <button
      type="button"
      onClick={copySessionLink}
      disabled={copyingLink}
      title="Copiar link de sesión"
      className="shrink-0 inline-flex items-center gap-1 rounded-lg p-1.5 text-toast-500 transition-colors hover:bg-toast-50 hover:text-toast-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Send className="h-4 w-4" />
      {!compact && <span className="text-xs font-semibold">{copyingLink ? 'Copiando…' : 'Copiar link de sesión'}</span>}
    </button>
  );

  if (compact) {
    return (
      <div onClick={onClick} className="relative flex cursor-pointer flex-col gap-1.5 overflow-hidden rounded-lg border border-slate-200 bg-white p-2 transition-colors hover:bg-toast-50/60 hover:border-toast-200">
        {(viewProfileButton || copyLinkButton) && (
          <div className="absolute right-1 top-1 flex items-center gap-0.5">
            {copyLinkButton}
            {viewProfileButton}
          </div>
        )}
        <span className="flex items-center gap-1 text-xs font-semibold text-charcoal-900">
          <Clock className="h-3.5 w-3.5 shrink-0 text-charcoal-400" />
          {fmtTime(a.appDate)}
        </span>
        <StatusChip status={a.estatus} />
        <p className="truncate pr-6 text-xs font-semibold text-charcoal-900">{a.patientName}</p>
        <p className="flex items-center gap-1 truncate text-[11px] text-slate-500">
          {isVirtual ? <Video className="h-3 w-3 shrink-0" /> : <MapPin className="h-3 w-3 shrink-0" />}
          <span className="truncate">{a.atencionType}</span>
        </p>
      </div>
    );
  }

  return (
    <div onClick={onClick} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 bg-white p-2.5 transition-colors hover:bg-toast-50/60 hover:border-toast-200">
      <div className="flex w-28 shrink-0 flex-col gap-1.5">
        <span className="flex items-center gap-1 text-sm font-semibold text-charcoal-900">
          <Clock className="h-3.5 w-3.5 text-charcoal-400" />
          {fmtTime(a.appDate)}
        </span>
        <StatusChip status={a.estatus} />
      </div>
      <div className="min-w-0 flex-1 border-l border-slate-200 pl-3">
        <p className="truncate text-sm font-semibold text-charcoal-900">{a.patientName}</p>
        <p className="flex items-center gap-1 truncate text-xs text-slate-500">
          {isVirtual ? <Video className="h-3 w-3" /> : <MapPin className="h-3 w-3" />}
          {a.atencionType}
        </p>
        {a.psychologistName && (
          <p className="flex items-center gap-1 truncate text-xs text-slate-500">
            <User2 className="h-3 w-3 shrink-0" />
            {a.psychologistName}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {copyLinkButton}
        {viewProfileButton}
      </div>
    </div>
  );
}
