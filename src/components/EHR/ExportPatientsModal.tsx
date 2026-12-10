/**
 * ExportPatientsModal.tsx
 *
 * "Exportar" en Pacientes — a diferencia del reporte fijo de Directorio
 * Clínico (AdminPortal > Facturación y RIPS, centrado en agendamientos para
 * facturación), este modal genera un Excel "a gusto": el usuario elige qué
 * columnas del propio listado de pacientes quiere en el archivo, con los
 * mismos filtros (convenio/psicólogo/estado) que ya tenía puestos en la
 * tabla, editables antes de descargar. Vive en PacientesPanel.tsx, no en
 * AdminPortal, para que cualquier rol que pueda ver "Pacientes" (incluido
 * ESPECIALISTA_B2B) lo tenga disponible, no solo CEO/DIRECTIVO.
 */
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import * as XLSX from 'xlsx-js-style';
import { X, Download, Loader2 } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { PATIENT_STATUS_LABELS } from './CreatePatientModal';
import type { BackendPatient } from '../../types';

interface CompanyOption {
  id: string;
  name: string;
}
interface SpecialistOption {
  id: string;
  name: string;
}

interface ExportPatientsModalProps {
  isOpen: boolean;
  onClose: () => void;
  companies: CompanyOption[];
  specialists: SpecialistOption[];
  statusOptions: { value: string; label: string }[];
  // Filtros YA puestos en la tabla de Pacientes al abrir este modal — se
  // precargan como punto de partida, pero se pueden cambiar acá sin afectar
  // la tabla de atrás.
  initialCompanyId: string;
  initialPsychologistId: string;
  initialStatus: string;
}

type ColumnKey =
  | 'nombres' | 'apellidos' | 'documento' | 'historia' | 'convenio' | 'tipoConvenio'
  | 'profesional' | 'especialidad' | 'telefono' | 'telefonoAlt' | 'email' | 'estado'
  | 'consultaExterna' | 'fechaNacimiento' | 'eps' | 'regimen' | 'direccion'
  | 'ciudadResidencia' | 'departamentoResidencia' | 'ultimaCita' | 'ultimoEstadoCita';

const COLUMN_CATALOG: { key: ColumnKey; label: string; width: number; defaultChecked: boolean }[] = [
  { key: 'nombres', label: 'Nombres', width: 16, defaultChecked: true },
  { key: 'apellidos', label: 'Apellidos', width: 18, defaultChecked: true },
  { key: 'documento', label: 'Documento', width: 18, defaultChecked: true },
  { key: 'historia', label: 'Historia clínica', width: 16, defaultChecked: true },
  { key: 'convenio', label: 'Convenio', width: 20, defaultChecked: true },
  { key: 'tipoConvenio', label: 'Tipo de convenio', width: 16, defaultChecked: false },
  { key: 'profesional', label: 'Profesional asignado', width: 22, defaultChecked: true },
  { key: 'especialidad', label: 'Especialidad', width: 18, defaultChecked: false },
  { key: 'telefono', label: 'Teléfono', width: 15, defaultChecked: true },
  { key: 'telefonoAlt', label: 'Teléfono alternativo', width: 15, defaultChecked: false },
  { key: 'email', label: 'Correo', width: 26, defaultChecked: true },
  { key: 'estado', label: 'Estado', width: 16, defaultChecked: true },
  { key: 'consultaExterna', label: 'Consulta externa', width: 14, defaultChecked: false },
  { key: 'fechaNacimiento', label: 'Fecha de nacimiento', width: 16, defaultChecked: false },
  { key: 'eps', label: 'EPS', width: 18, defaultChecked: false },
  { key: 'regimen', label: 'Régimen de salud', width: 16, defaultChecked: false },
  { key: 'direccion', label: 'Dirección de residencia', width: 26, defaultChecked: false },
  { key: 'ciudadResidencia', label: 'Ciudad de residencia', width: 18, defaultChecked: false },
  { key: 'departamentoResidencia', label: 'Departamento de residencia', width: 18, defaultChecked: false },
  { key: 'ultimaCita', label: 'Fecha última cita', width: 16, defaultChecked: false },
  { key: 'ultimoEstadoCita', label: 'Estado última cita', width: 16, defaultChecked: false },
];

function formatDate(value?: string | null): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('es-CO');
}

