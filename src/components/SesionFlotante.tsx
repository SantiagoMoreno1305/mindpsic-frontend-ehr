import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Minus, PanelBottomOpen, Video } from 'lucide-react';

// Ventana de la sesión de video que acompaña al psicólogo por el EHR (2026-12-29), como Meet:
//   · "acoplada": ocupa el hueco de la pestaña "Conectar con MindHealth" (el `ancla`).
//   · "flotante": en cualquier otra pestaña, una ventana pequeña que se arrastra y cambia de tamaño.
//   · "pantalla completa": cubre la ventana del navegador (Esc para salir).
//
// El iframe de la llamada NO se mueve de padre nunca: si cambiara de lugar en el DOM el navegador lo
// recargaría y se caería la llamada. Por eso esta ventana vive siempre en un portal sobre <body> y los
// tres modos se logran solo moviendo/redimensionando un contenedor con `position: fixed`.

export type TamanoSesion = 'mini' | 'medio' | 'grande';

const TAMANOS: Record<TamanoSesion, { w: number; h: number; etiqueta: string }> = {
  mini: { w: 360, h: 300, etiqueta: 'Pequeña' },
  medio: { w: 520, h: 420, etiqueta: 'Mediana' },
  grande: { w: 760, h: 560, etiqueta: 'Grande' },
};
const BARRA = 36;
const MARGEN = 16;
const LS_POS = 'mind_sesion_flotante_pos';
const LS_TAM = 'mind_sesion_flotante_tam';

interface Pos { x: number; y: number }
interface Rect { left: number; top: number; width: number; height: number }

interface SesionFlotanteProps {
  /** Hay una sesión en curso. Sin ella, la ventana solo se muestra acoplada (la pantalla de siempre). */
  haySesion: boolean;
  /** La pestaña de la videollamada está a la vista: la ventana se acopla en `ancla`. */
  acoplada: boolean;
  ancla: React.RefObject<HTMLDivElement>;
  onVolver: () => void;
  /** Pantalla completa: la maneja el padre porque también se pide desde la pestaña (acoplada). */
  completa: boolean;
  onCompleta: (v: boolean) => void;
  children: React.ReactNode;
}

const limitar = (p: Pos, w: number, h: number): Pos => ({
  x: Math.min(Math.max(0, p.x), Math.max(0, window.innerWidth - w)),
  y: Math.min(Math.max(0, p.y), Math.max(0, window.innerHeight - h)),
});

