import type { Submission } from "../db/types";
import { isDelivered } from "./submissionStatus";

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

// gradePass: nota minima para aprobar (Subject.grade_pass).
export function matchesFilter(submission: Submission, filter: FilterKey, gradePass: number): boolean {
  switch (filter) {
    case "todos":
      return true;
    case "pendientes":
      return submission.status === "pendiente";
    case "entregados":
      return submission.status === "entregado";
    case "tardias":
      return submission.status === "tardia";
    case "no_entrego":
      return submission.status === "no_entrego";
    case "sin_calificar":
      return isDelivered(submission) && submission.grade === null;
    case "aprobados":
      return submission.grade !== null && submission.grade >= gradePass;
    case "suspensos":
      return submission.grade !== null && submission.grade < gradePass;
  }
}
