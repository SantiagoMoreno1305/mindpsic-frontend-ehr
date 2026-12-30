/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  Send,
  X,
  ChevronDown,
  Bot,
  User as UserIcon,
  Loader2,
  AlertCircle,
  FileText,
  CheckSquare,
  Database,
  RefreshCw,
  ChevronUp,
  MessagesSquare,
  MessageSquarePlus
} from 'lucide-react';
import { ChatMessage, Patient } from '../types';
import { apiFetch } from '../lib/apiClient';
import DrMindChats from './DrMindChats';
import {
  obtenerConversacion,
  esConversacionInexistente,
  type FuenteCientifica,
} from '../lib/asistenteClinico';

// FuenteCientifica vive en lib/asistenteClinico.ts desde el 2026-12-28: la
// necesitan también el menú de recientes y las conversaciones guardadas, y dos
// copias del mismo tipo se desincronizan tarde o temprano.

type MensajeDrMind = ChatMessage & {
  /** Las que sostienen la respuesta: máximo 3, todas con resumen. */
  fuentes?: FuenteCientifica[];
  /** Lo demás que encontró el buscador. No sostiene nada. */
  referencias?: FuenteCientifica[];
  /** La biblioteca respondió, pero de este tema solo tiene fichas sin resumen. */
  sinResumenes?: boolean;
  sinBiblioteca?: boolean;
};

