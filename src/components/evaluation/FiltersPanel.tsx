import { Filter, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SubmissionStatus } from "../../db/types";
import {
  defaultFilters,
  resultFilters,
  resultOf,
  validateGradeRange,
  type GradeScale,
  type ResultKey,
  type SubmissionFilters,
} from "../../lib/submissionFilter";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";

const STATUS_OPTIONS: { value: SubmissionStatus; label: string }[] = [
  { value: "pendiente", label: "Pendiente" },
  { value: "entregado", label: "Entregado" },
  { value: "tardia", label: "Tardia" },
  { value: "no_entrego", label: "No entrego" },
];

const DOWNLOAD_OPTIONS: { value: SubmissionFilters["download"]; label: string }[] = [
  { value: "todos", label: "Todas" },
  { value: "error", label: "Con error" },
  { value: "sin_descargar", label: "Sin descargar (con repo)" },
  { value: "sin_repo", label: "Sin repo" },
];

const COMMENT_OPTIONS: { value: SubmissionFilters["comment"]; label: string }[] = [
  { value: "todos", label: "Todos" },
  { value: "con", label: "Con comentario" },
  { value: "sin", label: "Sin comentario" },
];

const DOWNLOAD_LABEL: Record<Exclude<SubmissionFilters["download"], "todos">, string> = {
  error: "Descarga con error",
  sin_descargar: "Sin descargar",
  sin_repo: "Sin repo",
};

export interface FilterChip {
  id: string;
  label: string;
  remove: SubmissionFilters;
}

// Un chip por filtro activo. Quitar un chip deja los demas filtros como estan.
export function filterChips(filters: SubmissionFilters): FilterChip[] {
  const chips: FilterChip[] = [];
  if (filters.statuses.length > 0) {
    const nombres = STATUS_OPTIONS.filter((s) => filters.statuses.includes(s.value)).map((s) => s.label);
    chips.push({ id: "estado", label: `Estado: ${nombres.join(", ")}`, remove: { ...filters, statuses: [] } });
  }
  if (filters.gradeFrom !== null || filters.gradeTo !== null) {
    let label: string;
    if (filters.gradeFrom !== null && filters.gradeTo !== null) label = `Nota ${filters.gradeFrom} a ${filters.gradeTo}`;
    else if (filters.gradeFrom !== null) label = `Nota desde ${filters.gradeFrom}`;
    else label = filters.gradeToExclusive ? `Nota menor a ${filters.gradeTo}` : `Nota hasta ${filters.gradeTo}`;
    chips.push({
      id: "rango",
      label,
      remove: { ...filters, gradeFrom: null, gradeTo: null, gradeToExclusive: false },
    });
  }
  if (filters.noGrade) chips.push({ id: "sin_nota", label: "Sin nota", remove: { ...filters, noGrade: false } });
  if (filters.toReview) chips.push({ id: "revisar", label: "Por revisar", remove: { ...filters, toReview: false } });
  if (filters.download !== "todos") {
    chips.push({
      id: "descarga",
      label: DOWNLOAD_LABEL[filters.download],
      remove: { ...filters, download: "todos" },
    });
  }
  if (filters.deliveredNoRepo) {
    chips.push({ id: "sin_repo_entregada", label: "Entregado sin repo", remove: { ...filters, deliveredNoRepo: false } });
  }
  if (filters.comment !== "todos") {
    chips.push({
      id: "comentario",
      label: filters.comment === "con" ? "Con comentario" : "Sin comentario",
      remove: { ...filters, comment: "todos" },
    });
  }
  return chips;
}

function textOf(value: number | null): string {
  return value === null ? "" : String(value);
}

function parseDraft(text: string): number | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : Number(trimmed);
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input type="checkbox" className="accent-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

interface FiltersPanelProps {
  filters: SubmissionFilters;
  onChange: (filters: SubmissionFilters) => void;
  scale: GradeScale;
}

