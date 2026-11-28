// Logica pura de acciones en masa sobre notas y comentarios. Sin UI ni base de datos.
import { roundGrade, validateGrade } from "./grade";

export interface Scale {
  min: number;
  max: number;
}

export interface GradeChange {
  id: number;
  prevGrade: number | null;
  newGrade: number | null;
  prevComment: string | null;
  newComment: string | null;
}

export interface BulkRow {
  id: number;
  status?: string;
  grade: number | null;
  comment: string | null;
}

export type BulkResult = { ok: true; changes: GradeChange[] } | { ok: false; error: string };

const fail = (error: string): BulkResult => ({ ok: false, error });

function clamp(value: number, scale: Scale): number {
  return roundGrade(Math.min(scale.max, Math.max(scale.min, value)));
}

// Funcion comun: valida cada nota nueva contra la escala y descarta filas sin cambios.
// Si alguna queda fuera de escala o no es valida, no devuelve ningun cambio (R19).
export function validateChanges(changes: GradeChange[], scale: Scale): BulkResult {
  for (const c of changes) {
    if (c.newGrade === null) continue;
    const check = validateGrade(c.newGrade, scale.min, scale.max);
    if (!check.ok) return fail(`La nota ${c.newGrade} esta fuera de la escala ${scale.min}-${scale.max}`);
    c.newGrade = check.value;
  }
  return {
    ok: true,
    changes: changes.filter((c) => c.newGrade !== c.prevGrade || c.newComment !== c.prevComment),
  };
}

function mapGrades(
  rows: BulkRow[],
  scale: Scale,
  next: (r: BulkRow) => number | null | undefined,
): BulkResult {
  const changes: GradeChange[] = [];
  for (const r of rows) {
    const n = next(r);
    if (n === undefined) continue;
    changes.push({ id: r.id, prevGrade: r.grade, newGrade: n, prevComment: r.comment, newComment: r.comment });
  }
  return validateChanges(changes, scale);
}

// R13: suma (o resta con delta negativo) puntos, acotado a min y max. Solo filas con nota.
export function addPoints(rows: BulkRow[], delta: number, scale: Scale): BulkResult {
  if (!Number.isFinite(delta)) return fail("Los puntos deben ser un numero");
  return mapGrades(rows, scale, (r) => (r.grade === null ? undefined : clamp(r.grade + delta, scale)));
}

// R14: solo filas 'tardia' con nota. Acotado a scale.min.
export function penalizeLate(
  rows: BulkRow[],
  amount: number,
  mode: "puntos" | "porcentaje",
  scale: Scale,
): BulkResult {
  if (!Number.isFinite(amount) || amount < 0) return fail("La penalizacion debe ser un numero mayor o igual a 0");
  if (mode === "porcentaje" && amount > 100) return fail("El porcentaje debe estar entre 0 y 100");
  return mapGrades(rows, scale, (r) => {
    if (r.status !== "tardia" || r.grade === null) return undefined;
    const value = mode === "puntos" ? r.grade - amount : r.grade - (r.grade * amount) / 100;
    return clamp(value, scale);
  });
}

function checkLimit(n: number, scale: Scale): string | null {
  return validateGrade(n, scale.min, scale.max).ok ? null : `La nota debe estar entre ${scale.min} y ${scale.max}`;
}

// R15: sube a n las notas menores. Con includeNoGrade, las filas sin nota reciben scale.min.
export function raiseToMin(rows: BulkRow[], n: number, scale: Scale, includeNoGrade = false): BulkResult {
  const err = checkLimit(n, scale);
  if (err) return fail(err);
  return mapGrades(rows, scale, (r) => {
    if (r.grade === null) return includeNoGrade ? scale.min : undefined;
    return r.grade < n ? n : undefined;
  });
}

// R15: baja a n las notas que superan n.
export function capAt(rows: BulkRow[], n: number, scale: Scale): BulkResult {
  const err = checkLimit(n, scale);
  if (err) return fail(err);
  return mapGrades(rows, scale, (r) => (r.grade !== null && r.grade > n ? n : undefined));
}

