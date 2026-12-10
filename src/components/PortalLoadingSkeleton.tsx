/**
 * PortalLoadingSkeleton.tsx
 *
 * Reemplaza el texto "Cargando entorno seguro…" que se mostraba en cada
 * recarga completa de página (F5, Ctrl+R, botón de recarga del navegador) —
 * antes era solo texto centrado, sin relación con la vista real, y duraba
 * tapando TODO el portal. Este esqueleto dura exactamente lo que tarda la
 * carga real (se renderiza mientras authLoading/apptsLoading siguen en true
 * en AdminPortal.tsx/PsychologistPortal.tsx, nada de temporizadores propios).
 *
 * IMPORTANTE — por qué los cuerpos (CalendarDashboardBody, ProfileBody, etc.)
 * se exportan sueltos: authLoading/apptsLoading solo cubren la carga del
 * SHELL (sidebar, citas). Cada panel (MiPerfilPage, MiPlanPanel,
 * SatisfactionResultsPanel, ResearchProjectsPanel...) tiene SU PROPIO fetch
 * inicial con su propio `loading` — antes ese loading propio se resolvía con
 * un spinner suelto sin relación con este esqueleto, así que apenas
 * desaparecía el esqueleto global aparecía un segundo "reload" visible
 * (hallazgo 2026-12-10, Oscar: "el esqueleto es para reemplazar CUALQUIER
 * reload que exista"). La solución: esos paneles importan el mismo cuerpo
 * de acá para su propio `if (loading) return <...Body />` — como es
 * literalmente el mismo JSX en los dos momentos, la transición no se nota.
 *
 * No hay una variante por cada una de las ~25 pestañas de ambos portales —
 * se agrupan por la FORMA real del layout (ver mapTabToSkeletonView en cada
 * portal): calendario, tabla con toolbar, chat, perfil con pestañas,
 * documentos, lista+detalle (historia clínica), plan de suscripción,
 * resultados de satisfacción.
 */

export type SidebarTone = 'slate' | 'charcoal';
// 'sidebar-only': para pestañas cuyo panel real ya resuelve su propio
// esqueleto de carga (ver los *Body importados por ApprovalsPanel.tsx,
// AccessCodesPanel.tsx, etc.) Y además tiene un encabezado propio distinto
// al genérico de acá (badge + título + subtítulo) — dibujar el título
// genérico de este shell + un TableBody duplicado se veía como un segundo
// esqueleto encima del real, con un salto de layout cuando el header real
// (más alto) reemplazaba al genérico (una sola barra). Mejor dejar el
// contenido vacío durante el shell y que el panel real, con su propio
// header + su propio *Body, aparezca de una sola vez (hallazgo 2026-12-10).
export type SkeletonView = 'calendar-dashboard' | 'table' | 'chat' | 'profile' | 'documents' | 'split' | 'plan' | 'satisfaction' | 'generic' | 'sidebar-only';

// Vistas cuyo cuerpo YA incluye su propio encabezado (título+subtítulo, y en
// algunos casos pestañas) — igual que el panel real, así que el esqueleto NO
// debe dibujar además el título genérico del shell (se vería duplicado).
const VIEWS_WITH_OWN_HEADER: SkeletonView[] = ['chat', 'split', 'profile', 'plan', 'satisfaction'];

interface PortalLoadingSkeletonProps {
  sidebarTone: SidebarTone;
  view: SkeletonView;
  /** Cuántas filas de ítem de menú dibujar en la barra lateral — un número
   *  fijo razonable, no necesita calzar exacto con el menú real de cada rol. */
  sidebarItems?: number;
}

const TONE_CLASSES: Record<SidebarTone, { aside: string; item: string }> = {
  slate: { aside: 'bg-slate-900 border-slate-800', item: 'bg-white/10' },
  charcoal: { aside: 'bg-charcoal-950 border-charcoal-800', item: 'bg-white/10' },
};

export default function PortalLoadingSkeleton({ sidebarTone, view, sidebarItems = 9 }: PortalLoadingSkeletonProps) {
  const tone = TONE_CLASSES[sidebarTone];
  const ownHeader = VIEWS_WITH_OWN_HEADER.includes(view);

  return (
    <div className="flex h-full bg-slate-50 overflow-hidden font-sans">
      {/* Barra lateral — mismo ancho/estructura que el sidebar real (w-16 en
          móvil, w-64 en desktop): lista de ítems arriba + bloque de
          perfil/plan anclado abajo (justify-between), para que se vea
          completa en vez de dejar un hueco vacío debajo. */}
      <aside className={`w-16 md:w-64 ${tone.aside} flex flex-col justify-between shrink-0 border-r overflow-hidden`}>
        <div className="py-6 flex flex-col gap-2 px-3">
          {Array.from({ length: sidebarItems }, (_, i) => (
            <div key={i} className={`h-10 rounded-lg ${tone.item} animate-pulse`} style={{ animationDelay: `${i * 40}ms` }} />
          ))}
        </div>
        <div className={`p-4 border-t ${tone.aside} space-y-2`}>
          <div className={`h-9 rounded-lg ${tone.item} animate-pulse`} />
          <div className={`h-9 rounded-lg ${tone.item} animate-pulse`} style={{ animationDelay: '60ms' }} />
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-4 md:p-8">
        {view === 'sidebar-only' ? null : ownHeader ? (
          <>
            {view === 'chat' && <ChatBody />}
            {view === 'split' && <SplitBody />}
            {view === 'profile' && <ProfileBody />}
            {view === 'plan' && <PlanBody />}
            {view === 'satisfaction' && <SatisfactionBody />}
          </>
        ) : (
          <div className="mx-auto max-w-7xl space-y-6">
            <div className="h-7 w-56 rounded-lg bg-slate-200 animate-pulse" />
            {view === 'calendar-dashboard' && <CalendarDashboardBody />}
            {view === 'table' && <TableBody />}
            {view === 'documents' && <DocumentsBody />}
            {view === 'generic' && <GenericBody />}
          </div>
        )}
      </main>
    </div>
  );
}

