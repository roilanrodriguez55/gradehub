import type { Submission, SubmissionStatus } from "../db/types";
import { validateGrade } from "./grade";
import { isDelivered } from "./submissionStatus";

// Atajos del select de la tabla y del PDF. Cada uno se convierte en un SubmissionFilters.
export type FilterKey =
  | "todos"
  | "pendientes"
  | "entregados"
  | "tardias"
  | "no_entrego"
  | "sin_calificar"
  | "aprobados"
  | "suspensos";

export const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "pendientes", label: "Pendientes" },
  { key: "entregados", label: "Entregados" },
  { key: "tardias", label: "Tardías" },
  { key: "no_entrego", label: "No entregaron" },
  { key: "sin_calificar", label: "Sin calificar" },
  { key: "aprobados", label: "Aprobados" },
  { key: "suspensos", label: "Suspensos" },
];

export interface SubmissionFilters {
  // Vacio = todos los estados. Con varios, basta con que la entrega tenga uno de ellos.
  statuses: SubmissionStatus[];
  // Limites de nota inclusivos. Si hay alguno, la entrega debe tener nota.
  gradeFrom: number | null;
  gradeTo: number | null;
  // Si es true, gradeTo se excluye (nota < gradeTo). Lo usa el atajo "suspensos".
  gradeToExclusive: boolean;
  // Solo entregas sin nota.
  noGrade: boolean;
  // Por revisar, descarga, entregado sin repo y comentario.
  toReview: boolean;
  download: "todos" | "error" | "sin_descargar" | "sin_repo";
  deliveredNoRepo: boolean;
  comment: "todos" | "con" | "sin";
}

export interface GradeScale {
  min: number;
  max: number;
  // Nota minima para aprobar (Subject.grade_pass).
  pass: number;
}

export function defaultFilters(): SubmissionFilters {
  return {
    statuses: [],
    gradeFrom: null,
    gradeTo: null,
    gradeToExclusive: false,
    noGrade: false,
    toReview: false,
    download: "todos",
    deliveredNoRepo: false,
    comment: "todos",
  };
}

// Convierte un atajo del select en filtros. `pass` es Subject.grade_pass.
export function filtersFromKey(key: FilterKey, pass: number): SubmissionFilters {
  const base = defaultFilters();
  switch (key) {
    case "todos":
      return base;
    case "pendientes":
      return { ...base, statuses: ["pendiente"] };
    case "entregados":
      return { ...base, statuses: ["entregado"] };
    case "tardias":
      return { ...base, statuses: ["tardia"] };
    case "no_entrego":
      return { ...base, statuses: ["no_entrego"] };
    case "sin_calificar":
      return { ...base, statuses: ["entregado", "tardia"], noGrade: true };
    case "aprobados":
      return { ...base, gradeFrom: pass };
    case "suspensos":
      return { ...base, gradeTo: pass, gradeToExclusive: true };
  }
}

// Devuelve el motivo si el rango no es valido (fuera de la escala o desordenado), o null si lo es.
export function validateGradeRange(from: number | null, to: number | null, scale: GradeScale): string | null {
  const fueraDeEscala = `Entre ${scale.min} y ${scale.max}`;
  if (from !== null && !validateGrade(from, scale.min, scale.max).ok) return fueraDeEscala;
  if (to !== null && !validateGrade(to, scale.min, scale.max).ok) return fueraDeEscala;
  if (from !== null && to !== null && from > to) return "La nota desde no puede ser mayor que la nota hasta";
  return null;
}

function hasText(value: string | null): boolean {
  return value !== null && value.trim() !== "";
}

// _scale se mantiene en la firma; el rango se valida antes, en validateGradeRange.
// Pick: el PDF evalua tambien a estudiantes sin entrega registrada, que no tienen id ni fechas.
export type FilterableSubmission = Pick<Submission, "status" | "grade" | "repo_url" | "download_status" | "comment">;

export function matchesFilter(submission: FilterableSubmission, filters: SubmissionFilters, _scale: GradeScale): boolean {
  if (filters.statuses.length > 0 && !filters.statuses.includes(submission.status)) return false;
  if (filters.noGrade && submission.grade !== null) return false;

  const hasGradeLimit = filters.gradeFrom !== null || filters.gradeTo !== null;
  if (hasGradeLimit) {
    if (submission.grade === null) return false;
    if (filters.gradeFrom !== null && submission.grade < filters.gradeFrom) return false;
    if (filters.gradeTo !== null) {
      const fuera = filters.gradeToExclusive ? submission.grade >= filters.gradeTo : submission.grade > filters.gradeTo;
      if (fuera) return false;
    }
  }

  if (filters.toReview && !(isDelivered(submission) && submission.download_status === "ok" && submission.grade === null)) {
    return false;
  }

  if (filters.download === "error" && submission.download_status !== "error") return false;
  if (filters.download === "sin_descargar" && !(submission.download_status === "sin_descargar" && submission.repo_url !== null)) {
    return false;
  }
  if (filters.download === "sin_repo" && submission.repo_url !== null) return false;

  if (filters.deliveredNoRepo && !(isDelivered(submission) && submission.repo_url === null)) return false;

  if (filters.comment === "con" && !hasText(submission.comment)) return false;
  if (filters.comment === "sin" && hasText(submission.comment)) return false;

  return true;
}

// Forma canonica para comparar filtros: claves ordenadas y estados ordenados.
function canonical(filters: SubmissionFilters): string {
  return JSON.stringify({ ...filters, statuses: [...filters.statuses].sort() }, Object.keys(defaultFilters()).sort());
}

// Devuelve el atajo que produce exactamente estos filtros, o null si son personalizados.
export function shortcutOf(filters: SubmissionFilters, pass: number): FilterKey | null {
  const found = FILTERS.find((f) => canonical(filtersFromKey(f.key, pass)) === canonical(filters));
  return found?.key ?? null;
}

export type ResultKey = "todos" | "aprobados" | "suspensos";

// Select "Resultado" del panel: solo cambia el rango de nota; el resto de filtros se conserva.
export function resultFilters(filters: SubmissionFilters, result: ResultKey, pass: number): SubmissionFilters {
  const sinRango = { ...filters, gradeFrom: null, gradeTo: null, gradeToExclusive: false };
  if (result === "todos") return sinRango;
  if (result === "aprobados") return { ...sinRango, gradeFrom: pass, noGrade: false };
  return { ...sinRango, gradeTo: pass, gradeToExclusive: true, noGrade: false };
}

// Resultado que describe el rango actual, o null si es otro rango (el select lo muestra como "Personalizado").
export function resultOf(filters: SubmissionFilters, pass: number): ResultKey | null {
  if (filters.gradeFrom === null && filters.gradeTo === null) return "todos";
  if (filters.gradeFrom === pass && filters.gradeTo === null && !filters.gradeToExclusive) return "aprobados";
  if (filters.gradeFrom === null && filters.gradeTo === pass && filters.gradeToExclusive) return "suspensos";
  return null;
}
