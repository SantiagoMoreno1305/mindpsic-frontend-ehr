import { useState, useEffect, useRef } from 'react';
import { BackendAppointment } from '../types';
import { getApiBase } from '../lib/apiClient';

export function useAppointments(token: string | null) {
  const [appointments, setAppointments] = useState<BackendAppointment[]>([]);
  // `loading` solo cubre la carga INICIAL (antes de tener cualquier dato) —
  // las pantallas que lo usan para bloquear toda la vista con un loader de
  // pantalla completa deben dejar de hacerlo una vez hubo un primer fetch.
  // `refreshing` es para cualquier refetch posterior (cambiar de pestaña,
  // evento de cita nueva, etc.) — pensado para un loading local (p. ej. un
  // skeleton solo del calendario), nunca para tapar toda la página.
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedOnce = useRef(false);

  const fetchAppointments = async () => {
    if (!token) {
      setLoading(false);
      return;
    }
    if (hasLoadedOnce.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const apiBase = getApiBase();
      const res = await fetch(`${apiBase}/api/appointments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Error al obtener citas');
      const data = await res.json();
      let uniqueAppointments = [];
      if (Array.isArray(data)) {
        console.log('🗓️ TODAS las citas recibidas en el calendario:', data);
        uniqueAppointments = Array.from(new Map(data.map((app: any) => [app.id, app])).values());
      }
      setAppointments(uniqueAppointments);
    } catch (err: any) {
      setError(err.message);
    } finally {
      hasLoadedOnce.current = true;
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchAppointments();
  }, [token]);

  return { appointments, loading, refreshing, error, refetch: fetchAppointments };
}
