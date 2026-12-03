import React, { useState } from 'react';
import { UserPlus, X, Copy, Check } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';

interface Colleague {
  id: string;
  name: string | null;
  email: string;
}

interface InviteToVideoSessionButtonProps {
  // Id REAL de la cita en Mind (appointment.id) — null mientras no hay
  // videollamada activa, el botón no se renderiza.
  appointmentId?: string | null;
}

/**
 * "Invitar a otro profesional" (decisión 2026-12-02, Oscar): el psicólogo
 * titular (o un CEO/DIRECTIVO) puede invitar a OTRO psicólogo de MindPsic a
 * esta sesión puntual (interconsulta, supervisión). Genera un link de larga
 * duración (ver invite-token en linea247-video-session.controller.js) que
 * se copia y se envía por fuera (Slack/WhatsApp/correo) — este componente no
 * lo envía, solo lo genera.
 */
const InviteToVideoSessionButton: React.FC<InviteToVideoSessionButtonProps> = ({ appointmentId }) => {
  const [open, setOpen] = useState(false);
  const [loadingColleagues, setLoadingColleagues] = useState(false);
  const [colleagues, setColleagues] = useState<Colleague[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!appointmentId) return null;

  const openModal = async () => {
    setOpen(true);
    setError(null);
    setInviteUrl(null);
    setSelectedId('');
    setLoadingColleagues(true);
    try {
      const res = await apiFetch('/api/users');
      const data = await res.json();
      const mindUserId = localStorage.getItem('mind_user')
        ? JSON.parse(localStorage.getItem('mind_user') || '{}')?.id
        : null;
      const list: Colleague[] = Array.isArray(data.users)
        ? data.users
            .filter((u: any) => u.role === 'ESPECIALISTA_B2B' && u.id !== mindUserId)
            .map((u: any) => ({ id: u.id, name: u.name, email: u.email }))
        : [];
      setColleagues(list);
    } catch {
      setError('No se pudo cargar la lista de profesionales.');
    } finally {
      setLoadingColleagues(false);
    }
  };

  const closeModal = () => {
    setOpen(false);
  };

  const generateInvite = async () => {
    if (!selectedId) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/appointments/${appointmentId}/video-session/invite-token`, {
        method: 'POST',
        body: JSON.stringify({ invitedUserId: selectedId }),
      });
      const data = await res.json();
      if (!res.ok || !data.inviteToken) {
        setError(data.error || 'No se pudo generar la invitación.');
        return;
      }
      const baseUrl = (import.meta.env.VITE_TELEMEDICINE_URL || 'https://mindhealthips.com/').replace(/\/$/, '');
      setInviteUrl(`${baseUrl}/appointment-sessions/${appointmentId}?token=${encodeURIComponent(data.inviteToken)}`);
    } catch {
      setError('Error de conexión al generar la invitación.');
    } finally {
      setGenerating(false);
    }
  };

  const copyLink = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* el navegador puede negar el portapapeles; el link sigue visible para copiar a mano */ }
  };

  return (
    <>
      <button
        onClick={openModal}
        className="absolute top-2 right-28 z-10 bg-stone-900 text-white text-xs px-3 py-1 rounded-lg hover:bg-stone-700 transition cursor-pointer inline-flex items-center gap-1.5"
      >
        <UserPlus className="h-3.5 w-3.5" /> Invitar a otro profesional
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 overflow-y-auto p-4">
          <div className="my-auto w-full max-w-md rounded-2xl bg-white shadow-xl p-6 text-left">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-slate-900">Invitar a otro profesional</h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {!inviteUrl && (
              <>
                <p className="text-xs text-slate-500 mb-3">
                  El invitado recibirá acceso a esta sesión puntual (interconsulta o supervisión), con el mismo
                  margen de entrada que el paciente.
                </p>
                {loadingColleagues ? (
                  <p className="text-xs text-slate-400">Cargando profesionales…</p>
                ) : (
                  <select
                    value={selectedId}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm mb-3"
                  >
                    <option value="">Selecciona un profesional…</option>
                    {colleagues.map((c) => (
                      <option key={c.id} value={c.id}>{c.name || c.email}</option>
                    ))}
                  </select>
                )}
                {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
                <button
                  onClick={generateInvite}
                  disabled={!selectedId || generating}
                  className="w-full rounded-lg bg-charcoal-900 text-white text-sm font-semibold py-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {generating ? 'Generando…' : 'Generar enlace de invitación'}
                </button>
              </>
            )}

            {inviteUrl && (
              <>
                <p className="text-xs text-slate-500 mb-2">
                  Copia este enlace y envíalo al profesional invitado (WhatsApp, correo, lo que prefieras):
                </p>
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={inviteUrl}
                    onFocus={(e) => e.target.select()}
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700"
                  />
                  <button
                    onClick={copyLink}
                    className="shrink-0 rounded-lg bg-charcoal-900 text-white p-2 cursor-pointer"
                    title="Copiar enlace"
                  >
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default InviteToVideoSessionButton;
