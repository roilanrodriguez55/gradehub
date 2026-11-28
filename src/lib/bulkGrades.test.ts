import { describe, expect, it } from "vitest";
import {
  addPoints, applyComment, capAt, invertChanges, parseGradesCsv, penalizeLate, raiseToMin, validateChanges,
  type BulkResult, type BulkRow,
} from "./bulkGrades";

const scale = { min: 2, max: 5 };
const row = (id: number, grade: number | null, status = "entregado", comment: string | null = null): BulkRow =>
  ({ id, grade, status, comment });
const ok = (r: BulkResult) => {
  if (!r.ok) throw new Error(r.error);
  return r.changes.map((c) => [c.id, c.newGrade] as const);
};

describe("addPoints", () => {
  it("suma y resta acotando a los limites exactos", () => {
    expect(ok(addPoints([row(1, 3), row(2, 4.5), row(3, null)], 1, scale))).toEqual([[1, 4], [2, 5]]);
    expect(ok(addPoints([row(1, 3), row(2, 2.5)], -1, scale))).toEqual([[1, 2], [2, 2]]);
  });
  it("no cambia lo que ya esta en el limite", () => {
    expect(ok(addPoints([row(1, 5)], 1, scale))).toEqual([]);
    expect(ok(addPoints([row(1, 2)], -1, scale))).toEqual([]);
  });
  it("delta invalido es error", () => {
    expect(addPoints([row(1, 3)], NaN, scale).ok).toBe(false);
  });
});

describe("penalizeLate", () => {
  const rows = [row(1, 4, "tardia"), row(2, 4, "entregado"), row(3, null, "tardia"), row(4, 2.5, "tardia")];
  it("puntos, acotado a min, solo tardias con nota", () => {
    expect(ok(penalizeLate(rows, 1, "puntos", scale))).toEqual([[1, 3], [4, 2]]);
  });
  it("porcentaje de la nota", () => {
    expect(ok(penalizeLate(rows, 10, "porcentaje", scale))).toEqual([[1, 3.6], [4, 2.25]]);
    expect(ok(penalizeLate(rows, 100, "porcentaje", scale))).toEqual([[1, 2], [4, 2]]);
  });
  it("monto invalido es error", () => {
    expect(penalizeLate(rows, -1, "puntos", scale).ok).toBe(false);
    expect(penalizeLate(rows, 101, "porcentaje", scale).ok).toBe(false);
  });
});

describe("raiseToMin y capAt", () => {
  const rows = [row(1, 2.5), row(2, 3), row(3, 4), row(4, null, "no_entrego")];
  it("sube las menores, no toca la igual", () => {
    expect(ok(raiseToMin(rows, 3, scale))).toEqual([[1, 3]]);
  });
  it("con includeNoGrade las sin nota reciben scale.min", () => {
    expect(ok(raiseToMin(rows, 3, scale, true))).toEqual([[1, 3], [4, 2]]);
  });
  it("baja las que superan el limite, no toca la igual", () => {
    expect(ok(capAt(rows, 3, scale))).toEqual([[3, 3]]);
  });
  it("valor fuera de escala es error", () => {
    expect(raiseToMin(rows, 6, scale).ok).toBe(false);
    expect(capAt(rows, 1, scale).ok).toBe(false);
  });
});

describe("applyComment", () => {
  const rows = [row(1, 3, "entregado", "Bien"), row(2, 3, "entregado", null), row(3, 3, "entregado", "  ")];
  it("reemplaza", () => {
    const r = applyComment(rows, "Nuevo", "reemplazar");
    expect(r.ok && r.changes.map((c) => c.newComment)).toEqual(["Nuevo", "Nuevo", "Nuevo"]);
  });
  it("agrega al final solo si ya habia comentario", () => {
    const r = applyComment(rows, "Nuevo", "agregar");
    expect(r.ok && r.changes.map((c) => c.newComment)).toEqual(["Bien\nNuevo", "Nuevo", "Nuevo"]);
  });
  it("conserva el comentario previo para deshacer", () => {
    const r = applyComment(rows, "X", "reemplazar");
    expect(r.ok && r.changes[0].prevComment).toBe("Bien");
  });
  it("texto vacio es error", () => {
    expect(applyComment(rows, "  ", "agregar").ok).toBe(false);
  });
});