export function CalendarDashboardBody() {
  return (
    <>
      {/* Calendario */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 md:p-6 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div className="h-6 w-40 rounded bg-slate-200 animate-pulse" />
          <div className="h-8 w-48 rounded-lg bg-slate-100 animate-pulse" />
        </div>
        <div className="mt-4 grid grid-cols-7 gap-1.5">
          {Array.from({ length: 42 }, (_, i) => (
            <div key={i} className="h-16 rounded-lg bg-slate-100 animate-pulse" style={{ animationDelay: `${(i % 7) * 60}ms` }} />
          ))}
        </div>
      </div>

      {/* Fila de tarjetas de estadísticas */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="h-20 rounded-xl border border-slate-100 bg-white p-5 shadow-xs">
            <div className="h-full w-full animate-pulse rounded-lg bg-slate-100" />
          </div>
        ))}
      </div>
    </>
  );
}

// Forma común a la mayoría de pestañas administrativas/listado (Pacientes,
// Equipo, Convenios, Códigos de acceso, Tarifas, Proyectos, Aprobaciones,
// RIPS/Facturación, Evaluaciones...): barra de búsqueda + botones de acción,
// encabezado de tabla, y varias filas de datos.
export function TableBody() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="h-10 w-64 rounded-lg bg-slate-100 animate-pulse" />
        <div className="flex gap-2">
          <div className="h-10 w-28 rounded-lg bg-slate-100 animate-pulse" />
          <div className="h-10 w-32 rounded-lg bg-slate-200 animate-pulse" style={{ animationDelay: '60ms' }} />
        </div>
      </div>

      <div className="mt-5 overflow-hidden rounded-xl border border-slate-100">
        <div className="h-10 bg-slate-50" />
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 border-t border-slate-100 px-4 py-3">
            <div className="h-9 w-9 shrink-0 rounded-full bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40}ms` }} />
            <div className="h-3.5 flex-1 max-w-[180px] rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40}ms` }} />
            <div className="h-3.5 flex-1 max-w-[120px] rounded bg-slate-100 animate-pulse hidden sm:block" style={{ animationDelay: `${i * 40}ms` }} />
            <div className="h-5 w-16 shrink-0 rounded-full bg-slate-100 animate-pulse hidden md:block" style={{ animationDelay: `${i * 40}ms` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

// Mi Perfil — partido en Header (volver + título + subtítulo + pestañas) y
// Content (formulario de 2 columnas: card ancha de campos + card angosta de
// avatar), igual que MiPerfilPage.tsx real (ver su `header`/TABS/grid
// lg:grid-cols-[1fr_320px]). Partido en dos porque MiPerfilPage.tsx SIEMPRE
// renderiza su propio header+pestañas reales (no dependen de su `loadingProfile`)
// — así que su propio `if (loadingProfile)` solo necesita ProfileContentBody,
// mientras que el esqueleto global (antes de que el componente real exista)
// necesita las dos partes.
export function ProfileHeaderBody() {
  return (
    <div className="mx-auto max-w-6xl px-2">
      <header className="mb-3 flex items-center gap-3">
        <div className="h-9 w-9 shrink-0 rounded-lg bg-slate-100 animate-pulse" />
        <div className="space-y-2">
          <div className="h-6 w-32 rounded bg-slate-200 animate-pulse" />
          <div className="h-3.5 w-64 rounded bg-slate-100 animate-pulse" style={{ animationDelay: '40ms' }} />
        </div>
      </header>

      <div className="mb-6 flex items-center gap-4 border-b border-slate-200 pb-3">
        <div className="h-5 w-32 rounded bg-slate-200 animate-pulse" />
        <div className="h-5 w-32 rounded bg-slate-100 animate-pulse" style={{ animationDelay: '40ms' }} />
      </div>
    </div>
  );
}

export function ProfileContentBody() {
  return (
    <div className="mx-auto max-w-6xl px-2">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="h-4 w-40 rounded bg-slate-200 animate-pulse" />
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <div className="h-10 rounded-lg bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 50}ms` }} />
              <div className="h-10 rounded-lg bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 50 + 20}ms` }} />
            </div>
          ))}
        </div>
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mx-auto h-20 w-20 rounded-full bg-slate-100 animate-pulse" />
          <div className="mx-auto h-9 w-36 rounded-lg bg-slate-100 animate-pulse" />
        </div>
      </div>
    </div>
  );
}

