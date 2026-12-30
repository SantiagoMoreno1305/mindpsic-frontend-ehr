import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/apiClient';

// Definimos las propiedades que recibirá el componente (TypeScript)
interface VideollamadaProps {
  // Flujo LEGADO: sala fija sin cita real detrás (ej. "Espejo Clínico" de
  // AdminPortal, que monitorea una sala admin fija, no una cita puntual).
  // Se ignoran si se pasa `appointmentId`.
  pacienteId?: string;
  salaId?: string;
  tokenSesion?: string;
  // Correo del usuario logueado en el EHR — MindHealth usa las mismas
  // credenciales, así que se lo pasamos por query param para que su propio
  // login precargue el campo de correo (nunca la contraseña).
  emailUsuario?: string;
  // Flujo NUEVO (2026-12-02): id REAL de la cita en Mind, modalidad Virtual.
  // En vez de armar la URL a mano, se pide un handoff token server-side
  // (POST /api/appointments/:id/video-session/handoff-token) y se entra a la
  // sala privada dedicada a esa cita (10 min antes / 90 min después de la
  // hora agendada, analítica de ingreso) — ver
  // linea247-video-session.controller.js. Tiene prioridad sobre `salaId`.
  appointmentId?: string;
  // La ventana flotante (SesionFlotante) ya fija el tamaño: ocupar todo su contenedor en vez de 600 px.
  llenar?: boolean;
}

const VideollamadaVercel: React.FC<VideollamadaProps> = ({ pacienteId, salaId, tokenSesion, emailUsuario, appointmentId, llenar }) => {
  const alto = llenar ? 'h-full' : 'h-[600px]';
  // Construimos la URL dinámica hacia tu Vercel (o usamos import.meta.env.VITE_TELEMEDICINE_URL si existe)
  const baseUrl = (import.meta.env.VITE_TELEMEDICINE_URL || 'https://mindhealthips.com/').replace(/\/$/, '');
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  useEffect(() => {
    if (!appointmentId) {
      setHandoffUrl(null);
      setHandoffError(null);
      return;
    }
    let cancelled = false;
    setHandoffUrl(null);
    setHandoffError(null);
    apiFetch(`/api/appointments/${appointmentId}/video-session/handoff-token`, { method: 'POST' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !data.handoffToken) {
          setHandoffError(data.error || 'No se pudo abrir la videollamada.');
          return;
        }
        setHandoffUrl(`${baseUrl}/appointment-sessions/${appointmentId}?token=${encodeURIComponent(data.handoffToken)}`);
      })
      .catch(() => {
        if (!cancelled) setHandoffError('Error de conexión al abrir la videollamada.');
      });
    return () => { cancelled = true; };
  }, [appointmentId, baseUrl]);

  if (appointmentId) {
    if (handoffError) {
      return (
        <div className={`w-full ${alto} rounded-xl overflow-hidden border border-gray-800 bg-[#FAF6F3] flex items-center justify-center p-6 text-center text-sm text-stone-600`}>
          {handoffError}
        </div>
      );
    }
    if (!handoffUrl) {
      return (
        <div className={`w-full ${alto} rounded-xl overflow-hidden border border-gray-800 bg-[#FAF6F3] flex items-center justify-center text-sm text-stone-500`}>
          Preparando la sala…
        </div>
      );
    }
  }

  const urlLegado = `${baseUrl}/?paciente=${pacienteId || ''}&room=${salaId || ''}&token=${tokenSesion || ''}${emailUsuario ? `&email=${encodeURIComponent(emailUsuario)}` : ''}`;
  const urlVercel = appointmentId && handoffUrl ? handoffUrl : urlLegado;

  return (
    <div className={`w-full ${alto} rounded-xl overflow-hidden border border-gray-800 bg-[#FAF6F3]`}>
      <iframe
        src={urlVercel}
        width="100%"
        height="100%"
        allow="camera; microphone; display-capture; fullscreen"
        className="border-none w-full h-full"
        title="Conectar con plataforma MindHealth"
      />
    </div>
  );
};

export default VideollamadaVercel;