function columnValue(p: BackendPatient, key: ColumnKey): string | number {
  switch (key) {
    case 'nombres': return p.firstName || '';
    case 'apellidos': return p.lastName || '';
    case 'documento': return [p.documentType, p.documentId].filter(Boolean).join(' ');
    case 'historia': return p.recordNumber || '';
    case 'convenio': return p.corporateClient || 'Sin convenio';
    case 'tipoConvenio': return p.agreementType || '';
    case 'profesional': return p.psychologist?.name || '';
    case 'especialidad': return p.specialtyName || '';
    case 'telefono': return p.phone || '';
    case 'telefonoAlt': return p.phoneAlternativo || '';
    case 'email': return p.email || '';
    case 'estado': return (p.status && PATIENT_STATUS_LABELS[p.status]) || p.status || '';
    case 'consultaExterna': return p.isConsultaExterna ? 'Sí' : 'No';
    case 'fechaNacimiento': return formatDate(p.birthDate);
    case 'eps': return p.epsNombre || '';
    case 'regimen': return p.regimenSalud || '';
    case 'direccion': return p.direccionResidencia || '';
    case 'ciudadResidencia': return p.ciudadResidencia || '';
    case 'departamentoResidencia': return p.departamentoResidencia || '';
    case 'ultimaCita': return formatDate(p.lastAppointmentDate);
    case 'ultimoEstadoCita': return p.lastAppointmentStatus || '';
    default: return '';
  }
}