// Boton "Filtros" con contador y panel desplegable. Los filtros se aplican al cambiar cada control.
export function FiltersPanel({ filters, onChange, scale }: FiltersPanelProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [fromDraft, setFromDraft] = useState(textOf(filters.gradeFrom));
  const [toDraft, setToDraft] = useState(textOf(filters.gradeTo));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const count = filterChips(filters).length;

  // Si el rango cambia desde fuera (chip o atajo), los campos lo reflejan. Si ya coincide, se respeta lo escrito.
  useEffect(() => {
    setFromDraft((draft) => (parseDraft(draft) === filters.gradeFrom ? draft : textOf(filters.gradeFrom)));
    setToDraft((draft) => (parseDraft(draft) === filters.gradeTo ? draft : textOf(filters.gradeTo)));
    setRangeError(null);
  }, [filters.gradeFrom, filters.gradeTo]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Un rango invalido no se aplica: se muestra el error y los filtros quedan con el ultimo rango valido.
  // Solo editar "Hasta" quita la exclusion (p. ej. el atajo "Suspensos"); editar "Desde" la conserva.
  function changeRange(nextFrom: string, nextTo: string, edited: "desde" | "hasta") {
    setFromDraft(nextFrom);
    setToDraft(nextTo);
    const from = parseDraft(nextFrom);
    const to = parseDraft(nextTo);
    const error = validateGradeRange(from, to, scale);
    setRangeError(error);
    const gradeToExclusive = edited === "hasta" ? false : filters.gradeToExclusive;
    if (error === null) onChange({ ...filters, gradeFrom: from, gradeTo: to, gradeToExclusive });
  }

  function toggleStatus(status: SubmissionStatus, checked: boolean) {
    const next = new Set(filters.statuses);
    if (checked) next.add(status);
    else next.delete(status);
    onChange({ ...filters, statuses: STATUS_OPTIONS.map((s) => s.value).filter((v) => next.has(v)) });
  }

  const placeholder = `${scale.min}-${scale.max}`;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Button aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Filter size={14} aria-hidden="true" />
        Filtros
        {count > 0 && <Badge tone="accent">{count}</Badge>}
      </Button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 flex w-80 flex-col gap-3 rounded-md border border-line bg-surface p-3 shadow-lg">
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink">Nota</span>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Desde">
                <Input
                  type="number"
                  step="any"
                  min={scale.min}
                  max={scale.max}
                  placeholder={placeholder}
                  value={fromDraft}
                  onChange={(e) => changeRange(e.target.value, toDraft, "desde")}
                />
              </Field>
              <Field label="Hasta">
                <Input
                  type="number"
                  step="any"
                  min={scale.min}
                  max={scale.max}
                  placeholder={placeholder}
                  value={toDraft}
                  onChange={(e) => changeRange(fromDraft, e.target.value, "hasta")}
                />
              </Field>
            </div>
            {rangeError && (
              <p role="alert" className="text-xs text-danger">
                {rangeError}
              </p>
            )}
            <Check checked={filters.noGrade} onChange={(noGrade) => onChange({ ...filters, noGrade })}>
              Sin nota
            </Check>
          </div>

          <Field label="Resultado">
            <Select
              value={resultOf(filters, scale.pass) ?? "personalizado"}
              onChange={(e) => {
                if (e.target.value !== "personalizado") {
                  onChange(resultFilters(filters, e.target.value as ResultKey, scale.pass));
                }
              }}
            >
              <option value="todos">Todos</option>
              <option value="aprobados">Aprobados</option>
              <option value="suspensos">Suspensos</option>
              {resultOf(filters, scale.pass) === null && (
                <option value="personalizado" disabled>Personalizado</option>
              )}
            </Select>
          </Field>

          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink">Estado</span>
            {STATUS_OPTIONS.map((s) => (
              <Check key={s.value} checked={filters.statuses.includes(s.value)} onChange={(checked) => toggleStatus(s.value, checked)}>
                {s.label}
              </Check>
            ))}
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink">Revision</span>
            <Check checked={filters.toReview} onChange={(toReview) => onChange({ ...filters, toReview })}>
              Por revisar
            </Check>
            <Check checked={filters.deliveredNoRepo} onChange={(deliveredNoRepo) => onChange({ ...filters, deliveredNoRepo })}>
              Entregado sin repo
            </Check>
            <Field label="Descarga">
              <Select
                value={filters.download}
                onChange={(e) => onChange({ ...filters, download: e.target.value as SubmissionFilters["download"] })}
              >
                {DOWNLOAD_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field label="Comentario">
            <Select
              value={filters.comment}
              onChange={(e) => onChange({ ...filters, comment: e.target.value as SubmissionFilters["comment"] })}
            >
              {COMMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
    </div>
  );
}

// Chips de los filtros activos, con quitar uno y "Limpiar todo". No renderiza nada si no hay filtros.
export function FilterChips({ filters, onChange }: { filters: SubmissionFilters; onChange: (filters: SubmissionFilters) => void }) {
  const chips = filterChips(filters);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <span key={chip.id} className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent">
          {chip.label}
          <button
            type="button"
            aria-label={`Quitar filtro ${chip.label}`}
            onClick={() => onChange(chip.remove)}
            className="rounded hover:bg-accent/20"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      <Button size="xs" variant="ghost" onClick={() => onChange(defaultFilters())}>
        Limpiar todo
      </Button>
    </div>
  );
}