/** La ficha del artículo: título enlazado al DOI cuando lo hay, revista y año. */
function FichaArticulo({ fuente }: { fuente: FuenteCientifica }) {
  return (
    <>
      {fuente.doi ? (
        <a
          href={fuente.doi.startsWith('http') ? fuente.doi : `https://doi.org/${fuente.doi}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-charcoal-800 hover:text-toast-500 underline decoration-slate-300 underline-offset-2 transition-colors"
        >
          {fuente.titulo}
        </a>
      ) : (
        <span className="text-slate-600">{fuente.titulo}</span>
      )}
      {fuente.revista || fuente.anio ? (
        <span className="block text-[10px] text-slate-400 mt-0.5">
          {[fuente.revista, fuente.anio].filter(Boolean).join(' · ')}
        </span>
      ) : null}
    </>
  );
}

/**
 * Una fuente citada, en dos niveles (2026-12-19).
 *
 *   1) El fragmento: las últimas frases del resumen, donde están los resultados
 *      y la conclusión. El principio de un abstract es contexto y no dice qué se
 *      encontró, así que no se muestra.
 *   2) El resumen completo, si el profesional lo pide.
 *
 * Abrir el segundo nivel NO pide nada al servidor: el resumen ya vino en la
 * misma respuesta. Y no hay un tercer nivel — el índice no guarda el texto del
 * artículo, así que lo que sigue es abrir el DOI en la revista.
 *
 * El rótulo dice "resumen traducido" y nunca "cita": el texto es literal del
 * índice y no lo redactó el modelo, pero el índice lo tradujo a máquina. No son
 * las palabras de los autores, y presentarlo como cita sería cambiar una
 * invención del modelo por una del traductor, con peor disfraz.
 */
function FuenteCitada({
  fuente,
  abierta,
  onAlternar,
}: {
  fuente: FuenteCientifica;
  abierta: boolean;
  onAlternar: () => void;
}) {
  const fragmento = fuente.fragmento ?? '';
  const completo = fuente.resumen ?? '';
  const hayMas = !!completo && completo !== fragmento;

  return (
    <li className="text-[11px] leading-snug font-sans">
      <FichaArticulo fuente={fuente} />
      {fragmento ? (
        <span className="block mt-1 pl-2 border-l-2 border-slate-200">
          <span className="block text-[11px] leading-relaxed text-slate-500">
            {abierta ? completo : fragmento}
          </span>
          <span className="block text-[9px] italic text-slate-400 mt-0.5">
            Resumen traducido automáticamente del artículo.
          </span>
        </span>
      ) : null}
      {hayMas ? (
        <button
          type="button"
          onClick={onAlternar}
          aria-expanded={abierta}
          className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-semibold text-charcoal-800 hover:text-toast-500 transition-colors"
        >
          {abierta ? 'Ver menos' : 'Ver el resumen completo'}
          {abierta ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      ) : null}
    </li>
  );
}

interface DrMindChatProps {
  isOpen: boolean;
  onClose: () => void;
  selectedPatient?: Patient | null;
}

/**
 * El saludo. Se arma cada vez porque lleva la hora.
 *
 * Los temas que nombra NO son una lista de buenos deseos: salieron de sondear
 * el buscador real (`_sondear-biblioteca.js` en el backend) el 2026-12-29. Lo
 * que se mide es lo mismo que mide el asistente antes de responder — de los 8
 * artículos que recupera, cuántos traen resumen, porque una ficha sin resumen
 * no sostiene ninguna respuesta.
 *
 * Hasta hoy el saludo prometía "criterios CIE-10/DSM-5" y esa es justo la
 * pregunta que la biblioteca no puede responder: "criterios CIE-10/DSM-5"
 * devolvió 0 de 5 con resumen y "criterios diagnósticos del trastorno de
 * ansiedad generalizada" 0 de 8, aunque la afinidad fuera alta (0,89). El
 * corpus tiene el tema en entradas de enciclopedia de SAGE Knowledge, que no
 * traen abstract. Prometer eso producía justo lo que se veía en pantalla: "La
 * biblioteca no aportó contenido en esta consulta".
 *
 * El otro hallazgo del sondeo, y por eso el saludo pide concreción: lo genérico
 * cae en fichas y lo concreto trae estudios. "tratamiento psicológico del
 * trastorno de estrés postraumático" dio 0 de 8; "EMDR en trauma", 7 de 8.
 */
const mensajeDeBienvenida = (): MensajeDrMind => ({
  id: 'welcome',
  role: 'assistant',
  content: 'Soy **Dr.Mind**, el asistente clínico de MindPsic. Respondo apoyándome en la biblioteca científica de la plataforma (unos 3.800 artículos con DOI) y te muestro cuáles usé.\n\nDonde mejor respondo es en **eficacia de intervenciones** (TCC, activación conductual, exposición, EMDR, mindfulness), **psicometría de escalas**, **telepsicología**, **riesgo suicida** y **niños y adolescentes**. Entre más concreta la pregunta —una intervención, una población, un instrumento—, más estudios encuentro. Para los criterios de la CIE o el DSM ve al manual: de eso la biblioteca casi no tiene.\n\nNo recibo datos de tus pacientes: si el caso importa, descríbelo tú sin identificar a nadie.',
  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
});

/** Hora corta a partir de la fecha ISO que guardó el servidor. */
const horaDe = (iso: string): string => {
  const f = new Date(iso);
  return Number.isNaN(f.getTime())
    ? ''
    : f.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

/**
 * Las negritas de una línea, como nodos de React.
 *
 * Existe aparte porque antes el parser solo sabía resolverlas en la rama del
 * párrafo suelto. Toda línea con estructura —una viñeta, un paso numerado—
 * se imprimía cruda, y el profesional veía los asteriscos en pantalla.
 */
export const conNegritas = (texto: string): React.ReactNode[] => {
  const nodos: React.ReactNode[] = [];
  // (.+?) y no (.*?): un `****` suelto no debe producir una negrita vacía.
  const regex = /\*\*(.+?)\*\*/g;
  let ultimo = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = regex.exec(texto)) !== null) {
    if (m.index > ultimo) {
      nodos.push(<span key={`t-${i++}`}>{texto.substring(ultimo, m.index)}</span>);
    }
    nodos.push(
      <strong key={`b-${i++}`} className="font-semibold text-slate-900">{m[1]}</strong>
    );
    ultimo = regex.lastIndex;
  }
  if (ultimo < texto.length) {
    // Una negrita que se abrió y no se cerró: pasa cuando la respuesta viene
    // cortada. Se toma lo que queda como negrita en vez de dejar el "**" a la
    // vista, que era la última forma en que un asterisco llegaba a pantalla.
    const resto = texto.substring(ultimo);
    const abierta = resto.indexOf('**');
    if (abierta === -1) {
      nodos.push(<span key={`t-${i++}`}>{resto}</span>);
    } else {
      if (abierta > 0) nodos.push(<span key={`t-${i++}`}>{resto.slice(0, abierta)}</span>);
      const cola = resto.slice(abierta + 2);
      if (cola) {
        nodos.push(
          <strong key={`b-${i++}`} className="font-semibold text-slate-900">{cola}</strong>
        );
      }
    }
  }
  return nodos.length ? nodos : [texto];
};

/**
 * Parser de markdown a la medida: negritas, títulos, viñetas y pasos
 * numerados. Es lo que el modelo usa y nada más.
 *
 * ── Qué estaba roto (2026-12-29) ──────────────────────────────────────────
 *
 * Las respuestas salían con asteriscos crudos en pantalla. Eran tres fallas
 * distintas, y por eso unas negritas se veían bien y otras no:
 *
 *   1. Los pasos numerados ("1. **Evaluación inicial**: …") se imprimían tal
 *      cual: esa rama nunca llamó al resolvedor de negritas.
 *   2. Una viñeta con MÁS DE UNA negrita solo resolvía la primera. El código
 *      partía por "**" y daba por hecho que el trozo [1] era el título y el
 *      resto texto llano, así que "**TCC** y **activación conductual**"
 *      dejaba la segunda con sus asteriscos.
 *   3. Una línea que EMPIEZA en negrita ("**Conclusión**: …") se confundía
 *      con una viñeta, porque la detección miraba solo el primer "*". Se
 *      comía un asterisco y pintaba un bullet que el modelo no pidió.
 *
 * Ahora hay un solo camino para las negritas (conNegritas) y todas las ramas
 * pasan por él. La detección de viñeta exige un espacio después del marcador,
 * que es lo que distingue "* item" de "**negrita**".
 */
export const renderMarkdown = (text: string) => {
  const lines = text.split('\n');
  return lines.map((line, idx) => {
    const trimmed = line.trim();

    // Títulos. Acepta de # a ###### porque el modelo no es constante con el
    // nivel, y antes solo se reconocía ###.
    if (/^#{1,6}\s*\S/.test(trimmed)) {
      return (
        <h4 key={idx} className="text-sm font-bold text-charcoal-900 mt-3 mb-1 font-sans flex items-center">
          <Sparkles className="w-4 h-4 mr-1 text-toast-500 shrink-0" />
          <span>{conNegritas(trimmed.replace(/^#{1,6}\s*/, ''))}</span>
        </h4>
      );
    }

    // Viñetas. El espacio obligatorio tras "*" o "-" es lo que impide tomar
    // por viñeta una línea que solo empieza en negrita.
    const vineta = trimmed.match(/^[*-]\s+(.*)$/);
    if (vineta) {
      const content = vineta[1].trim();
      // Las que abren con un título en negrita llevan la barra lateral.
      const conTitulo = content.startsWith('**');
      return (
        <div
          key={idx}
          className={
            conTitulo
              ? 'ml-4 pl-2 border-l border-toast-200 py-1 flex items-start text-xs text-slate-700 leading-relaxed font-sans'
              : 'ml-4 pl-2 py-0.5 flex items-start text-xs text-slate-700 leading-relaxed font-sans'
          }
        >
          <span className="text-toast-400 mr-2">•</span>
          <div>{conNegritas(content)}</div>
        </div>
      );
    }

    // Pasos numerados: "1." o "1)".
    const paso = trimmed.match(/^(\d+[.)])\s*(.*)$/);
    if (paso) {
      return (
        <div key={idx} className="ml-4 pl-2 py-0.5 flex items-start text-xs text-slate-700 leading-relaxed font-sans">
          <span className="text-toast-500 font-bold mr-2 text-[11px] shrink-0">{paso[1]}</span>
          <div>{conNegritas(paso[2].trim())}</div>
        </div>
      );
    }

    if (trimmed === '') return <div key={idx} className="h-2" />;

    return (
      <p key={idx} className="text-slate-700 text-xs leading-relaxed mb-1.5 font-sans break-words">
        {conNegritas(trimmed)}
      </p>
    );
  });
};

export default function DrMindChat({ isOpen, onClose, selectedPatient }: DrMindChatProps) {
  const [messages, setMessages] = useState<MensajeDrMind[]>([mensajeDeBienvenida()]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorStatus, setErrorStatus] = useState<string | null>(null);
  /**
   * Conversaciones guardadas (2026-12-28). `null` es una conversación nueva que
   * todavía no existe en el servidor; se llena con el id que devuelve el primer
   * POST /message.
   *
   * El servidor solo guarda si el cuerpo TRAE la clave `conversationId`, así que
   * mandarla —aunque sea null— es lo que activa el guardado.
   */
  const [conversationId, setConversationId] = useState<string | null>(null);
  /** Qué se ve en el panel: la consulta o el menú de recientes. */
  const [vista, setVista] = useState<'chat' | 'chats'>('chat');
  /** Cargando una conversación vieja desde el servidor. */
  const [abriendo, setAbriendo] = useState(false);
  /**
   * Qué resúmenes están desplegados, por `idDelMensaje:indice`. Va aquí y no en
   * cada fuente porque las fuentes se vuelven a crear en cada render y perderían
   * el estado.
   */
  const [resumenesAbiertos, setResumenesAbiertos] = useState<Record<string, boolean>>({});
  
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  // Atajos. Están redactados SIN "este paciente" a propósito: el asistente ya
  // no recibe nada de la ficha abierta, y un atajo que lo dé por hecho produce
  // respuestas genéricas y la sensación de que el sistema ignoró el contexto.
  //
  // Cada uno se probó contra el buscador con ESTA redacción exacta el
  // 2026-12-29, y entre paréntesis va cuántos de los 8 artículos recuperados
  // traen resumen. Un atajo es una promesa de la plataforma, así que no se
  // agrega ninguno sin medirlo: reformular la frase cambia el resultado.
  //
  // El atajo de "Códigos CIE-10" se retiró ese mismo día. Era el peor caso
  // posible — el buscador devolvía CERO artículos para esa pregunta, así que
  // el botón que la plataforma ofrecía garantizaba la respuesta "la biblioteca
  // no aportó contenido". Ver el comentario de mensajeDeBienvenida.
  const promptSuggestions = [
    { label: "Escalas validadas para un cuadro", text: "¿Qué escalas psicométricas validadas me recomiendas para evaluar burnout laboral en personal de salud?" }, // 8/8
    { label: "Eficacia de una intervención", text: "¿Qué dice la evidencia sobre la eficacia de la terapia cognitivo-conductual en trastorno de ansiedad generalizada?" }, // 6/8
    { label: "Riesgo suicida en adolescentes", text: "¿Qué factores de riesgo de ideación suicida en adolescentes reporta la evidencia?" }, // 8/8
    { label: "Terapia por videollamada", text: "¿Qué efectividad tiene la psicoterapia por videollamada frente a la presencial?" } // 8/8
  ];

  /** Empezar de cero. No borra nada en el servidor: solo suelta el hilo actual. */
  const nuevaConsulta = () => {
    setMessages([mensajeDeBienvenida()]);
    setConversationId(null);
    setResumenesAbiertos({});
    setErrorStatus(null);
    setVista('chat');
  };

  /**
   * Abre una conversación guardada y la pinta tal como quedó, con las fuentes
   * de cada respuesta.
   *
   * Las conversaciones anteriores al 2026-12-28 se guardaron sin fuentes y
   * llegan con `fuentes: null`: se pintan igual, sin la sección de la
   * biblioteca. No es un error, es que ese dato no existía.
   */
  const abrirConversacion = async (id: string) => {
    setAbriendo(true);
    setErrorStatus(null);
    try {
      const conv = await obtenerConversacion(id);
      setMessages(
        conv.mensajes.map((m) => {
          const esAsistente = m.autor === 'asistente';
          const fuentes = esAsistente && Array.isArray(m.fuentes) ? m.fuentes : [];
          return {
            id: m.id,
            role: esAsistente ? 'assistant' : 'user',
            content: m.texto,
            timestamp: horaDe(m.enviadoEn),
            isClinicalInsight: fuentes.length > 0,
            fuentes,
            // Las referencias no se guardan (no sostienen la respuesta y se
            // pueden volver a buscar), así que una conversación reabierta no
            // las muestra.
            referencias: [],
          } as MensajeDrMind;
        }),
      );
      setConversationId(conv.id);
      setResumenesAbiertos({});
      setVista('chat');
    } catch (err) {
      // Si la quitó desde el teléfono mientras tenía el EHR abierto, la lista
      // está desactualizada: se dice y se vuelve al menú, que al remontarse
      // pide la lista otra vez.
      setErrorStatus(
        esConversacionInexistente(err)
          ? 'Esa consulta ya no está en tu lista.'
          : (err as Error).message || 'No se pudo abrir la consulta.',
      );
      if (esConversacionInexistente(err)) nuevaConsulta();
    } finally {
      setAbriendo(false);
    }
  };

  const handleSend = async (textToSend?: string) => {
    const query = textToSend || inputValue;
    if (!query.trim()) return;

    if (!textToSend) {
      setInputValue('');
    }

    const userMsgId = 'msg-' + Date.now();
    const newUserMsg: MensajeDrMind = {
      id: userMsgId,
      role: 'user',
      content: query,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages(prev => [...prev, newUserMsg]);
    setIsLoading(true);
    setErrorStatus(null);

    // ──────────────────────────────────────────────────────────────────────
    // Backend de Mind, no el servidor del EHR (cambio 2026-12-18)
    // ──────────────────────────────────────────────────────────────────────
    // Antes esto llamaba a `POST /api/chat` del propio server.ts del EHR, que
    // hablaba con Google Gemini —un tercero sin acuerdo para datos de salud
    // mental— y, si faltaba la clave, devolvía un simulador con texto enlatado
    // que parecía una respuesta real.
    //
    // Ahora va al backend Lambda, al MISMO endpoint que usa el modo
    // profesional de la app móvil, y ese endpoint responde apoyado en el RAG
    // clínico. Un solo asistente para los dos clientes.
    //
    // Y ya no se manda NADA del paciente: ni edad, ni género, ni convenio. Una
    // pregunta clínica escrita por el profesional no es dato de salud de
    // nadie, y así el asunto sale del alcance de la Ley 1581. Si el caso
    // importa, lo describe él en su pregunta.
    try {
      const response = await apiFetch('/api/staff/me/assistant/message', {
        method: 'POST',
        body: JSON.stringify({
          pregunta: query,
          // El backend recorta a sus últimos turnos; aquí se manda la
          // conversación sin el saludo de bienvenida, que no aporta contexto.
          //
          // Con `conversationId` el servidor IGNORA este historial y usa el que
          // tiene guardado —lo que de verdad se dijo—, así que esto solo cuenta
          // en el primer turno de una conversación nueva. Se sigue mandando
          // porque no cuesta nada y cubre el caso de que el guardado falle.
          historial: messages
            .filter(m => m.id !== 'welcome' && !m.id.startsWith('error-msg-'))
            .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', text: m.content })),
          // La clave tiene que ir SIEMPRE, aunque valga null: su presencia es lo
          // que le dice al servidor que guarde. Si se omite, no persiste nada.
          conversationId,
        })
      });

      if (!response.ok) {
        const detalle = await response.json().catch(() => ({}));
        throw new Error(detalle.error || `El asistente respondió con código ${response.status}.`);
      }

      const data = await response.json();

      const assistantMsg: MensajeDrMind = {
        id: 'msg-' + (Date.now() + 1),
        role: 'assistant',
        content: data.texto,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        // Se marca como hallazgo clínico cuando viene respaldado por la
        // biblioteca: es la diferencia que el profesional necesita ver de un
        // vistazo entre "esto está citado" y "esto es conocimiento general".
        isClinicalInsight: Array.isArray(data.fuentes) && data.fuentes.length > 0,
        fuentes: Array.isArray(data.fuentes) ? data.fuentes : [],
        referencias: Array.isArray(data.referencias) ? data.referencias : [],
        sinResumenes: !!data.sinResumenes,
        sinBiblioteca: !!data.buscadorCaido,
      };

      setMessages(prev => [...prev, assistantMsg]);

      // El id de la conversación nueva. Si el guardado falló del lado del
      // servidor, no viene y seguimos sin conversationId: la consulta funciona
      // igual, solo que no queda en la lista.
      if (typeof data.conversationId === 'string' && data.conversationId) {
        setConversationId(data.conversationId);
      }
    } catch (err: any) {
      console.error("Error al obtener respuesta de Dr.Mind:", err);
      setErrorStatus(err.message || "No se pudo establecer conexión.");

      // El texto dice la verdad: no hay simulador detrás. El anterior afirmaba
      // que "el simulador del servidor sigue activo", y eso invitaba a confiar
      // en una respuesta inventada.
      setMessages(prev => [...prev, {
        id: 'error-msg-' + Date.now(),
        role: 'assistant',
        content: `⚠️ **No pude responder.**\n\n${err.message || 'No hubo respuesta del servidor.'}\n\nNo hay una respuesta de reserva: prefiero no contestar antes que inventar algo. Vuelve a intentarlo en un momento.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }]);
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  // El menú de recientes ocupa el panel entero. Se monta y desmonta, así que
  // cada vez que se abre vuelve a pedir la lista — que es lo que se quiere:
  // puede haber cambiado desde el teléfono.
  if (vista === 'chats') {
    return (
      <div className="fixed inset-y-0 right-0 w-full sm:w-110 bg-slate-50 shadow-2xl z-50 border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-200">
        <DrMindChats
          onVolver={() => setVista('chat')}
          onNueva={nuevaConsulta}
          onElegir={abrirConversacion}
          conversacionAbierta={conversationId}
        />
      </div>
    );
  }

  return (
    <div className="fixed inset-y-0 right-0 w-full sm:w-110 bg-slate-50 shadow-2xl z-50 border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-200">

      {/* Drawer Header */}
      <div className="bg-gradient-to-r from-charcoal-900 to-charcoal-800 p-4 text-white flex items-center justify-between shadow-xs border-b border-toast-300">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center border border-white/20">
            <Bot className="w-6 h-6 text-toast-300 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="font-bold text-sm tracking-tight">Asistente Dr.Mind</h3>
              <span className="text-[9px] bg-charcoal-950 px-1.5 py-0.2 rounded-full font-mono uppercase font-bold text-white tracking-wider animate-pulse border border-toast-400/30">
                LLM Clinico
              </span>
            </div>
            {/* Decía "Ecovisualización Activa", que no significaba nada.
                Ahora dice de dónde salen las respuestas, que es lo único que
                el profesional necesita saber de un vistazo. */}
            <p className="text-[11px] text-toast-100 flex items-center mt-0.5">
              <Database className="w-3.5 h-3.5 mr-1" />
              Apoyado en la biblioteca científica
            </p>
          </div>
        </div>
        {/* Mis consultas · Nueva · Cerrar (2026-12-28). Los dos primeros son
            iconos con aria-label y no texto: en un panel de 440 px la cabecera
            no da para tres etiquetas sin apretar el título. */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => setVista('chats')}
            id="btn-drmind-mis-consultas"
            aria-label="Mis consultas"
            title="Mis consultas"
            className="text-slate-300 hover:text-white rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <MessagesSquare className="w-5 h-5" />
          </button>
          <button
            onClick={nuevaConsulta}
            id="btn-drmind-nueva"
            aria-label="Nueva consulta"
            title="Nueva consulta"
            className="text-slate-300 hover:text-white rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <MessageSquarePlus className="w-5 h-5" />
          </button>
          <button
            onClick={onClose}
            aria-label="Cerrar el asistente"
            className="text-slate-300 hover:text-white rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Aviso de privacidad (2026-12-18).
          Aquí había un banner que decía "Sintonizado con: <nombre del
          paciente>" y "Contexto Activo". Era cierto —se enviaban edad, género
          y convenio a Gemini— y ahora dejó de serlo: el asistente no recibe
          nada de la ficha. Un indicador que promete un contexto inexistente es
          peor que no tener indicador, porque el profesional confía en él y no
          escribe los datos que sí necesitaría la consulta. */}
      {selectedPatient && (
        <div className="bg-slate-100 border-b border-slate-200 p-3 px-4 flex items-start gap-2">
          <AlertCircle className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
          <p className="text-[11px] text-slate-600 leading-relaxed font-sans">
            El asistente <strong className="text-slate-800">no ve la ficha de {selectedPatient.name}</strong> ni ningún dato suyo.
            Si el caso es relevante, descríbelo en tu pregunta sin identificar a la persona.
          </p>
        </div>
      )}

      {/* Chat Messages Log */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">

        {/* Abriendo una consulta guardada. Va arriba y no reemplaza el hilo: así
            el profesional no ve el panel en blanco mientras llega. */}
        {abriendo && (
          <div className="flex items-center justify-center gap-2 text-xs text-slate-500 py-2">
            <Loader2 className="w-4 h-4 animate-spin text-toast-500" />
            Abriendo la consulta…
          </div>
        )}

        {messages.map((msg) => {
          const isAI = msg.role === 'assistant';
          return (
            <div key={msg.id} className={`flex gap-3 ${isAI ? 'justify-start' : 'justify-end'}`}>
              
              {/* Avatar Icon */}
              {isAI && (
                <div className="w-8 h-8 rounded-lg bg-toast-100 text-toast-500 flex items-center justify-center border border-toast-300 shrink-0">
                  <Bot className="w-5 h-5" />
                </div>
              )}

              {/* Message Bubble */}
              <div className="max-w-[85%] flex flex-col">
                <div className={`p-3.5 rounded-2xl border text-xs shadow-xs ${
                  isAI 
                    ? msg.isClinicalInsight
                      ? 'bg-white border-toast-200 rounded-tl-none text-slate-800 relative overflow-hidden' 
                      : 'bg-white border-slate-100 rounded-tl-none text-slate-800'
                    : 'bg-charcoal-900 hover:bg-charcoal-950 text-white rounded-tr-none border-charcoal-950 font-medium'
                }`}>
                  {/* Insight Marker Decoration */}
                  {isAI && msg.isClinicalInsight && (
                    <div className="absolute top-0 right-0 w-12 h-12 bg-toast-500/5 rotate-45 transform translate-x-6 -translate-y-6 flex items-start justify-center pr-2 pt-2">
                      <Sparkles className="w-3.5 h-3.5 text-toast-400 rotate-45" />
                    </div>
                  )}

                  {/* Body Content */}
                  <div className="space-y-1">
                    {msg.role === 'assistant' ? renderMarkdown(msg.content) : <p className="leading-relaxed">{msg.content}</p>}
                  </div>

                  {/* Lo que encontró la biblioteca.
                      El título dice "encontró", no "fuentes citadas", y es a
                      propósito: estos son los artículos que el buscador le
                      pasó al modelo, no necesariamente los que terminó usando.
                      A veces el propio modelo responde que ninguno servía —y
                      entonces verlos igual tiene valor, porque el profesional
                      juzga por su cuenta si alguno le sirve a él. */}
                  {isAI && msg.fuentes && msg.fuentes.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-slate-100">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center font-sans">
                        <Database className="w-3 h-3 mr-1" />
                        De la biblioteca ({msg.fuentes.length})
                      </p>
                      <ul className="space-y-2.5">
                        {msg.fuentes.map((f, i) => {
                          const clave = `${msg.id}:${i}`;
                          return (
                            <FuenteCitada
                              key={clave}
                              fuente={f}
                              abierta={!!resumenesAbiertos[clave]}
                              onAlternar={() => setResumenesAbiertos(p => ({ ...p, [clave]: !p[clave] }))}
                            />
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Lo demás que encontró el buscador. Va aparte y se dice que
                      no sostiene la respuesta. No se esconde: ocultarlas le
                      haría creer al profesional que la biblioteca no tiene nada
                      del tema, cuando sí tiene la referencia para que la busque
                      él. */}
                  {isAI && msg.referencias && msg.referencias.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-slate-100">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1 flex items-center font-sans">
                        <Database className="w-3 h-3 mr-1" />
                        Otras referencias ({msg.referencias.length})
                      </p>
                      <p className="text-[10px] text-slate-400 leading-snug font-sans mb-1.5">
                        {msg.referencias.every(f => !f.tieneResumen)
                          ? 'La biblioteca las tiene sin resumen, así que no respaldan nada de lo anterior.'
                          : 'Aparecieron en la búsqueda, pero no se usaron para responder.'}
                      </p>
                      <ul className="space-y-1.5">
                        {msg.referencias.map((f, i) => (
                          <li key={`${msg.id}:ref:${i}`} className="text-[11px] leading-snug font-sans">
                            <FichaArticulo fuente={f} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* El piso: la biblioteca contestó, pero de este tema solo
                      tiene fichas sin resumen, así que al modelo no se le pasó
                      ni un título y lo que respondió es conocimiento general. */}
                  {isAI && msg.sinResumenes && (
                    <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-start gap-1.5">
                      <AlertCircle className="w-3 h-3 text-amber-500 shrink-0 mt-0.5" />
                      <p className="text-[10px] text-amber-700 leading-snug font-sans">
                        De este tema la biblioteca solo tiene fichas, sin resumen. Esta respuesta es
                        conocimiento general y no sale de ningún artículo.
                      </p>
                    </div>
                  )}

                  {/* El buscador no respondió: la respuesta es conocimiento
                      general y el profesional tiene que saberlo. */}
                  {isAI && msg.sinBiblioteca && (
                    <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-start gap-1.5">
                      <AlertCircle className="w-3 h-3 text-amber-500 shrink-0 mt-0.5" />
                      <p className="text-[10px] text-amber-700 leading-snug font-sans">
                        La biblioteca científica no respondió. Esta respuesta no está respaldada por ningún artículo.
                      </p>
                    </div>
                  )}
                </div>

                {/* Time Badge */}
                <span className={`text-[10px] text-slate-400 mt-1 font-mono px-1 ${!isAI ? 'text-right' : 'text-left'}`}>
                  {msg.timestamp}
                </span>
              </div>

              {/* User Avatar */}
              {!isAI && (
                <div className="w-8 h-8 rounded-lg bg-toast-100 text-charcoal-900 flex items-center justify-center border border-toast-300 shrink-0">
                  <UserIcon className="w-4 h-4" />
                </div>
              )}

            </div>
          );
        })}

        {/* Loading Indicator */}
        {isLoading && (
          <div className="flex gap-3 justify-start">
            <div className="w-8 h-8 rounded-lg bg-toast-100 text-toast-500 flex items-center justify-center border border-toast-200 shrink-0">
              <Bot className="w-5 h-5 animate-spin" />
            </div>
            <div className="max-w-[80%] bg-white border border-slate-100 rounded-2xl rounded-tl-none p-4 text-xs text-slate-500 flex items-center space-x-2 shadow-xs">
              <Loader2 className="w-4 h-4 animate-spin text-toast-500" />
              <span>Dr.Mind está redactando análisis clínico...</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Suggested clinical actions based on active patient */}
      {selectedPatient && !isLoading && (
        <div className="bg-slate-100 border-t border-slate-200/50 p-3 space-y-1.5 shrink-0">
          <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1 px-1 flex items-center">
            <Sparkles className="w-3.5 h-3.5 mr-1 text-toast-500 animate-bounce" />
            Sugerencias de acción terapéutica ({selectedPatient.name}):
          </p>
          <div className="flex flex-col gap-1.5">
            {promptSuggestions.map((sug, sIndex) => (
              <button
                key={sIndex}
                onClick={() => handleSend(sug.text)}
                id={`btn-drmind-sug-${sIndex}`}
                className="text-left bg-white hover:bg-toast-50 border border-slate-200 hover:border-toast-300 text-xs text-slate-700 p-2 rounded-xl transition-all shadow-2xs font-medium cursor-pointer flex items-center justify-between group"
              >
                <span>{sug.label}</span>
                <span className="text-[10px] text-toast-500 font-bold opacity-0 group-hover:opacity-100 transition-opacity">Ejecutar →</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Chat Typing Input Area */}
      <div className="p-3 bg-white border-t border-slate-100 shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="flex items-center space-x-2"
        >
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Consúltame criterios, evoluciones..."
            className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs focus:ring-2 focus:ring-charcoal-900 focus:outline-hidden font-sans placeholder-slate-400"
          />
          
          <button
            type="submit"
            id="btn-drmind-send-chat"
            disabled={isLoading || !inputValue.trim()}
            className="bg-charcoal-900 hover:bg-charcoal-950 disabled:bg-slate-100 text-white p-3 rounded-xl disabled:text-slate-300 transition-colors shadow-xs cursor-pointer text-center flex items-center justify-center border border-charcoal-950"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
        <div className="text-[10px] text-slate-400 text-center mt-2 flex items-center justify-center">
          <Bot className="w-3 h-3 mr-1 text-toast-500" />
          <span>Inteligencia asertiva calibrada bajo HIPAA &amp; Ley 1581</span>
        </div>
      </div>

    </div>
  );
}
