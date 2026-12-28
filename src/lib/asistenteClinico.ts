/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Asistente clínico Dr.Mind — llamadas al backend de Mind.
 *
 * Es el MISMO endpoint que usa el modo profesional de la app móvil
 * (`src/services/professional-assistant.api.ts` en mindhealth-mobile): un solo
 * asistente para los dos clientes, así que lo que se mejore del lado del
 * servidor aparece en ambos sin publicar nada.
 *
 * Aquí viven las conversaciones guardadas (2026-12-28). La llamada que hace la
 * pregunta sigue dentro de DrMindChat.tsx, porque está entretejida con el
 * estado de los mensajes que pinta el panel.
 *
 * NO se manda nada de ningún paciente, y el servidor tampoco lo aceptaría.
 */

import { apiFetch } from './apiClient';

const BASE = '/api/staff/me/assistant';

/**
 * Un artículo de la biblioteca científica de MindPsic (~3.800 con DOI).
 *
 * Sale del BUSCADOR, no de lo que el modelo diga que citó: si el modelo se
 * inventara un DOI dentro del texto, esta lista seguiría siendo real.
 */
export interface FuenteCientifica {
  titulo: string;
  /** Puede ser null: no todo artículo indexado lo tiene. Píntalo sin enlace. */
  doi: string | null;
  anio: string | number | null;
  revista?: string | null;
  /**
   * El índice NO guarda el texto completo de los artículos: guarda la ficha y,
   * cuando hay, un resumen. Casi la mitad de los resultados viene sin ninguno,
   * y entonces es una referencia para buscarla aparte, no una fuente que
   * sostenga nada.
   */
  tieneResumen?: boolean;
  /**
   * Las últimas frases del resumen —resultados y conclusión—, recortadas por el
   * servidor. Es texto del índice y no del modelo, pero el índice lo tradujo a
   * máquina: se rotula como resumen traducido, nunca como cita textual.
   */
  fragmento?: string;
  /** El resumen entero, para el segundo nivel. Llega en la misma respuesta. */
  resumen?: string;
}

/** Una conversación en el menú de recientes. */
export interface ResumenConversacion {
  id: string;
  /** Sale de la primera pregunta, recortado por el servidor. Puede ser null. */
  titulo: string | null;
  /** El último mensaje, recortado. Puede ser null si algo no se pudo descifrar. */
  vistaPrevia: string | null;
  creadaEn: string;
  ultimoMensajeEn: string;
}

/** Un mensaje de una conversación guardada. */
export interface MensajeGuardado {
  id: string;
  /** 'profesional' lo escribió la persona; 'asistente', el modelo. */
  autor: string;
  texto: string;
  enviadoEn: string;
  /**
   * Las fuentes que sostenían ESA respuesta, guardadas con ella (2026-12-28).
   * Solo viene en los mensajes del asistente, y solo en los posteriores a esa
   * fecha: los anteriores se guardaron sin fuentes y llegan con null. Hay que
   * pintarlos igual, sin la sección de la biblioteca.
   */
  fuentes: FuenteCientifica[] | null;
}

export interface ConversacionCompleta {
  id: string;
  titulo: string | null;
  creadaEn: string;
  ultimoMensajeEn: string;
  mensajes: MensajeGuardado[];
}

/** Lee el cuerpo de error del backend y arma un Error con su mensaje y código. */
async function fallar(res: Response): Promise<never> {
  const detalle = await res.json().catch(() => ({} as { error?: string; code?: string }));
  const err = new Error(detalle.error || `El asistente respondió con código ${res.status}.`);
  (err as Error & { code?: string; status?: number }).code = detalle.code;
  (err as Error & { code?: string; status?: number }).status = res.status;
  return Promise.reject(err);
}

export async function listarConversaciones(): Promise<ResumenConversacion[]> {
  const res = await apiFetch(`${BASE}/conversations`);
  if (!res.ok) return fallar(res);
  const data = await res.json();
  return Array.isArray(data?.conversaciones) ? data.conversaciones : [];
}

export async function obtenerConversacion(id: string): Promise<ConversacionCompleta> {
  const res = await apiFetch(`${BASE}/conversations/${encodeURIComponent(id)}`);
  if (!res.ok) return fallar(res);
  const data = await res.json();
  return data.conversacion;
}

/**
 * Quita la conversación de la lista del profesional.
 *
 * En el servidor esto NO la borra: la marca como oculta y la conserva para las
 * estadísticas de consultas (decisión de Oscar 2026-12-28). Para quien la
 * quitó deja de existir —no vuelve a aparecer ni se puede reabrir—, pero no
 * digas "se eliminó permanentemente" en ningún texto de la interfaz.
 */
export async function borrarConversacion(id: string): Promise<void> {
  const res = await apiFetch(`${BASE}/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) return fallar(res);
}

/** Una conversación que ya no existe para este profesional (borrada o ajena). */
export function esConversacionInexistente(error: unknown): boolean {
  return (error as { code?: string })?.code === 'CONVERSATION_NOT_FOUND';
}

/**
 * Qué nombre mostrar. El título puede venir vacío (el servidor no lo pone si no
 * pudo sacarlo de la primera pregunta), y entonces se usa la fecha en vez de
 * dejar una fila en blanco.
 */
export function tituloDeConversacion(c: Pick<ResumenConversacion, 'titulo' | 'creadaEn'>): string {
  if (c.titulo && c.titulo.trim()) return c.titulo;
  const f = new Date(c.creadaEn);
  if (Number.isNaN(f.getTime())) return 'Consulta sin título';
  return `Consulta del ${f.toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })}`;
}

/**
 * Agrupa por antigüedad, igual que "Mis chats" en la app móvil, para que el
 * profesional encuentre "lo del martes" sin leer fechas una por una.
 * Devuelve solo los grupos con contenido y en orden.
 */
export function agruparPorFecha(
  conversaciones: ResumenConversacion[],
): { grupo: string; items: ResumenConversacion[] }[] {
  const inicioDeHoy = new Date();
  inicioDeHoy.setHours(0, 0, 0, 0);
  const inicioDeAyer = new Date(inicioDeHoy.getTime() - 24 * 3600 * 1000);
  const haceUnaSemana = new Date(inicioDeHoy.getTime() - 7 * 24 * 3600 * 1000);

  const grupos: Record<string, ResumenConversacion[]> = {
    Hoy: [], Ayer: [], 'Esta semana': [], Anteriores: [],
  };

  for (const c of conversaciones) {
    const f = new Date(c.ultimoMensajeEn);
    if (Number.isNaN(f.getTime())) grupos.Anteriores.push(c);
    else if (f >= inicioDeHoy) grupos.Hoy.push(c);
    else if (f >= inicioDeAyer) grupos.Ayer.push(c);
    else if (f >= haceUnaSemana) grupos['Esta semana'].push(c);
    else grupos.Anteriores.push(c);
  }

  return Object.entries(grupos)
    .filter(([, items]) => items.length > 0)
    .map(([grupo, items]) => ({ grupo, items }));
}