export default function ExportPatientsModal({
  isOpen, onClose, companies, specialists, statusOptions,
  initialCompanyId, initialPsychologistId, initialStatus,
}: ExportPatientsModalProps) {
  const [companyId, setCompanyId] = useState(initialCompanyId);
  const [psychologistId, setPsychologistId] = useState(initialPsychologistId);
  const [status, setStatus] = useState(initialStatus);
  const [selectedColumns, setSelectedColumns] = useState<Set<ColumnKey>>(
    () => new Set(COLUMN_CATALOG.filter((c) => c.defaultChecked).map((c) => c.key))
  );
  const [generating, setGenerating] = useState(false);

  if (!isOpen) return null;

  function toggleColumn(key: ColumnKey) {
    setSelectedColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function handleGenerate() {
    if (selectedColumns.size === 0) {
      toast.error('Elige al menos una columna para exportar.');
      return;
    }
    setGenerating(true);
    try {
      const params = new URLSearchParams();
      if (companyId) params.set('companyId', companyId);
      if (psychologistId) params.set('psychologistId', psychologistId);
      if (status) params.set('status', status);

      // Sin page/limit: el backend devuelve el arreglo plano completo que
      // matchea el filtro (comportamiento histórico de este endpoint, ver
      // listPatients en patient.controller.js) — acá se quiere TODO lo
      // filtrado, no una página.
      const res = await apiFetch(`/api/patients?${params.toString()}`);
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error((data && data.error) || 'No se pudo generar el listado.');
        return;
      }
      const rows: BackendPatient[] = Array.isArray(data) ? data : [];
      if (rows.length === 0) {
        toast.error('No hay pacientes que coincidan con los filtros seleccionados.');
        return;
      }

      const columns = COLUMN_CATALOG.filter((c) => selectedColumns.has(c.key));
      const filterLabels: string[] = [];
      if (companyId) filterLabels.push(`Convenio: ${companies.find((c) => c.id === companyId)?.name || companyId}`);
      if (psychologistId) filterLabels.push(`Psicólogo: ${specialists.find((s) => s.id === psychologistId)?.name || psychologistId}`);
      if (status) filterLabels.push(`Estado: ${statusOptions.find((s) => s.value === status)?.label || status}`);

      const TITLE_ROW = 0;
      const SUBTITLE_ROW = 1;
      const HEADER_ROW = 3;
      const FIRST_DATA_ROW = 4;
      const lastCol = columns.length - 1;

      const aoa: (string | number)[][] = [
        ['Listado de Pacientes - MindPsic'],
        [`Generado el ${new Date().toLocaleString('es-CO')}${filterLabels.length ? ' — Filtros: ' + filterLabels.join(' | ') : ' — Sin filtros aplicados'}`],
        [],
        columns.map((c) => c.label),
        ...rows.map((p) => columns.map((c) => columnValue(p, c.key))),
      ];

      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = columns.map((c) => ({ wch: c.width }));
      ws['!merges'] = [
        { s: { r: TITLE_ROW, c: 0 }, e: { r: TITLE_ROW, c: lastCol } },
        { s: { r: SUBTITLE_ROW, c: 0 }, e: { r: SUBTITLE_ROW, c: lastCol } },
      ];
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: HEADER_ROW, c: 0 }, e: { r: HEADER_ROW, c: lastCol } }) };

      const BRAND_DARK = '111827';
      const BRAND_ACCENT = 'F5A623';
      const BORDER_COLOR = 'D1D5DB';
      const thinBorder = { style: 'thin', color: { rgb: BORDER_COLOR } };
      const allBorders = { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder };

      const titleCell = ws[XLSX.utils.encode_cell({ r: TITLE_ROW, c: 0 })];
      if (titleCell) titleCell.s = {
        font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } },
        fill: { fgColor: { rgb: BRAND_DARK } },
        alignment: { horizontal: 'left', vertical: 'center' },
      };
      const subtitleCell = ws[XLSX.utils.encode_cell({ r: SUBTITLE_ROW, c: 0 })];
      if (subtitleCell) subtitleCell.s = {
        font: { italic: true, sz: 9, color: { rgb: BRAND_ACCENT } },
        fill: { fgColor: { rgb: BRAND_DARK } },
        alignment: { horizontal: 'left', vertical: 'center' },
      };

      columns.forEach((_, colIdx) => {
        const headerCell = ws[XLSX.utils.encode_cell({ r: HEADER_ROW, c: colIdx })];
        if (headerCell) headerCell.s = {
          font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } },
          fill: { fgColor: { rgb: BRAND_DARK } },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border: allBorders,
        };
      });

      rows.forEach((_, rowIdx) => {
        const isEven = rowIdx % 2 === 0;
        columns.forEach((_c, colIdx) => {
          const cellRef = XLSX.utils.encode_cell({ r: FIRST_DATA_ROW + rowIdx, c: colIdx });
          const cell = ws[cellRef];
          if (!cell) return;
          cell.s = {
            font: { sz: 10, color: { rgb: '111827' } },
            fill: { fgColor: { rgb: isEven ? 'F9FAFB' : 'FFFFFF' } },
            alignment: { horizontal: 'left', vertical: 'center' },
            border: allBorders,
          };
        });
      });

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Pacientes');
      XLSX.writeFile(wb, `pacientes_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success(`Excel generado con ${rows.length} paciente(s).`);
      onClose();
    } catch {
      toast.error('No se pudo contactar el servidor.');
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-charcoal-900">Exportar pacientes</h2>
            <p className="text-xs text-slate-500">Elige los filtros y las columnas que quieres en el Excel.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-charcoal-900 cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <div>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Filtros</h3>
            <div className="flex flex-wrap gap-3">
              <select
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
                className="w-48 rounded-lg border border-slate-200 bg-white py-2 pl-3 pr-8 text-xs font-medium text-charcoal-900 outline-none focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20"
              >
                <option value="">Todos los convenios</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select
                value={psychologistId}
                onChange={(e) => setPsychologistId(e.target.value)}
                className="w-48 rounded-lg border border-slate-200 bg-white py-2 pl-3 pr-8 text-xs font-medium text-charcoal-900 outline-none focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20"
              >
                <option value="">Todos los psicólogos</option>
                {specialists.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-48 rounded-lg border border-slate-200 bg-white py-2 pl-3 pr-8 text-xs font-medium text-charcoal-900 outline-none focus:border-toast-400 focus:ring-2 focus:ring-toast-500/20"
              >
                <option value="">Todos los estados</option>
                {statusOptions.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Columnas ({selectedColumns.size} de {COLUMN_CATALOG.length})</h3>
              <div className="flex gap-3 text-xs font-semibold text-toast-600">
                <button type="button" onClick={() => setSelectedColumns(new Set(COLUMN_CATALOG.map((c) => c.key)))} className="hover:underline cursor-pointer">Seleccionar todo</button>
                <button type="button" onClick={() => setSelectedColumns(new Set())} className="hover:underline cursor-pointer">Ninguno</button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
              {COLUMN_CATALOG.map((c) => (
                <label key={c.key} className="flex items-center gap-2 text-xs text-charcoal-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedColumns.has(c.key)}
                    onChange={() => toggleColumn(c.key)}
                    className="h-3.5 w-3.5 rounded border-slate-300"
                  />
                  {c.label}
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2.5 text-sm font-semibold text-slate-500 transition-colors hover:bg-slate-100 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating}
            className="inline-flex items-center gap-2 rounded-lg bg-charcoal-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-charcoal-800 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {generating ? 'Generando...' : 'Descargar Excel'}
          </button>
        </div>
      </div>
    </div>
  );
}
