import { describe, expect, it } from "vitest";
import type { Evaluation, Student, Submission } from "../db/types";
import { defaultFilters, filtersFromKey, type SubmissionFilters } from "../lib/submissionFilter";
import { buildReportData, type ReportInput, type ReportOptions } from "./buildReportData";

const evaluation: Evaluation = { id: 1, group_subject_id: 1, title: "Parcial", topic: "Tema", due_date: null, created_at: "" };

const students: Student[] = [
  { id: 1, group_id: 1, first_names: "Ana", last_names: "Lopez", github_user: null, created_at: "" },
  { id: 2, group_id: 1, first_names: "Bea", last_names: "Ruiz", github_user: null, created_at: "" },
  { id: 3, group_id: 1, first_names: "Carlos", last_names: "Diaz", github_user: null, created_at: "" },
  { id: 4, group_id: 1, first_names: "Dario", last_names: "Mora", github_user: null, created_at: "" },
];

// Ana entrego con 4.5, Bea llego tarde con 3, Dario no entrego. Carlos no tiene entrega registrada.
const submissions: Submission[] = [
  { id: 1, evaluation_id: 1, student_id: 1, repo_url: "https://x/a", status: "entregado", download_status: "ok", download_error: null, local_path: null, last_commit_sha: null, last_commit_date: null, grade: 4.5, comment: null, created_at: "" },
  { id: 2, evaluation_id: 1, student_id: 2, repo_url: "https://x/b", status: "tardia", download_status: "ok", download_error: null, local_path: null, last_commit_sha: null, last_commit_date: null, grade: 3, comment: null, created_at: "" },
  { id: 3, evaluation_id: 1, student_id: 4, repo_url: null, status: "no_entrego", download_status: "sin_descargar", download_error: null, local_path: null, last_commit_sha: null, last_commit_date: null, grade: null, comment: null, created_at: "" },
];

const input: ReportInput = {
  evaluation,
  subjectName: "Asignatura",
  gradeMin: 2,
  gradeMax: 5,
  gradePass: 3,
  groupName: "Grupo",
  groupPeriod: null,
  students,
  submissions,
};

function opciones(filters: SubmissionFilters, includeNotDelivered = true): ReportOptions {
  return { includeComments: true, includeNotDelivered, sortBy: "alfabetico", filters };
}

describe("buildReportData con filtros", () => {
  it("atajo entregados: lista solo entregadas y usa su etiqueta", () => {
    const data = buildReportData(input, opciones(filtersFromKey("entregados", 3)));
    expect(data.variante).toBe("notas");
    expect(data.filtroEtiqueta).toBe("Entregados");
    expect(data.filas.map((f) => f.nombre)).toEqual(["Ana Lopez"]);
  });

  it("filtros personalizados: usan la etiqueta 'Filtro personalizado' y aplican el rango", () => {
    const filters: SubmissionFilters = { ...defaultFilters(), gradeFrom: 4 };
    const data = buildReportData(input, opciones(filters));
    expect(data.filtroEtiqueta).toBe("Filtro personalizado");
    expect(data.filas.map((f) => f.nombre)).toEqual(["Ana Lopez"]);
  });

  it("filtros personalizados sin atajo: estado multiple lista pendientes y entregadas en la tabla", () => {
    const filters: SubmissionFilters = { ...defaultFilters(), statuses: ["tardia", "pendiente"] };
    const data = buildReportData(input, opciones(filters));
    expect(data.variante).toBe("notas");
    expect(data.filas.map((f) => f.nombre)).toEqual(["Carlos Diaz", "Bea Ruiz"]);
    expect(data.pendientes).toEqual([]);
  });

  it("pendiente + no entrego sin atajo listan a esos estudiantes, sin depender de 'Incluir no entregados'", () => {
    const filters: SubmissionFilters = { ...defaultFilters(), statuses: ["pendiente", "no_entrego"] };
    const data = buildReportData(input, opciones(filters, false));
    expect(data.filtroEtiqueta).toBe("Filtro personalizado");
    expect(data.filas.map((f) => f.nombre)).toEqual(["Carlos Diaz", "Dario Mora"]);
    expect(data.filas.map((f) => f.estado)).toEqual(["pendiente", "no_entrego"]);
    expect(data.estadisticas.entregaron).toBe(0);
  });

  it("atajo pendientes usa variante estado y cuenta al estudiante sin entrega", () => {
    const data = buildReportData(input, opciones(filtersFromKey("pendientes", 3)));
    expect(data.variante).toBe("estado");
    expect(data.filtroEtiqueta).toBe("Pendientes");
    expect(data.filas.map((f) => f.nombre)).toEqual(["Carlos Diaz"]);
  });

  it("sin filtros: todos los estudiantes y sin etiqueta", () => {
    const data = buildReportData(input, opciones(defaultFilters()));
    expect(data.filtroEtiqueta).toBeNull();
    expect(data.estadisticas.total).toBe(4);
  });
});