export default function SesionFlotante({ haySesion, acoplada, ancla, onVolver, completa, onCompleta, children }: SesionFlotanteProps) {
  const [tam, setTam] = useState<TamanoSesion>(() => {
    const g = localStorage.getItem(LS_TAM);
    return g === 'mini' || g === 'medio' || g === 'grande' ? g : 'mini';
  });
  const [pos, setPos] = useState<Pos | null>(() => {
    try { const p = JSON.parse(localStorage.getItem(LS_POS) || 'null'); return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null; } catch { return null; }
  });
  // Minimizada: la ventana se esconde pero la llamada sigue viva (el iframe no se desmonta); solo queda
  // una pastilla para volver a mostrarla. Se reinicia al volver a la pestaña de la sesión.
  const [minimizada, setMinimizada] = useState(false);
  const setCompleta = onCompleta;
  const [arrastrando, setArrastrando] = useState(false);
  const [rectAncla, setRectAncla] = useState<Rect | null>(null);
  const [, setViewport] = useState(0);
  const arrastre = useRef<{ dx: number; dy: number } | null>(null);

  const flotante = haySesion && !acoplada;
  const dim = TAMANOS[tam];
  const alto = dim.h + BARRA;

  // Acoplada: sigue al hueco de la pestaña aunque se haga scroll o cambie el tamaño de la ventana.
  useLayoutEffect(() => {
    if (!acoplada) { setRectAncla(null); return; }
    let raf = 0;
    const seguir = () => {
      const el = ancla.current;
      if (el) {
        const r = el.getBoundingClientRect();
        setRectAncla((a) => (a && a.left === r.left && a.top === r.top && a.width === r.width && a.height === r.height ? a : { left: r.left, top: r.top, width: r.width, height: r.height }));
      }
      raf = requestAnimationFrame(seguir);
    };
    raf = requestAnimationFrame(seguir);
    return () => cancelAnimationFrame(raf);
  }, [acoplada, ancla]);

  // Al achicar la ventana del navegador, la flotante no se queda fuera de la pantalla.
  useEffect(() => {
    const alRedimensionar = () => setViewport((n) => n + 1);
    window.addEventListener('resize', alRedimensionar);
    return () => window.removeEventListener('resize', alRedimensionar);
  }, []);

  useEffect(() => {
    if (!completa) return;
    const alTeclear = (e: KeyboardEvent) => { if (e.key === 'Escape') setCompleta(false); };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [completa]);

  useEffect(() => { if (acoplada || !haySesion) setMinimizada(false); }, [acoplada, haySesion]);
  useEffect(() => { if (!haySesion) onCompleta(false); }, [haySesion, onCompleta]);
  useEffect(() => { localStorage.setItem(LS_TAM, tam); }, [tam]);

  const esquinaPorDefecto = (): Pos => ({ x: window.innerWidth - dim.w - MARGEN, y: window.innerHeight - alto - MARGEN });
  const posFlotante = limitar(pos ?? esquinaPorDefecto(), dim.w, alto);

  const empezarArrastre = useCallback((e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    arrastre.current = { dx: e.clientX - posFlotante.x, dy: e.clientY - posFlotante.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setArrastrando(true);
  }, [posFlotante.x, posFlotante.y]);
  const moverArrastre = useCallback((e: React.PointerEvent) => {
    if (!arrastre.current) return;
    setPos(limitar({ x: e.clientX - arrastre.current.dx, y: e.clientY - arrastre.current.dy }, dim.w, alto));
  }, [dim.w, alto]);
  const terminarArrastre = useCallback(() => {
    if (!arrastre.current) return;
    arrastre.current = null;
    setArrastrando(false);
    setPos((p) => { if (p) localStorage.setItem(LS_POS, JSON.stringify(p)); return p; });
  }, []);

  const cambiarTam = (t: TamanoSesion) => {
    // Al crecer, se mantiene a la vista: se reajusta con el tamaño nuevo.
    const d = TAMANOS[t];
    setTam(t);
    setPos((p) => limitar(p ?? esquinaPorDefecto(), d.w, d.h + BARRA));
  };

  let caja: React.CSSProperties;
  let modo: 'acoplada' | 'flotante' | 'completa' | 'minimizada' | 'oculta';
  if (flotante && minimizada) {
    modo = 'minimizada';
    caja = { right: MARGEN, bottom: MARGEN, height: BARRA };
  } else if (haySesion && completa) {
    modo = 'completa';
    caja = { left: 0, top: 0, right: 0, bottom: 0 };
  } else if (flotante) {
    modo = 'flotante';
    caja = { left: posFlotante.x, top: posFlotante.y, width: dim.w, height: alto };
  } else if (acoplada && rectAncla) {
    modo = 'acoplada';
    caja = { left: rectAncla.left, top: rectAncla.top, width: rectAncla.width, height: rectAncla.height };
  } else {
    // Sin sesión y fuera de la pestaña: se esconde sin desmontar (igual que antes).
    modo = 'oculta';
    caja = { left: 0, top: 0, width: 0, height: 0 };
  }
  const conBarra = modo === 'flotante' || modo === 'completa';

  return createPortal(
    <div
      style={{ position: 'fixed', ...caja, zIndex: modo === 'acoplada' ? 5 : 45, visibility: modo === 'oculta' ? 'hidden' : 'visible' }}
      className={modo === 'acoplada' ? '' : modo === 'minimizada' ? 'overflow-hidden rounded-full bg-stone-900 shadow-2xl' : 'overflow-hidden rounded-xl border border-stone-700 bg-[#1f1b18] shadow-2xl'}
      data-testid="sesion-flotante"
      data-modo={modo}
    >
      {conBarra && (
        <div
          onPointerDown={modo === 'flotante' ? empezarArrastre : undefined}
          onPointerMove={moverArrastre}
          onPointerUp={terminarArrastre}
          onPointerCancel={terminarArrastre}
          style={{ height: BARRA, touchAction: 'none' }}
          className={`absolute inset-x-0 top-0 z-10 flex select-none items-center gap-1 bg-stone-900 px-2 text-xs text-white ${modo === 'flotante' ? 'cursor-grab active:cursor-grabbing' : ''}`}
        >
          <span className="mr-auto truncate font-semibold">Sesión en curso</span>
          {modo === 'flotante' && (Object.keys(TAMANOS) as TamanoSesion[]).map((t) => (
            <button
              key={t} type="button" onClick={() => cambiarTam(t)} title={`Ventana ${TAMANOS[t].etiqueta.toLowerCase()}`} aria-pressed={tam === t}
              className={`h-6 min-w-6 cursor-pointer rounded px-1.5 font-bold ${tam === t ? 'bg-white text-stone-900' : 'text-stone-300 hover:bg-stone-700'}`}
            >
              {t === 'mini' ? 'S' : t === 'medio' ? 'M' : 'L'}
            </button>
          ))}
          <button type="button" onClick={() => setCompleta(!completa)} title={completa ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'} className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-300 hover:bg-stone-700">
            {completa ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          {modo === 'flotante' && <button type="button" onClick={() => { setCompleta(false); onVolver(); }} title="Volver a la sesión" className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-300 hover:bg-stone-700">
            <PanelBottomOpen className="h-3.5 w-3.5" />
          </button>}
          {modo === 'flotante' && <button type="button" onClick={() => { setCompleta(false); setMinimizada(true); }} title="Minimizar (la sesión sigue)" className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-stone-300 hover:bg-stone-700">
            <Minus className="h-3.5 w-3.5" />
          </button>}
        </div>
      )}
      {modo === 'minimizada' && (
        <button type="button" onClick={() => setMinimizada(false)} title="Mostrar la sesión" className="flex h-full cursor-pointer items-center gap-2 whitespace-nowrap px-4 text-xs font-semibold text-white hover:bg-stone-700">
          <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" aria-hidden="true" />
          <Video className="h-3.5 w-3.5" /> Sesión en curso · Mostrar
        </button>
      )}
      {/* El iframe cede los eventos mientras se arrastra: si no, se "traga" el movimiento del puntero. */}
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: conBarra ? BARRA : 0, pointerEvents: arrastrando ? 'none' : 'auto', visibility: modo === 'minimizada' ? 'hidden' : 'visible' }}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
