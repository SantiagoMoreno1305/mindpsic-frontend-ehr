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
  ChevronUp
} from 'lucide-react';
import { ChatMessage, Patient } from '../types';
import { apiFetch } from '../lib/apiClient';

/**
 * Artículo de la biblioteca científica de MindPsic (~3.800 con DOI). Lo
 * devuelve el backend junto a la respuesta, y sale del BUSCADOR, no de lo que
 * el modelo diga que citó: si el modelo se inventara un DOI dentro del texto,
 * esta lista seguiría siendo real.
 */
interface FuenteCientifica {
  titulo: string;
  doi: string | null;
  anio: string | number | null;
  /** Nombre de la revista. Puede faltar, igual que el DOI. */
  revista?: string | null;
  /**
   * El índice NO guarda el texto completo de los artículos: guarda la ficha y,
   * cuando hay, un resumen. Casi la mitad de los resultados viene sin ninguno, y
   * en ese caso es una referencia para buscarla aparte, no una fuente que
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

export default function DrMindChat({ isOpen, onClose, selectedPatient }: DrMindChatProps) {
  const [messages, setMessages] = useState<MensajeDrMind[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: 'Soy **Dr.Mind**, el asistente clínico de MindPsic. Respondo apoyándome en la biblioteca científica de la plataforma (unos 3.800 artículos con DOI) y te muestro cuáles usé.\n\nPregúntame por escalas, criterios CIE-10/DSM-5 o evidencia de una intervención. No recibo datos de tus pacientes: si el caso importa, descríbelo tú sin identificar a nadie.',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }
  ]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorStatus, setErrorStatus] = useState<string | null>(null);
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
  const promptSuggestions = [
    { label: "Escalas para un cuadro", text: "¿Qué escalas psicométricas validadas me recomiendas para evaluar burnout laboral en personal de salud?" },
    { label: "Evidencia de una intervención", text: "¿Qué dice la evidencia sobre la eficacia de la terapia cognitivo-conductual en trastorno de ansiedad generalizada?" },
    { label: "Códigos CIE-10", text: "¿Cuáles son los códigos CIE-10 más usados para cuadros de ansiedad asociados a estrés laboral?" }
  ];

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
          historial: messages
            .filter(m => m.id !== 'welcome' && !m.id.startsWith('error-msg-'))
            .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', text: m.content })),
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

  // Simple and ultra-resilient custom Markdown Parser for bold text, listings, bullet points and checklists
  const renderMarkdown = (text: string) => {
    const lines = text.split('\n');
    return lines.map((line, idx) => {
      let trimmed = line.trim();
      // Headers ###
      if (trimmed.startsWith('###')) {
        return (
          <h4 key={idx} className="text-sm font-bold text-charcoal-900 mt-3 mb-1 font-sans flex items-center">
            <Sparkles className="w-4 h-4 mr-1 text-toast-500" />
            {trimmed.replace('###', '').trim()}
          </h4>
        );
      }
      
      // Bold bullet points * **Title:** Text or list item with check
      if (trimmed.startsWith('*') || trimmed.startsWith('-')) {
        let content = trimmed.substring(1).trim();
        // Check if has bold inside **Title:**
        if (content.startsWith('**') && content.includes('**')) {
          const parts = content.split('**');
          // parts[1] is bold title, parts[2] is remainder text
          return (
            <div key={idx} className="ml-4 pl-2 border-l border-toast-200 py-1 flex items-start text-xs text-slate-700 leading-relaxed font-sans">
              <span className="text-toast-400 mr-2">•</span>
              <div>
                <strong className="text-slate-900 font-semibold">{parts[1]}</strong>
                <span>{parts.slice(2).join('**')}</span>
              </div>
            </div>
          );
        }
        return (
          <div key={idx} className="ml-4 pl-2 py-0.5 flex items-start text-xs text-slate-700 leading-relaxed font-sans">
            <span className="text-toast-400 mr-2">•</span>
            <span>{content}</span>
          </div>
        );
      }

      // Check for simple listing 1. 2. 3.
      if (trimmed.match(/^\d+\./)) {
        return (
          <div key={idx} className="ml-4 pl-2 py-0.5 flex items-start text-xs text-slate-700 leading-relaxed font-sans">
            <span className="text-toast-500 font-bold mr-2 text-[11px]">{trimmed.match(/^\d+\./)?.[0]}</span>
            <span>{trimmed.replace(/^\d+\./, '').trim()}</span>
          </div>
        );
      }

      // Default paragraph, replacing bold matches safely
      if (trimmed === '') return <div key={idx} className="h-2" />;

      let content = trimmed;
      // Match all occurrences of **text**
      const regex = /\*\*(.*?)\*\*/g;
      let match;
      const elements = [];
      let lastIndex = 0;
      let i = 0;

      while ((match = regex.exec(content)) !== null) {
        if (match.index > lastIndex) {
          elements.push(<span key={`text-${i}`}>{content.substring(lastIndex, match.index)}</span>);
          i++;
        }
        elements.push(<strong key={`bold-${i}`} className="font-semibold text-slate-900">{match[1]}</strong>);
        i++;
        lastIndex = regex.lastIndex;
      }

      if (lastIndex < content.length) {
        elements.push(<span key={`text-${i}`}>{content.substring(lastIndex)}</span>);
      }

      return (
        <p key={idx} className="text-slate-700 text-xs leading-relaxed mb-1.5 font-sans break-words">
          {elements.length > 0 ? elements : content}
        </p>
      );
    });
  };

  if (!isOpen) return null;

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
        <button
          onClick={onClose}
          className="text-slate-300 hover:text-white rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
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
