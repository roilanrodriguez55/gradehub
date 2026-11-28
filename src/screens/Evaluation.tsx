import { openPath } from "@tauri-apps/plugin-opener";
import { ClipboardCheck, Download, FileText, FolderOpen, Pencil, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { EvaluationFormDialog } from "../components/dialogs/EvaluationFormDialog";
import { PasteStudentsDialog } from "../components/dialogs/PasteStudentsDialog";
import { StudentFormDialog } from "../components/dialogs/StudentFormDialog";
import PdfPreviewScreen from "../components/pdf/PdfPreviewScreen";
import {
  SubmissionsTable,
  compareStudentNames,
  type EvalModeProps,
  type SaveSubmission,
  type SubmissionRow,
} from "../components/evaluation/SubmissionsTable";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { LoadError } from "../components/ui/LoadError";
import { EmptyState } from "../components/ui/EmptyState";
import { useToast } from "../components/ui/useToast";
import { useDataVersion } from "../context/DataVersionContext";
import * as evaluations from "../db/evaluations";
import * as groupSubjects from "../db/groupSubjects";
import * as groups from "../db/groups";
import * as students from "../db/students";
import * as subjects from "../db/subjects";
import * as submissions from "../db/submissions";
import type {
  Evaluation as EvaluationRecord,
  Group,
  GroupSubject,
  Student,
  Submission,
  SubmissionStatus,
  Subject,
} from "../db/types";
import { checkGit } from "../lib/git";
import {
  downloadMany,
  isDownloading,
  readGitPath,
  resolveEvaluationFolder,
  studentFolders,
  topicFolderStatus,
} from "../lib/download";
import { formatDueDate } from "../lib/dueDate";
import { errorMessage } from "../lib/errorMessage";
import { defaultFilters, type SubmissionFilters } from "../lib/submissionFilter";
import { isDelivered, isEvaluable } from "../lib/submissionStatus";
import { invertChanges, type GradeChange } from "../lib/bulkGrades";
import { useLoadState } from "../lib/useLoad";

interface EvaluationPage {
  evaluation: EvaluationRecord;
  subject: Subject;
  link: GroupSubject;
  group: Group;
  students: Student[];
  rows: SubmissionRow[];
  carrierIds: Set<number>;
}

async function loadEvaluationPage(id: number): Promise<EvaluationPage | null> {
  const evaluation = await evaluations.get(id);
  if (!evaluation) return null;
  const link = await groupSubjects.get(evaluation.group_subject_id);
  if (!link) return null;
  const [group, subject, evaluationStudents, subs, carrierIds] = await Promise.all([
    groups.get(link.group_id),
    subjects.get(link.subject_id),
    students.listByEvaluation(id),
    submissions.listByEvaluation(id),
    students.carrierIdsByEvaluation(id),
  ]);
  if (!group || !subject) return null;
  const studentById = new Map(evaluationStudents.map((s) => [s.id, s]));
  const rows: SubmissionRow[] = [];
  for (const submission of subs) {
    const student = studentById.get(submission.student_id);
    if (student) rows.push({ submission, student });
  }
  return { evaluation, subject, link, group, students: evaluationStudents, rows, carrierIds };
}

function ProgressStat({ label, done, total }: { label: string; done: number; total: number }) {
  const pct = total === 0 ? 0 : (done / total) * 100;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-muted">{label}</span>
        <span className="font-semibold tabular-nums">
          {done} / {total}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-1 rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function Evaluation() {
  const { id } = useParams();
  const evaluationId = Number(id);
  const navigate = useNavigate();
  const { version, refresh } = useDataVersion();
  const toast = useToast();

  const pageState = useLoadState(
    () => (Number.isInteger(evaluationId) ? loadEvaluationPage(evaluationId) : Promise.resolve(null)),
    [evaluationId, version],
  );
  const page = pageState.data;

  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [addingStudent, setAddingStudent] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [pasting, setPasting] = useState(false);
  // Filtros de la tabla de entregas (atajo o personalizados).
  const [filters, setFilters] = useState<SubmissionFilters>(defaultFilters);
  const [busy, setBusy] = useState(false);
  // Progreso de la descarga en curso (una a la vez). Si la pantalla se monta con una descarga activa,
  // el progreso se ve como indeterminado hasta que cambian los datos. La guardia real vive en download.ts.
  const [downloading, setDownloading] = useState<{ done: number; total: number } | null>(() =>
    isDownloading(evaluationId) ? { done: 0, total: 0 } : null,
  );
  // Cambios aplicados de forma optimista hasta que llega la recarga de datos.
  const [patches, setPatches] = useState<Record<number, Partial<Submission>>>({});
  // Modo evaluacion: ids de las entregas evaluables congelados al iniciar, y la posicion actual.
  const [evalIds, setEvalIds] = useState<number[] | null>(null);
  const [evalIndex, setEvalIndex] = useState(0);

  useEffect(() => {
    setPatches({});
  }, [page]);

  // Sincroniza el estado de descarga con la guardia al cambiar los datos (por ejemplo, al terminar una corrida).
  useEffect(() => {
    if (isDownloading(evaluationId)) setDownloading((prev) => prev ?? { done: 0, total: 0 });
    else setDownloading(null);
  }, [evaluationId, version]);

  // Ultimos cambios en masa (nota y comentario), para deshacerlos. Cualquier otra escritura los invalida.
  const [lastBulk, setLastBulk] = useState<GradeChange[] | null>(null);
  const saveSubmission: SaveSubmission = useCallback(
    async (submissionId, patch, write) => {
      setLastBulk(null);
      setPatches((prev) => ({ ...prev, [submissionId]: { ...prev[submissionId], ...patch } }));
      try {
        await write();
      } catch (err) {
        setPatches((prev) => {
          const next = { ...prev };
          delete next[submissionId];
          return next;
        });
        toast.show(errorMessage(err));
      } finally {
        refresh();
      }
    },
    [refresh, toast],
  );

  // Calificacion y estado en lote. Los errores se propagan para que el dialogo los muestre.
  const saveBulkGrade = useCallback(
    async (ids: number[], grade: number | null) => {
      setLastBulk(null);
      try {
        await submissions.setGradeMany(ids, grade);
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  // Al cambiar de evaluacion se reinician los filtros y el ultimo cambio en masa deshacible.
  useEffect(() => {
    setLastBulk(null);
    setFilters(defaultFilters);
  }, [evaluationId]);
  const applyBulkChanges = useCallback(
    async (changes: GradeChange[]) => {
      try {
        await submissions.applyChanges(changes);
        setLastBulk(changes);
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  // Si la reversa falla (por ejemplo, la escala cambio), se muestra el error y lastBulk se conserva.
  const undoBulk = useCallback(async () => {
    if (!lastBulk) return;
    try {
      await submissions.applyChanges(invertChanges(lastBulk));
      setLastBulk(null);
      toast.show("Cambios deshechos", undefined, { variant: "success" });
    } catch (err) {
      toast.show(errorMessage(err));
    } finally {
      refresh();
    }
  }, [lastBulk, refresh, toast]);

  const saveBulkStatus = useCallback(
    async (ids: number[], status: SubmissionStatus) => {
      setLastBulk(null);
      try {
        await submissions.setStatusMany(ids, status);
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  const rows = useMemo<SubmissionRow[]>(
    () =>
      page
        ? page.rows.map((row) => ({
            ...row,
            submission: { ...row.submission, ...patches[row.submission.id] },
          }))
        : [],
    [page, patches],
  );

  // Carpeta del tema (ruta y si ya existe en disco). Se recalcula al cambiar datos, por ejemplo tras descargar.
  const subjectFolder = page?.link.download_folder ?? null;
  const topicName = page?.evaluation.topic ?? null;
  const [topicStatus, setTopicStatus] = useState<{ path: string; exists: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (topicName === null) {
      setTopicStatus(null);
      return;
    }
    topicFolderStatus(subjectFolder, topicName)
      .catch(() => null)
      .then((status) => {
        if (!cancelled) setTopicStatus(status);
      });
    return () => {
      cancelled = true;
    };
  }, [subjectFolder, topicName, version]);

  if (pageState.error !== null) return <LoadError message={pageState.error} onRetry={pageState.reload} />;
  if (page === undefined) return <p className="text-muted">Cargando...</p>;
  if (page === null) return <p className="text-muted">Evaluacion no encontrada.</p>;

  const { evaluation, subject, link, group, students: groupStudents } = page;
  const total = rows.length;
  const delivered = rows.filter((r) => isDelivered(r.submission)).length;
  const withLink = rows.filter((r) => r.submission.repo_url !== null);
  const downloaded = withLink.filter((r) => r.submission.download_status === "ok").length;
  const graded = rows.filter((r) => isDelivered(r.submission) && r.submission.grade !== null).length;
  const evaluableCount = rows.filter((r) => isEvaluable(r.submission)).length;

  function startEvalMode() {
    setEvalIds(
      rows
        .filter((r) => isEvaluable(r.submission))
        .sort((a, b) => compareStudentNames(a.student, b.student))
        .map((r) => r.submission.id),
    );
    setEvalIndex(0);
  }

  function evalNext() {
    if (evalIds === null) return;
    if (evalIndex + 1 >= evalIds.length) setEvalIds(null);
    else setEvalIndex(evalIndex + 1);
  }

  const evalMode: EvalModeProps | undefined =
    evalIds === null
      ? undefined
      : {
          submissionId: evalIds[evalIndex],
          position: evalIndex + 1,
          total: evalIds.length,
          onNext: evalNext,
          onExit: () => setEvalIds(null),
        };

  // Descarga las filas indicadas (con repositorio). Sirve para "Descargar todos" y para una fila.
  async function runDownloads(targets: SubmissionRow[]) {
    const withRepo = targets.filter((r) => r.submission.repo_url !== null);
    if (withRepo.length === 0 || downloading !== null) return;
    setDownloading({ done: 0, total: withRepo.length });
    try {
      const gitPath = await readGitPath();
      await checkGit(gitPath ?? undefined);
      const topicFolder = await resolveEvaluationFolder(link, evaluation.topic);
      if (topicFolder === null) return;

      const summary = await downloadMany(
        withRepo.map((row) => ({
          submission: row.submission,
          studentName: `${row.student.first_names} ${row.student.last_names}`,
        })),
        {
          evaluation,
          gitPath,
          topicFolder,
          folders: studentFolders(groupStudents),
          onProgress: (done, total) => setDownloading({ done, total }),
          onChange: refresh,
        },
      );
      const failedCount = summary.failed.length;
      toast.show(`${summary.ok} ok, ${failedCount} con error`, undefined, {
        variant: failedCount === 0 ? "success" : "error",
      });
    } catch (err) {
      toast.show(errorMessage(err));
    } finally {
      setDownloading(null);
      refresh();
    }
  }

  async function openEvaluationFolder() {
    if (!topicStatus?.exists) return;
    try {
      await openPath(topicStatus.path);
    } catch (err) {
      toast.show(errorMessage(err));
    }
  }

  const openFolderTitle =
    subjectFolder === null
      ? "La asignatura no tiene carpeta de descargas"
      : topicStatus?.exists === false
        ? "Todavia no existe la carpeta de este tema. Descarga los repositorios primero"
        : undefined;

  const failedDownloads = rows.filter((r) => r.submission.download_status === "error");

  async function deleteEvaluation() {
    if (busy) return;
    setBusy(true);
    try {
      await evaluations.remove(evaluation.id);
      setConfirmDelete(false);
      navigate(`/grupo/${group.id}`);
    } catch (err) {
      toast.show(errorMessage(err));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold">{evaluation.topic}</h1>
          <p className="truncate text-muted">{evaluation.title}</p>
          <p className="text-muted">
            {subject.name} / {group.name} /{" "}
            {evaluation.due_date ? `Limite ${formatDueDate(evaluation.due_date)}` : "Sin limite"}
          </p>
          <p className="truncate text-sm text-muted" title={subjectFolder ?? undefined}>
            {subjectFolder === null
              ? "Sin carpeta de descargas (se pedira al descargar)"
              : `Descargas en: ${topicStatus?.path ?? subjectFolder}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={startEvalMode} disabled={evaluableCount === 0}>
            <ClipboardCheck size={14} />
            Modo evaluacion
          </Button>
          <Button
            onClick={() => void openEvaluationFolder()}
            disabled={!topicStatus?.exists}
            title={openFolderTitle}
          >
            <FolderOpen size={14} />
            Abrir carpeta
          </Button>
          <Button onClick={() => setEditing(true)} disabled={busy}>
            <Pencil size={14} />
            Editar
          </Button>
          <Button variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)} disabled={busy}>
            <Trash2 size={14} />
            Eliminar
          </Button>
        </div>
      </header>

      {failedDownloads.length > 0 && (
        <details className="rounded-lg border border-line bg-surface p-4">
          <summary className="cursor-pointer font-medium">Errores de descarga ({failedDownloads.length})</summary>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {failedDownloads.map((row) => (
              <li key={row.submission.id}>
                <span className="font-medium">
                  {row.student.first_names} {row.student.last_names}
                </span>
                : <span className="text-danger">{row.submission.download_error}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {page.students.length === 0 ? (
        <EmptyState
          icon={<Users size={32} />}
          title="Este grupo no tiene estudiantes"
          description="Agrega estudiantes al grupo para ver sus entregas aqui."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => setPasting(true)}>
                Pegar lista
              </Button>
              <Button onClick={() => setAddingStudent(true)}>+ Estudiante</Button>
              <Button onClick={() => navigate(`/grupo/${group.id}`)}>Ir al grupo</Button>
            </div>
          }
        />
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-3">
            <ProgressStat label="Entregaron" done={delivered} total={total} />
            <ProgressStat label="Descargados" done={downloaded} total={withLink.length} />
            <ProgressStat label="Calificados" done={graded} total={delivered} />
          </section>

          <div className="flex flex-wrap gap-2">
            <Button disabled={withLink.length === 0 || downloading !== null} onClick={() => void runDownloads(withLink)}>
              <Download size={14} />
              {downloading
                ? downloading.total === 0
                  ? "Descargando..."
                  : `Descargando ${downloading.done}/${downloading.total}`
                : "Descargar todos"}
            </Button>
            <Button onClick={() => setExporting(true)}>
              <FileText size={14} />
              Generar PDF
            </Button>
          </div>
          {downloading && (
            <div
              className="h-1 overflow-hidden rounded-full bg-hover"
              role="progressbar"
              aria-label="Progreso de descarga"
              aria-valuemin={0}
              aria-valuemax={downloading.total}
              aria-valuenow={downloading.done}
            >
              <div
                className="h-1 rounded-full bg-accent"
                style={{ width: `${downloading.total === 0 ? 0 : (downloading.done / downloading.total) * 100}%` }}
              />
            </div>
          )}

          <SubmissionsTable
            rows={rows}
            gradeMin={subject.grade_min}
            gradeMax={subject.grade_max}
            gradePass={subject.grade_pass}
            carrierIds={page.carrierIds}
            onSave={saveSubmission}
            onBulkGrade={saveBulkGrade}
            onBulkStatus={saveBulkStatus}
            onApplyChanges={applyBulkChanges}
            lastBulk={lastBulk}
            onUndoBulk={undoBulk}
            evalMode={evalMode}
            downloading={downloading !== null}
            onDownload={(row) => runDownloads([row])}
            filters={filters}
            onFiltersChange={setFilters}
            onPasteStudents={() => setPasting(true)}
            onAddStudent={() => setAddingStudent(true)}
            onEditStudent={setEditingStudent}
          />
        </>
      )}

      {editing && (
        <EvaluationFormDialog
          groupSubjectId={evaluation.group_subject_id}
          evaluation={evaluation}
          onClose={() => setEditing(false)}
        />
      )}

      {addingStudent && <StudentFormDialog groupId={group.id} onClose={() => setAddingStudent(false)} />}
      {editingStudent !== null && (
        <StudentFormDialog groupId={group.id} student={editingStudent} onClose={() => setEditingStudent(null)} />
      )}
      {pasting && <PasteStudentsDialog groupId={group.id} onClose={() => setPasting(false)} />}

      <PdfPreviewScreen
        evaluationId={evaluation.id}
        open={exporting}
        filters={filters}
        onClose={() => setExporting(false)}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Eliminar evaluacion"
        message={
          <>
            Se borraran la evaluacion {evaluation.topic} y sus entregas. Esta accion no se puede deshacer.
          </>
        }
        confirmLabel="Eliminar"
        danger
        busy={busy}
        onConfirm={() => void deleteEvaluation()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