describe("validateChanges (R19)", () => {
  it("una nota fuera de escala => error y sin cambios", () => {
    const r = validateChanges(
      [
        { id: 1, prevGrade: 3, newGrade: 4, prevComment: null, newComment: null },
        { id: 2, prevGrade: 3, newGrade: 6, prevComment: null, newComment: null },
      ],
      scale,
    );
    expect(r.ok).toBe(false);
    expect(r).not.toHaveProperty("changes");
  });
  it("NaN es error", () => {
    expect(validateChanges([{ id: 1, prevGrade: 3, newGrade: NaN, prevComment: null, newComment: null }], scale).ok).toBe(false);
  });
});

describe("parseGradesCsv", () => {
  const students = [
    { id: 1, first_names: "Maria José", last_names: "Pérez" },
    { id: 2, first_names: "Juan", last_names: "Lopez" },
    { id: 3, first_names: "Ana", last_names: "Gomez" },
    { id: 4, first_names: "Ana", last_names: "Gomez" },
  ];
  it("valido: nombre sin acentos ni mayusculas, id, coma decimal, punto y coma", () => {
    const r = parseGradesCsv("estudiante;nota\nMARIA JOSE PEREZ;4,5\n\"Lopez, Juan\";3", students, scale);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => [x.studentId, x.grade])).toEqual([[1, 4.5], [2, 3]]);
  });
  it("separador coma", () => {
    const r = parseGradesCsv("estudiante,nota\nPerez Maria Jose,5", students, scale);
    expect(r.rows).toEqual([{ line: 2, studentId: 1, grade: 5 }]);
  });
  it("errores por linea", () => {
    const r = parseGradesCsv(
      "estudiante,nota\nNadie,3\nAna Gomez,3\nJuan Lopez,abc\nMaria Jose Perez,6\n1,3\nMaria Jose Perez,4\n", students, scale);
    expect(r.rows.map((x) => x.line)).toEqual([6]);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 7]);
    expect(r.errors[1].message).toMatch(/ambigua/);
  });
  it("encabezado invalido", () => {
    expect(parseGradesCsv("a,b\n1,2", students, scale).errors).toHaveLength(1);
  });
});

describe("invertChanges (T31, deshacer)", () => {
  it("ida y vuelta devuelve los valores originales", () => {
    const original = [
      { id: 1, prevGrade: 3, newGrade: 4, prevComment: null, newComment: "Falta README" },
      { id: 2, prevGrade: null, newGrade: 2.5, prevComment: "ok", newComment: "ok" },
    ];
    expect(invertChanges(invertChanges(original))).toEqual(original);
  });

  it("invierte nota y comentario de cada cambio", () => {
    const [c] = invertChanges([{ id: 7, prevGrade: 3, newGrade: 4, prevComment: "a", newComment: "b" }]);
    expect(c).toEqual({ id: 7, prevGrade: 4, newGrade: 3, prevComment: "b", newComment: "a" });
  });

  it("lista vacia devuelve lista vacia", () => {
    expect(invertChanges([])).toEqual([]);
  });
});

import { buildImportChanges } from "./bulkGrades";

describe("buildImportChanges", () => {
  const subs = [
    { id: 10, studentId: 1, grade: 3, comment: "x" },
    { id: 11, studentId: 2, grade: null, comment: null },
  ];
  it("arma cambios con nota previa y omite los que no cambian", () => {
    const r = buildImportChanges(
      [{ line: 2, studentId: 1, grade: 3 }, { line: 3, studentId: 2, grade: 4 }],
      subs,
      scale,
    );
    expect(r.ok && r.changes).toEqual([{ id: 11, prevGrade: null, newGrade: 4, prevComment: null, newComment: null }]);
  });
  it("nota fuera de escala => error", () => {
    expect(buildImportChanges([{ line: 2, studentId: 1, grade: 9 }], subs, scale).ok).toBe(false);
  });
});

describe("parseGradesCsv columnas de mas", () => {
  const students = [{ id: 1, first_names: "Ana", last_names: "Lopez" }];

  it("con coma, una fila con mas columnas da error en esa linea", () => {
    const r = parseGradesCsv("estudiante,nota\nAna,4,5", students, { min: 2, max: 5 });
    expect(r.rows).toEqual([]);
    expect(r.errors).toEqual([{ line: 2, message: expect.stringContaining("Columnas de mas") }]);
  });

  it("con punto y coma, la coma decimal se lee como nota", () => {
    const r = parseGradesCsv("estudiante;nota\nAna Lopez;4,5", students, { min: 2, max: 5 });
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.grade)).toEqual([4.5]);
  });
});
