import { describe, expect, it } from "vitest";
import type { Submission, SubmissionStatus } from "../db/types";
import {
  FILTERS,
  defaultFilters,
  filtersFromKey,
  matchesFilter,
  resultFilters,
  resultOf,
  shortcutOf,
  validateGradeRange,
  type FilterKey,
  type GradeScale,
  type SubmissionFilters,
} from "./submissionFilter";

const scale: GradeScale = { min: 2, max: 5, pass: 3 };

function sub(status: SubmissionStatus, grade: number | null): Submission {
  return {
    id: 1,
    evaluation_id: 1,
    student_id: 1,
    repo_url: null,
    status,
    download_status: "sin_descargar",
    download_error: null,
    local_path: null,
    last_commit_sha: null,
    last_commit_date: null,
    grade,
    comment: null,
    created_at: "2026-01-01",
  };
}

const casos: Submission[] = [
  sub("pendiente", null),
  sub("entregado", null),
  sub("entregado", 2),
  sub("entregado", 3),
  sub("entregado", 4.5),
  sub("tardia", null),
  sub("tardia", 3),
  sub("no_entrego", null),
];

function resultado(key: FilterKey): number[] {
  return casos.flatMap((s, i) => (matchesFilter(s, filtersFromKey(key, scale.pass), scale) ? [i] : []));
}