function ProfileBody() {
  return (
    <>
      <ProfileHeaderBody />
      <ProfileContentBody />
    </>
  );
}

// Mi Plan — título+subtítulo + 3 tarjetas apiladas (cada una como `Card` en
// MiPlanPanel.tsx real: encabezado con ícono + un par de filas).
export function PlanBody() {
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="space-y-2">
        <div className="h-6 w-28 rounded bg-slate-200 animate-pulse" />
        <div className="h-3.5 w-72 rounded bg-slate-100 animate-pulse" style={{ animationDelay: '40ms' }} />
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
          <div className="h-4 w-36 rounded bg-slate-200 animate-pulse" style={{ animationDelay: `${i * 60}ms` }} />
          <div className="h-3.5 w-full rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 60 + 20}ms` }} />
          <div className="h-3.5 w-2/3 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 60 + 40}ms` }} />
        </div>
      ))}
    </div>
  );
}

// Satisfacción — título+subtítulo + fila de 4 KPIs + 2 tarjetas con
// mini-tabla, igual que SatisfactionResultsPanel.tsx real.
export function SatisfactionBody() {
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="space-y-2">
        <div className="h-6 w-32 rounded bg-slate-200 animate-pulse" />
        <div className="h-3.5 w-80 rounded bg-slate-100 animate-pulse" style={{ animationDelay: '40ms' }} />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-16 rounded-xl border border-slate-100 bg-white p-4 shadow-xs">
            <div className="h-full w-full animate-pulse rounded-lg bg-slate-100" style={{ animationDelay: `${i * 50}ms` }} />
          </div>
        ))}
      </div>
      {Array.from({ length: 2 }, (_, i) => (
        <div key={i} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-2">
          <div className="h-4 w-28 rounded bg-slate-200 animate-pulse" style={{ animationDelay: `${i * 60}ms` }} />
          {Array.from({ length: 3 }, (_, j) => (
            <div key={j} className="h-8 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 60 + j * 30}ms` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

// Documentos clínicos / Drive: toolbar + grilla de tarjetas de archivo.
export function DocumentsBody() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="h-10 w-56 rounded-lg bg-slate-100 animate-pulse" />
        <div className="h-10 w-32 rounded-lg bg-slate-200 animate-pulse" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="aspect-square rounded-xl border border-slate-100 bg-slate-50 p-3">
            <div className="h-full w-full animate-pulse rounded-lg bg-slate-100" style={{ animationDelay: `${i * 40}ms` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

// Chat: columna de conversaciones + hilo de mensajes — ancho completo, sin
// el título suelto que sí llevan las demás vistas.
export function ChatBody() {
  return (
    <div className="flex h-[calc(100vh-10rem)] gap-4">
      <div className="w-72 shrink-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-lg p-2.5">
            <div className="h-10 w-10 shrink-0 rounded-full bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40}ms` }} />
            <div className="flex-1 space-y-1.5">
              <div className="h-3 w-3/4 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40}ms` }} />
              <div className="h-2.5 w-1/2 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40 + 20}ms` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-1 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex-1 space-y-3 overflow-hidden">
          {Array.from({ length: 5 }, (_, i) => (
            <div
              key={i}
              className={`flex ${i % 2 === 0 ? 'justify-start' : 'justify-end'}`}
            >
              <div
                className="h-10 animate-pulse rounded-2xl bg-slate-100"
                style={{ width: `${30 + (i % 3) * 15}%`, animationDelay: `${i * 50}ms` }}
              />
            </div>
          ))}
        </div>
        <div className="mt-3 h-11 rounded-xl bg-slate-100 animate-pulse" />
      </div>
    </div>
  );
}

// Historia clínica: lista de pacientes (angosta, izquierda) + panel de
// detalle (ancho completo, derecha) — igual que ChatBody, sin título suelto
// porque el real tampoco lo tiene en este layout de dos paneles.
export function SplitBody() {
  return (
    <div className="flex h-[calc(100vh-8rem)] gap-4">
      <div className="w-80 shrink-0 space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="h-10 rounded-lg bg-slate-100 animate-pulse" />
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-14 rounded-lg bg-slate-50 p-2.5">
            <div className="h-3 w-3/4 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40}ms` }} />
            <div className="mt-1.5 h-2.5 w-1/2 rounded bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 40 + 20}ms` }} />
          </div>
        ))}
      </div>
      <div className="flex-1 space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="h-6 w-64 rounded bg-slate-200 animate-pulse" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-10 rounded-lg bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 50}ms`, width: `${92 - i * 6}%` }} />
        ))}
      </div>
    </div>
  );
}

export function GenericBody() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="h-10 rounded-lg bg-slate-100 animate-pulse" style={{ animationDelay: `${i * 50}ms`, width: `${90 - i * 6}%` }} />
      ))}
    </div>
  );
}
