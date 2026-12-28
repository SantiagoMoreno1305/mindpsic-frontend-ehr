/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, MessageSquarePlus, AlertCircle, Trash2, MessagesSquare } from 'lucide-react';
import {
  listarConversaciones,
  borrarConversacion,
  tituloDeConversacion,
  agruparPorFecha,
  type ResumenConversacion,
} from '../lib/asistenteClinico';

/**
 * "Mis consultas" — el menú de recientes del asistente clínico (2026-12-28).
 *
 * Es el equivalente en el EHR de MisChats.tsx de la app móvil; el servidor es el
 * mismo, así que una consulta hecha en el teléfono aparece aquí y al revés.
 *
 * Ocupa el panel entero en vez de ser un desplegable: la lista es lo que el
 * profesional viene a leer cuando la abre, y en un panel de 440 px un
 * desplegable encima del chat deja las dos cosas ilegibles.
 */
export default function DrMindChats({
  onVolver,
  onNueva,
  onElegir,
  conversacionAbierta,
}: {
  onVolver: () => void;
  onNueva: () => void;
  onElegir: (id: string) => void;
  /** La que está abierta ahora mismo, para marcarla en la lista. */
  conversacionAbierta: string | null;
}) {
  const [conversaciones, setConversaciones] = useState<ResumenConversacion[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Cuál está confirmando el borrado. Sin window.confirm: rompe el foco del panel. */
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    (async () => {
      try {
        const lista = await listarConversaciones();
        if (vigente) setConversaciones(lista);
      } catch (err) {
        if (vigente) setError((err as Error).message || 'No se pudo cargar la lista.');
      } finally {
        if (vigente) setCargando(false);
      }
    })();
    // Evita escribir estado si el profesional cerró el panel mientras cargaba.
    return () => { vigente = false; };
  }, []);

  const borrar = async (id: string) => {
    setBorrando(id);
    try {
      await borrarConversacion(id);
      setConversaciones((prev) => prev.filter((c) => c.id !== id));
      // Si borró justo la que tenía abierta, el chat vuelve a empezar en blanco.
      if (conversacionAbierta === id) onNueva();
    } catch (err) {
      setError((err as Error).message || 'No se pudo quitar la consulta.');
    } finally {
      setBorrando(null);
      setConfirmando(null);
    }
  };

  const grupos = agruparPorFecha(conversaciones);

  return (
    <div className="flex flex-col h-full bg-slate-50">
      {/* Cabecera */}
      <div className="bg-gradient-to-r from-charcoal-900 to-charcoal-800 p-4 text-white flex items-center justify-between shadow-xs border-b border-toast-300 shrink-0">
        <div className="flex items-center space-x-3">
          <button
            onClick={onVolver}
            aria-label="Volver a la consulta"
            className="text-slate-300 hover:text-white rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h3 className="font-bold text-sm tracking-tight">Mis consultas</h3>
            <p className="text-[11px] text-toast-100 mt-0.5">
              También las que hiciste desde la app
            </p>
          </div>
        </div>
      </div>

      {/* Nueva consulta */}
      <div className="p-3 bg-white border-b border-slate-100 shrink-0">
        <button
          onClick={onNueva}
          id="btn-drmind-nueva-consulta"
          className="w-full flex items-center justify-center gap-2 bg-charcoal-900 hover:bg-charcoal-950 text-white text-xs font-semibold p-2.5 rounded-xl transition-colors shadow-xs cursor-pointer border border-charcoal-950"
        >
          <MessageSquarePlus className="w-4 h-4" />
          Nueva consulta
        </button>
      </div>

      {/* Lista */}
      <div className="flex-1 overflow-y-auto p-3">
        {cargando ? (
          <div className="flex items-center justify-center gap-2 text-xs text-slate-500 py-10">
            <Loader2 className="w-4 h-4 animate-spin text-toast-500" />
            Cargando tus consultas…
          </div>
        ) : error ? (
          <div className="flex items-start gap-1.5 bg-amber-50 border border-amber-200 rounded-xl p-3">
            <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-700 leading-snug font-sans">{error}</p>
          </div>
        ) : conversaciones.length === 0 ? (
          <div className="text-center py-10 px-4">
            <MessagesSquare className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-xs text-slate-500 leading-relaxed font-sans">
              Todavía no tienes consultas guardadas. La próxima que hagas quedará aquí
              para que puedas volver a ella y copiar los DOIs.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {grupos.map(({ grupo, items }) => (
              <div key={grupo}>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 px-1 font-sans">
                  {grupo}
                </p>
                <ul className="space-y-1.5">
                  {items.map((c) => (
                    <li key={c.id}>
                      <div
                        className={`group rounded-xl border transition-all ${
                          conversacionAbierta === c.id
                            ? 'bg-toast-50 border-toast-300'
                            : 'bg-white border-slate-200 hover:border-toast-300'
                        }`}
                      >
                        <div className="flex items-start">
                          <button
                            onClick={() => onElegir(c.id)}
                            className="flex-1 text-left p-2.5 min-w-0 cursor-pointer"
                          >
                            <p className="text-xs font-semibold text-slate-800 truncate font-sans">
                              {tituloDeConversacion(c)}
                            </p>
                            {c.vistaPrevia ? (
                              <p className="text-[11px] text-slate-500 truncate mt-0.5 font-sans">
                                {c.vistaPrevia}
                              </p>
                            ) : null}
                          </button>
                          <button
                            onClick={() => setConfirmando(confirmando === c.id ? null : c.id)}
                            aria-label={`Quitar ${tituloDeConversacion(c)}`}
                            className="p-2.5 text-slate-300 hover:text-red-500 transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Confirmación en la propia fila. El texto dice "quitar
                            de tu lista" y no "eliminar": en el servidor la
                            consulta se conserva para las estadísticas, y
                            prometer un borrado que no ocurre sería mentir. */}
                        {confirmando === c.id && (
                          <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-100">
                            {/* charcoal-800 y no slate-500: cuando esta fila es
                                la conversación abierta el fondo es toast-50, y
                                un gris claro encima de un color se lava. */}
                            <p className="text-[10px] text-charcoal-800 leading-snug font-sans mb-1.5">
                              ¿Quitar esta consulta de tu lista? No podrás volver a abrirla.
                            </p>
                            <div className="flex gap-1.5">
                              <button
                                onClick={() => borrar(c.id)}
                                disabled={borrando === c.id}
                                className="flex items-center gap-1 bg-red-500 hover:bg-red-600 text-white text-[10px] font-semibold px-2.5 py-1 rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                              >
                                {borrando === c.id ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                                Quitar
                              </button>
                              <button
                                onClick={() => setConfirmando(null)}
                                className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