describe("matchesFilter atajos actuales", () => {
  it("cubre los 8 filtros del select", () => {
    expect(FILTERS.map((f) => f.key)).toEqual([
      "todos",
      "pendientes",
      "entregados",
      "tardias",
      "no_entrego",
      "sin_calificar",
      "aprobados",
      "suspensos",
    ]);
  });

  it("todos deja pasar todas las entregas", () => {
    expect(resultado("todos")).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("pendientes solo estado pendiente", () => {
    expect(resultado("pendientes")).toEqual([0]);
  });

  it("entregados solo estado entregado", () => {
    expect(resultado("entregados")).toEqual([1, 2, 3, 4]);
  });

  it("tardias solo estado tardia", () => {
    expect(resultado("tardias")).toEqual([5, 6]);
  });

  it("no_entrego solo estado no_entrego", () => {
    expect(resultado("no_entrego")).toEqual([7]);
  });

  it("sin_calificar son entregadas o tardias sin nota", () => {
    expect(resultado("sin_calificar")).toEqual([1, 5]);
  });

  it("aprobados son notas mayores o iguales a la nota de aprobado", () => {
    expect(resultado("aprobados")).toEqual([3, 4, 6]);
  });

  it("suspensos son notas menores a la nota de aprobado", () => {
    expect(resultado("suspensos")).toEqual([2]);
  });

  it("suspensos no incluye la nota exacta de aprobado", () => {
    const igualAPass = sub("entregado", 3);
    expect(matchesFilter(igualAPass, filtersFromKey("suspensos", 3), scale)).toBe(false);
  });
});

function con(partial: Partial<Submission>): Submission {
  return { ...sub("entregado", null), ...partial };
}

function filtrar(filters: Partial<SubmissionFilters>, lista: Submission[]): number[] {
  const f = { ...defaultFilters(), ...filters };
  return lista.flatMap((s, i) => (matchesFilter(s, f, scale) ? [i] : []));
}

describe("rango de nota (T5)", () => {
  const notas = [1.5, 2, 2.5, 3, 4, 5, null].map((g) => con({ grade: g }));

  it("incluye los limites exactos min y max", () => {
    expect(filtrar({ gradeFrom: 2, gradeTo: 4 }, notas)).toEqual([1, 2, 3, 4]);
  });

  it("from igual a to deja solo esa nota", () => {
    expect(filtrar({ gradeFrom: 3, gradeTo: 3 }, notas)).toEqual([3]);
  });

  it("excluye notas fuera del rango y sin nota", () => {
    expect(filtrar({ gradeFrom: 4, gradeTo: 5 }, notas)).toEqual([4, 5]);
  });

  it("gradeToExclusive deja fuera la nota igual a to", () => {
    expect(filtrar({ gradeTo: 3, gradeToExclusive: true }, notas)).toEqual([0, 1, 2]);
  });

  it("solo gradeFrom no pone tope superior", () => {
    expect(filtrar({ gradeFrom: 4 }, notas)).toEqual([4, 5]);
  });

  it("noGrade deja solo entregas sin nota", () => {
    expect(filtrar({ noGrade: true }, notas)).toEqual([6]);
  });

  it("noGrade con rango no coincide con nada", () => {
    expect(filtrar({ noGrade: true, gradeFrom: 2, gradeTo: 5 }, notas)).toEqual([]);
  });
});

describe("validateGradeRange (T5)", () => {
  it("acepta un rango dentro de la escala", () => {
    expect(validateGradeRange(3, 4, scale)).toBeNull();
    expect(validateGradeRange(null, null, scale)).toBeNull();
    expect(validateGradeRange(2, null, scale)).toBeNull();
  });

  it("avisa con Entre min y max si un valor esta fuera de la escala", () => {
    expect(validateGradeRange(6, 4, scale)).toBe("Entre 2 y 5");
    expect(validateGradeRange(1, 4, scale)).toBe("Entre 2 y 5");
    expect(validateGradeRange(3, 6, scale)).toBe("Entre 2 y 5");
  });

  it("avisa si from es mayor que to", () => {
    expect(validateGradeRange(4, 3, scale)).toBe("La nota desde no puede ser mayor que la nota hasta");
  });

  it("acepta from igual a to", () => {
    expect(validateGradeRange(3, 3, scale)).toBeNull();
  });
});

describe("por revisar (T6)", () => {
  const lista = [
    con({ status: "entregado", download_status: "ok", grade: null }),
    con({ status: "tardia", download_status: "ok", grade: null }),
    con({ status: "entregado", download_status: "ok", grade: 4 }),
    con({ status: "entregado", download_status: "error", grade: null }),
    con({ status: "pendiente", download_status: "ok", grade: null }),
  ];

  it("entrega entregadas o tardias, con descarga ok y sin nota", () => {
    expect(filtrar({ toReview: true }, lista)).toEqual([0, 1]);
  });
});

describe("descarga y sin repo (T7)", () => {
  const lista = [
    con({ download_status: "error", repo_url: "https://x/a" }),
    con({ download_status: "sin_descargar", repo_url: "https://x/b" }),
    con({ download_status: "sin_descargar", repo_url: null }),
    con({ download_status: "ok", repo_url: null, status: "tardia" }),
    con({ download_status: "ok", repo_url: "https://x/c" }),
  ];

  it("error solo descargas con error", () => {
    expect(filtrar({ download: "error" }, lista)).toEqual([0]);
  });

  it("sin_descargar exige repo y estado sin descargar", () => {
    expect(filtrar({ download: "sin_descargar" }, lista)).toEqual([1]);
  });

  it("sin_repo solo entregas sin link", () => {
    expect(filtrar({ download: "sin_repo" }, lista)).toEqual([2, 3]);
  });

  it("deliveredNoRepo es entregada o tardia sin repo", () => {
    expect(filtrar({ deliveredNoRepo: true }, lista)).toEqual([2, 3]);
  });
});

describe("comentario y estados (T8)", () => {
  const lista = [
    con({ comment: "Falta README" }),
    con({ comment: "   " }),
    con({ comment: null }),
    con({ comment: "" }),
    con({ comment: "ok", status: "tardia" }),
  ];

  it("con deja las que tienen texto real", () => {
    expect(filtrar({ comment: "con" }, lista)).toEqual([0, 4]);
  });

  it("sin deja nulas, vacias o solo espacios", () => {
    expect(filtrar({ comment: "sin" }, lista)).toEqual([1, 2, 3]);
  });

  it("varios estados basta con uno de ellos", () => {
    const estados = [con({ status: "entregado" }), con({ status: "tardia" }), con({ status: "pendiente" })];
    expect(filtrar({ statuses: ["entregado", "tardia"] }, estados)).toEqual([0, 1]);
  });

  it("estados vacio deja pasar todos", () => {
    const estados = [con({ status: "entregado" }), con({ status: "no_entrego" })];
    expect(filtrar({ statuses: [] }, estados)).toEqual([0, 1]);
  });
});

describe("combinaciones AND (T9, R10)", () => {
  const lista = [
    con({ status: "entregado", grade: null, download_status: "ok", repo_url: "https://x/a", comment: null }),
    con({ status: "tardia", grade: null, download_status: "ok", repo_url: "https://x/b", comment: "ok" }),
    con({ status: "entregado", grade: 3, download_status: "ok", repo_url: "https://x/c", comment: null }),
    con({ status: "entregado", grade: null, download_status: "error", repo_url: "https://x/d", comment: null }),
    con({ status: "entregado", grade: null, download_status: "ok", repo_url: null, comment: null }),
  ];

  it("por revisar y sin comentario", () => {
    expect(filtrar({ toReview: true, comment: "sin" }, lista)).toEqual([0, 4]);
  });

  it("estado multiple, rango y descarga ok", () => {
    expect(filtrar({ statuses: ["entregado", "tardia"], gradeFrom: 2, gradeTo: 5, download: "sin_repo" }, lista)).toEqual([]);
    expect(filtrar({ statuses: ["entregado", "tardia"], gradeFrom: 2, gradeTo: 5 }, lista)).toEqual([2]);
  });

  it("sin repo y entregada sin nota", () => {
    expect(filtrar({ download: "sin_repo", deliveredNoRepo: true, noGrade: true }, lista)).toEqual([4]);
  });
});

describe("select Resultado del panel", () => {
  it("aprobados y suspensos producen los mismos filtros que los atajos", () => {
    expect(shortcutOf(resultFilters(defaultFilters(), "aprobados", 3), 3)).toBe("aprobados");
    expect(shortcutOf(resultFilters(defaultFilters(), "suspensos", 3), 3)).toBe("suspensos");
    expect(shortcutOf(resultFilters(defaultFilters(), "todos", 3), 3)).toBe("todos");
  });

  it("resultOf reconoce el resultado y devuelve null para otro rango", () => {
    expect(resultOf(resultFilters(defaultFilters(), "aprobados", 3), 3)).toBe("aprobados");
    expect(resultOf(resultFilters(defaultFilters(), "suspensos", 3), 3)).toBe("suspensos");
    expect(resultOf({ ...defaultFilters(), gradeFrom: 3, gradeTo: 4 }, 3)).toBeNull();
  });

  it("cambiar el resultado conserva los demas filtros", () => {
    const base = { ...defaultFilters(), statuses: ["entregado" as const] };
    expect(resultFilters(base, "aprobados", 3).statuses).toEqual(["entregado"]);
  });
});