// R16: reemplaza el comentario o lo agrega al final (en nueva linea si ya habia uno).
export function applyComment(rows: BulkRow[], text: string, mode: "reemplazar" | "agregar"): BulkResult {
  const t = text.trim();
  if (t === "") return fail("El comentario no puede estar vacio");
  const changes: GradeChange[] = rows.map((r) => {
    const prev = r.comment;
    const next = mode === "agregar" && prev !== null && prev.trim() !== "" ? `${prev}\n${t}` : t;
    return { id: r.id, prevGrade: r.grade, newGrade: r.grade, prevComment: prev, newComment: next };
  });
  return { ok: true, changes: changes.filter((c) => c.newComment !== c.prevComment) };
}

// Cambios que devuelven cada entrega a su nota y comentario previos (para deshacer).
export function invertChanges(changes: GradeChange[]): GradeChange[] {
  return changes.map((c) => ({
    id: c.id,
    prevGrade: c.newGrade,
    newGrade: c.prevGrade,
    prevComment: c.newComment,
    newComment: c.prevComment,
  }));
}

// R18: importar CSV "estudiante,nota".
export interface CsvStudent {
  id: number;
  first_names: string;
  last_names: string;
}
export interface CsvRow {
  line: number;
  studentId: number;
  grade: number;
}
export interface CsvError {
  line: number;
  message: string;
}

export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[,\s]+/g, " ")
    .trim();
}

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

export function parseGradesCsv(
  text: string,
  students: CsvStudent[],
  scale: Scale,
): { rows: CsvRow[]; errors: CsvError[] } {
  const rows: CsvRow[] = [];
  const errors: CsvError[] = [];
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let h = lines.findIndex((l) => l.trim() !== "");
  if (h < 0) return { rows, errors: [{ line: 1, message: "El archivo esta vacio" }] };
  const sep = lines[h].includes(";") ? ";" : ",";
  const head = splitLine(lines[h], sep).map(normalizeName);
  if (head[0] !== "estudiante" || head[1] !== "nota") {
    return { rows, errors: [{ line: h + 1, message: "El encabezado debe ser estudiante,nota" }] };
  }
  const seen = new Set<number>();
  for (let i = h + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    const line = i + 1;
    const cols = splitLine(lines[i], sep);
    // Con coma, una nota "4,5" sin comillas parte en dos columnas: se avisa en vez de leer mal la nota.
    if (sep === "," && cols.length > head.length) {
      errors.push({ line, message: "Columnas de mas (si usas coma decimal, usa punto y coma como separador o comillas)" });
      continue;
    }
    const [who = "", rawGrade = ""] = cols;
    let matches: CsvStudent[];
    if (/^\d+$/.test(who)) matches = students.filter((s) => s.id === Number(who));
    else {
      const key = normalizeName(who);
      matches = key === "" ? [] : students.filter(
        (s) =>
          normalizeName(`${s.first_names} ${s.last_names}`) === key ||
          normalizeName(`${s.last_names} ${s.first_names}`) === key,
      );
    }
    if (matches.length === 0) {
      errors.push({ line, message: `Sin coincidencia: ${who}` });
      continue;
    }
    if (matches.length > 1) {
      errors.push({ line, message: `Coincidencia ambigua: ${who}` });
      continue;
    }
    const g = rawGrade.replace(",", ".");
    const num = g === "" ? NaN : Number(g);
    const check = validateGrade(num, scale.min, scale.max);
    if (!Number.isFinite(num)) {
      errors.push({ line, message: `Nota invalida: ${rawGrade}` });
      continue;
    }
    if (!check.ok) {
      errors.push({ line, message: `Nota fuera de escala (${scale.min}-${scale.max}): ${rawGrade}` });
      continue;
    }
    if (seen.has(matches[0].id)) {
      errors.push({ line, message: `Estudiante repetido: ${who}` });
      continue;
    }
    seen.add(matches[0].id);
    rows.push({ line, studentId: matches[0].id, grade: check.value });
  }
  return { rows, errors };
}

// R18: convierte las filas validas del CSV en cambios de nota (con nota previa). Todas las filas deben caber en la escala.
export function buildImportChanges(
  csvRows: CsvRow[],
  subs: { id: number; studentId: number; grade: number | null; comment: string | null }[],
  scale: Scale,
): BulkResult {
  const byStudent = new Map(subs.map((s) => [s.studentId, s]));
  const changes: GradeChange[] = [];
  for (const r of csvRows) {
    const s = byStudent.get(r.studentId);
    if (s) changes.push({ id: s.id, prevGrade: s.grade, newGrade: r.grade, prevComment: s.comment, newComment: s.comment });
  }
  return validateChanges(changes, scale);
}
