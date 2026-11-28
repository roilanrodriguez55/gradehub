import { getDb } from "./client";
import { validateGrade } from "../lib/grade";
import type { GradeChange } from "../lib/bulkGrades";
import { normalizeGithubUrl } from "../lib/repoUrl";
import type { DownloadStatus, Submission, SubmissionStatus } from "./types";

export async function listByEvaluation(evaluationId: number): Promise<Submission[]> {
  const db = await getDb();
  return db.select<Submission[]>(
    `SELECT sub.* FROM submissions sub
     JOIN students st ON st.id = sub.student_id
     WHERE sub.evaluation_id = ?
     ORDER BY st.last_names, st.first_names`,
    [evaluationId],
  );
}

export async function get(id: number): Promise<Submission | null> {
  const db = await getDb();
  const rows = await db.select<Submission[]>("SELECT * FROM submissions WHERE id = ?", [id]);
  return rows[0] ?? null;
}

// Lanza error si la URL no es un repositorio de GitHub valido. Guarda la URL normalizada.
export async function setRepoUrl(id: number, repoUrl: string | null): Promise<void> {
  let normalized: string | null = null;
  if (repoUrl !== null) {
    normalized = normalizeGithubUrl(repoUrl);
    if (normalized === null) throw new Error(`URL de GitHub invalida: ${repoUrl}`);
  }
  const db = await getDb();
  await db.execute("UPDATE submissions SET repo_url = ? WHERE id = ?", [normalized, id]);
}

// null borra la nota. Valida contra la escala de la asignatura y guarda la nota redondeada a 2 decimales.
export async function setGrade(id: number, grade: number | null): Promise<void> {
  const db = await getDb();
  let value: number | null = null;
  if (grade !== null) {
    const rows = await db.select<{ grade_min: number; grade_max: number }[]>(
      `SELECT sj.grade_min, sj.grade_max FROM submissions sub
       JOIN evaluations e ON e.id = sub.evaluation_id
       JOIN group_subjects gs ON gs.id = e.group_subject_id
       JOIN subjects sj ON sj.id = gs.subject_id
       WHERE sub.id = ?`,
      [id],
    );
    if (rows.length === 0) throw new Error(`Entrega ${id} no existe`);
    const { grade_min: min, grade_max: max } = rows[0];
    const check = validateGrade(grade, min, max);
    if (!check.ok) throw new Error(`La nota debe estar entre ${min} y ${max}`);
    value = check.value;
  }
  await db.execute("UPDATE submissions SET grade = ? WHERE id = ?", [value, id]);
}

// Valida la nota una sola vez contra la escala de la evaluacion de los ids (todos pertenecen a la misma).
export async function setGradeMany(ids: number[], grade: number | null): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  let value: number | null = null;
  if (grade !== null) {
    const rows = await db.select<{ grade_min: number; grade_max: number }[]>(
      `SELECT sj.grade_min, sj.grade_max FROM submissions sub
       JOIN evaluations e ON e.id = sub.evaluation_id
       JOIN group_subjects gs ON gs.id = e.group_subject_id
       JOIN subjects sj ON sj.id = gs.subject_id
       WHERE sub.id = ?`,
      [ids[0]],
    );
    if (rows.length === 0) throw new Error(`Entrega ${ids[0]} no existe`);
    const { grade_min: min, grade_max: max } = rows[0];
    const check = validateGrade(grade, min, max);
    if (!check.ok) throw new Error(`La nota debe estar entre ${min} y ${max}`);
    value = check.value;
  }
  const marks = ids.map(() => "?").join(", ");
  await db.execute(`UPDATE submissions SET grade = ? WHERE id IN (${marks})`, [value, ...ids]);
}

export async function setStatus(id: number, status: SubmissionStatus): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE submissions SET status = ? WHERE id = ?", [status, id]);
}

export async function setStatusMany(ids: number[], status: SubmissionStatus): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const marks = ids.map(() => "?").join(", ");
  await db.execute(`UPDATE submissions SET status = ? WHERE id IN (${marks})`, [status, ...ids]);
}

export async function setDownloading(id: number): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE submissions SET download_status = 'descargando', download_error = NULL WHERE id = ?",
    [id],
  );
}

export async function setDownloadResult(
  id: number,
  result: {
    downloadStatus: DownloadStatus;
    downloadError?: string | null;
    localPath?: string | null;
    lastCommitSha?: string | null;
    lastCommitDate?: string | null;
  },
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE submissions
     SET download_status = ?, download_error = ?, local_path = ?, last_commit_sha = ?, last_commit_date = ?
     WHERE id = ?`,
    [
      result.downloadStatus,
      result.downloadError ?? null,
      result.localPath ?? null,
      result.lastCommitSha ?? null,
      result.lastCommitDate ?? null,
      id,
    ],
  );
}

// null borra el comentario.
export async function setComment(id: number, comment: string | null): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE submissions SET comment = ? WHERE id = ?", [comment, id]);
}

// Aplica varios cambios de nota/comentario de forma atomica (R19). Sirve tambien para deshacer:
// pasar los mismos cambios con prev y new intercambiados.
// Valida cada nota contra la escala real de su asignatura y, si alguna falla, no escribe nada.
// El plugin SQL usa un pool de conexiones, asi que BEGIN/COMMIT por execute no es fiable:
// se hace en UNA sola sentencia UPDATE (atomica en SQLite) con los datos en un JSON.
export async function applyChanges(changes: GradeChange[]): Promise<void> {
  if (changes.length === 0) return;
  const db = await getDb();
  const ids = changes.map((c) => c.id);
  const marks = ids.map(() => "?").join(", ");
  const scales = await db.select<{ id: number; grade_min: number; grade_max: number }[]>(
    `SELECT sub.id, sj.grade_min, sj.grade_max FROM submissions sub
     JOIN evaluations e ON e.id = sub.evaluation_id
     JOIN group_subjects gs ON gs.id = e.group_subject_id
     JOIN subjects sj ON sj.id = gs.subject_id
     WHERE sub.id IN (${marks})`,
    ids,
  );
  const byId = new Map(scales.map((r) => [r.id, r]));
  const payload: { id: number; grade: number | null; comment: string | null }[] = [];
  for (const c of changes) {
    const scale = byId.get(c.id);
    if (!scale) throw new Error(`Entrega ${c.id} no existe`);
    let grade: number | null = null;
    if (c.newGrade !== null) {
      const check = validateGrade(c.newGrade, scale.grade_min, scale.grade_max);
      if (!check.ok) throw new Error(`La nota debe estar entre ${scale.grade_min} y ${scale.grade_max}`);
      grade = check.value;
    }
    payload.push({ id: c.id, grade, comment: c.newComment });
  }
  const json = JSON.stringify(payload);
  const pick = (field: string) =>
    `(SELECT json_extract(j.value, '$.${field}') FROM json_each(?) j WHERE json_extract(j.value, '$.id') = submissions.id)`;
  await db.execute(
    `UPDATE submissions SET grade = ${pick("grade")}, comment = ${pick("comment")}
     WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?))`,
    [json, json, json],
  );
}
