import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiClient';

type Professional = { id: string; name: string; enabled: boolean };
type Patient = { id: string; firstName: string; lastName: string; documentId: string; homeVisitEnabled: boolean; companyId: string | null };
type Visit = { id: string; status: string; startsAt: string; endsAt: string; patientId: string; patientName?: string; professionalId: string; professionalName?: string;
  departedAt: string | null; arrivedAt: string | null; finishedAt: string | null; positionAgeSeconds: number | null; trackingMinutesLeft: number | null };
type Incident = { id: string; visitId: string; kind: string; reason: string | null; status: string; resolution: string | null; createdAt: string };
type Block = { id: string; professionalId: string; startsAt: string; endsAt: string; active: boolean };
type RiskAlert = { id: string; summary: string; source: string; validUntil: string };

async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const res = await apiFetch(`/api/home-visits${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data as T;
}
function fmt(value: string) { return new Date(value).toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }); }
function isoBogota(value: string) { return new Date(`${value}:00-05:00`).toISOString(); }

export default function HomeVisitsPanel() {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [riskAlerts, setRiskAlerts] = useState<Record<string, RiskAlert[]>>({});
  const [date, setDate] = useState('');
  const [query, setQuery] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [v, i, p] = await Promise.all([
        call<Visit[]>(`/admin/visits${date ? `?date=${date}` : ''}`),
        call<Incident[]>('/admin/incidents?status=PENDIENTE'),
        call<Professional[]>('/admin/professionals'),
      ]);
      setVisits(v); setIncidents(i); setProfessionals(p); setError('');
    } catch (e) { setError((e as Error).message); }
  }, [date]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (query.trim().length < 2) { setPatients([]); return; }
    const timer = window.setTimeout(() => { void call<Patient[]>(`/admin/patients?q=${encodeURIComponent(query)}`).then(setPatients).catch((e) => setError(e.message)); }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => { if (!professionalId) { setBlocks([]); return; }
    void call<Block[]>(`/admin/blocks?professionalId=${encodeURIComponent(professionalId)}`).then(setBlocks).catch((e) => setError(e.message));
  }, [professionalId]);

  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true); setError(''); setNotice('');
    try { await work(); setNotice(message); await load();
      if (professionalId) setBlocks(await call<Block[]>(`/admin/blocks?professionalId=${encodeURIComponent(professionalId)}`));
      if (query.trim().length >= 2) setPatients(await call<Patient[]>(`/admin/patients?q=${encodeURIComponent(query)}`));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const confirmAction = (message: string) => window.confirm(message);
  const reason = (title: string) => { const text = window.prompt(title); return text && text.trim().length >= 5 ? text.trim() : null; };

  return <div className="max-w-6xl mx-auto p-5 space-y-6 text-left text-slate-900">
    <header><h1 className="text-2xl font-bold">Psicólogo a domicilio · piloto Bogotá</h1>
      <p className="text-sm text-slate-600">Operación de visitas, disponibilidad e incidencias. Sin cobro ni consumo de cupos.</p></header>
    {error && <div role="alert" className="rounded bg-red-50 border border-red-200 p-3 text-sm text-red-800">{error}</div>}
    {notice && <div role="status" className="rounded bg-green-50 border border-green-200 p-3 text-sm text-green-800">{notice}</div>}

    <section className="bg-white border rounded-xl p-4 space-y-3">
      <h2 className="font-bold">Incidencias y emergencias pendientes ({incidents.length})</h2>
      {incidents.length === 0 && <p className="text-sm text-slate-500">No hay incidencias pendientes.</p>}
      {incidents.map((item) => <div key={item.id} className={`border rounded p-3 text-sm ${item.kind === 'EMERGENCIA' ? 'border-red-300 bg-red-50' : ''}`}>
        <div className="font-bold">{item.kind === 'EMERGENCIA' ? 'Emergencia' : 'No puede asistir'} · {fmt(item.createdAt)}</div>
        <div>Visita {item.visitId} · {item.reason || 'Sin motivo adicional'}</div>
        {item.kind === 'NO_PUEDE_ASISTIR' ? <p className="mt-2 text-sm">Reasigna o cancela la visita en la agenda operativa.</p> : <button disabled={busy} className="mt-2 px-3 py-1.5 rounded bg-slate-900 text-white" onClick={() => {
          const resolution = reason('Registra la acción tomada (mínimo 5 caracteres)');
          if (resolution) void run(() => call(`/admin/incidents/${item.id}`, 'PATCH', { resolution }), 'Incidencia atendida.');
        }}>Registrar atención</button>}
      </div>)}
    </section>

    <section className="bg-white border rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3"><h2 className="font-bold">Agenda operativa</h2>
        <label className="text-sm">Fecha <input className="border rounded p-1 ml-1" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <button className="border rounded px-3 py-1 text-sm" onClick={() => void load()}>Actualizar</button></div>
      <div className="overflow-x-auto"><table className="min-w-full text-sm"><thead><tr className="border-b text-left"><th>Fecha</th><th>Estado</th><th>Paciente</th><th>Profesional</th><th>Acciones</th></tr></thead><tbody>
        {visits.map((v) => <tr key={v.id} className="border-b"><td className="py-2">{fmt(v.startsAt)}</td><td>{v.status.replaceAll('_', ' ')}
          {v.status === 'EN_DESPLAZAMIENTO' && (v.positionAgeSeconds == null || v.positionAgeSeconds > 60) && <span className="block text-amber-700">Posición antigua</span>}
          {v.status === 'EN_DESPLAZAMIENTO' && v.trackingMinutesLeft != null && v.trackingMinutesLeft <= 15 && <span className="block text-red-700">Seguimiento vence en {v.trackingMinutesLeft} min</span>}
          {v.status === 'FINALIZADA' && <span className="block text-amber-700">DAP pendiente</span>}
        </td><td>{v.patientName || v.patientId}</td>
          <td>{v.professionalName || professionals.find((p) => p.id === v.professionalId)?.name || v.professionalId}</td><td className="space-x-2">
            {['AGENDADA', 'ESPERANDO_REPROGRAMACION', 'EN_DESPLAZAMIENTO'].includes(v.status) && <button className="underline" disabled={busy} onClick={() => {
              const selected = window.prompt(`ID del nuevo profesional:\n${professionals.filter((p) => p.enabled).map((p) => `${p.name}: ${p.id}`).join('\n')}`);
              const why = selected && reason('Motivo de reasignación');
              if (selected && why) void run(() => call(`/admin/visits/${v.id}/reassign`, 'POST', { professionalId: selected.trim(), reason: why }), 'Visita reasignada.');
            }}>Reasignar</button>}
            {['AGENDADA', 'ESPERANDO_REPROGRAMACION', 'EN_DESPLAZAMIENTO', 'LLEGO'].includes(v.status) && <button className="underline text-red-700" disabled={busy} onClick={() => {
              if (!confirmAction('¿Cancelar esta visita y avisar al paciente?')) return;
              const why = reason('Motivo de cancelación');
              if (why) void run(() => call(`/admin/visits/${v.id}/cancel`, 'POST', { reason: why }), 'Visita cancelada.');
            }}>Cancelar</button>}
          </td></tr>)}
      </tbody></table></div>
    </section>

    <div className="grid md:grid-cols-2 gap-5">
      <section className="bg-white border rounded-xl p-4 space-y-3"><h2 className="font-bold">Profesionales y bloques</h2>
        <select className="border rounded p-2 w-full" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}><option value="">Selecciona un profesional</option>
          {professionals.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.enabled ? 'Habilitado' : 'No habilitado'}</option>)}</select>
        {professionalId && <>
          <button className="border rounded px-3 py-1.5 text-sm" disabled={busy} onClick={() => {
            const p = professionals.find((x) => x.id === professionalId)!;
            void run(() => call(`/admin/professionals/${p.id}`, 'PATCH', { enabled: !p.enabled }), 'Profesional actualizado.');
          }}>{professionals.find((p) => p.id === professionalId)?.enabled ? 'Deshabilitar profesional' : 'Habilitar profesional'}</button>
          <div className="flex flex-wrap gap-2 items-end text-sm">
            <label>Inicio Bogotá<input className="block border rounded p-2" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>Fin Bogotá<input className="block border rounded p-2" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <button className="bg-slate-900 text-white rounded px-3 py-2" disabled={busy || !from || !to} onClick={() => void run(() =>
              call('/admin/blocks', 'POST', { professionalId, startsAt: isoBogota(from), endsAt: isoBogota(to) }), 'Bloque creado.')}>Agregar bloque</button>
          </div>
          {blocks.map((b) => <div key={b.id} className="flex justify-between border rounded p-2 text-sm"><span>{fmt(b.startsAt)} – {fmt(b.endsAt)} · {b.active ? 'Activo' : 'Inactivo'}</span>
            <button className="underline" disabled={busy} onClick={() => void run(() => call(`/admin/blocks/${b.id}`, 'PATCH', { active: !b.active }), 'Bloque actualizado.')}>{b.active ? 'Desactivar' : 'Activar'}</button></div>)}
        </>}
      </section>
      <section className="bg-white border rounded-xl p-4 space-y-3"><h2 className="font-bold">Habilitar pacientes</h2>
        <input className="border rounded p-2 w-full" placeholder="Nombre o documento" value={query} onChange={(e) => setQuery(e.target.value)} />
        {patients.map((p) => <div key={p.id} className="border rounded p-2 text-sm space-y-2"><div className="flex justify-between gap-2"><span>{p.firstName} {p.lastName} · {p.documentId}</span>
          <button className="underline" disabled={busy} onClick={() => void run(() => call(`/admin/patients/${p.id}`, 'PATCH', { enabled: !p.homeVisitEnabled }), 'Paciente actualizado.')}>{p.homeVisitEnabled ? 'Deshabilitar' : 'Habilitar'}</button></div>
          <div className="flex gap-3"><button className="underline" onClick={() => void call<RiskAlert[]>(`/admin/patients/${p.id}/alerts`).then((list) => setRiskAlerts((old) => ({ ...old, [p.id]: list }))).catch((e) => setError(e.message))}>Ver alertas autorizadas</button>
            <button className="underline" disabled={busy} onClick={() => { const summary = reason('Resumen de riesgo para el profesional visitante');
              const source = summary && reason('Fuente de la alerta (por ejemplo, equipo tratante)');
              if (summary && source) void run(async () => { await call(`/admin/patients/${p.id}/alerts`, 'POST', {
                summary, source, validUntil: new Date(Date.now() + 30 * 86400000).toISOString(),
              }); const list = await call<RiskAlert[]>(`/admin/patients/${p.id}/alerts`); setRiskAlerts((old) => ({ ...old, [p.id]: list })); }, 'Alerta autorizada por 30 días.');
            }}>Autorizar alerta (30 días)</button></div>
          {riskAlerts[p.id]?.map((alert) => <div key={alert.id} className="border-l-2 border-amber-500 pl-2 flex justify-between gap-3"><span>{alert.summary} · {alert.source} · hasta {fmt(alert.validUntil)}</span>
            <button className="underline" onClick={() => void run(async () => { await call(`/admin/alerts/${alert.id}/revoke`, 'PATCH');
              const list = await call<RiskAlert[]>(`/admin/patients/${p.id}/alerts`); setRiskAlerts((old) => ({ ...old, [p.id]: list })); }, 'Alerta revocada.')}>Revocar</button></div>)}
        </div>)}
      </section>
    </div>
  </div>;
}
