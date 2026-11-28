import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
  type RowSelectionState,
  type Table,
} from "@tanstack/react-table";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import clsx from "clsx";
import {
  AlarmClock,
  AlertTriangle,
  Ban,
  Check,
  Circle,
  CircleCheck,
  Clock,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Search,
  UserPen,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import * as submissions from "../../db/submissions";
import type { DownloadStatus, Student, Submission, SubmissionStatus } from "../../db/types";
import { validateGrade } from "../../lib/grade";
import { errorMessage } from "../../lib/errorMessage";
import { normalizeGithubUrl } from "../../lib/repoUrl";
import { matchesFilter, type SubmissionFilters } from "../../lib/submissionFilter";
import { isDelivered } from "../../lib/submissionStatus";
import { Badge, type BadgeTone } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { AddPointsDialog, BulkCommentDialog, MinMaxDialog, PenalizeLateDialog } from "./BulkActionDialogs";
import { ImportCsvDialog } from "./ImportCsvDialog";
import type { BulkRow, GradeChange } from "../../lib/bulkGrades";
import { FilterChips, FiltersPanel } from "./FiltersPanel";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import { Menu, MenuItem } from "../ui/Menu";
import { Select } from "../ui/Select";
import { Textarea } from "../ui/Textarea";
import { useToast } from "../ui/useToast";

export interface SubmissionRow {
  submission: Submission;
  student: Student;
}

// Guarda un cambio: aplica `patch` de inmediato y ejecuta `write`. Si falla, revierte y avisa.
export type SaveSubmission = (id: number, patch: Partial<Submission>, write: () => Promise<void>) => Promise<void>;

interface TableRow extends SubmissionRow {
  number: number;
}

// Datos que cambian entre renders. Van por `meta` para que las columnas sean estables:
// si las columnas se recrean, TanStack remonta todas las celdas y se pierde foco, selects y menus abiertos.
interface TableMeta {
  gradeMin: number;
  gradeMax: number;
  carrierIds: Set<number>;
  onSave: SaveSubmission;
  downloading: boolean;
  onDownload: (row: SubmissionRow) => Promise<void>;
  onEditStudent: (student: Student) => void;
}

function metaOf(table: { options: { meta?: unknown } }): TableMeta {
  return table.options.meta as TableMeta;
}

const columnHelper = createColumnHelper<TableRow>();
const collator = new Intl.Collator("es", { sensitivity: "base" });

// Clic en la fila alterna la seleccion. Los elementos interactivos y las celdas de accion la paran aqui.
const stopRowToggle = (e: MouseEvent) => e.stopPropagation();
const NO_ROW_TOGGLE_COLUMNS = new Set(["descarga", "acciones"]);

// Orden por defecto de la tabla: apellidos y luego nombres. Lo usa tambien el modo evaluacion para congelar el orden.
export function compareStudentNames(a: Student, b: Student): number {
  return collator.compare(a.last_names, b.last_names) || collator.compare(a.first_names, b.first_names);
}

// Quita acentos y pasa a minusculas para que la busqueda no dependa de tildes.
function normalizeText(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();
}

const STATUS_META: Record<SubmissionStatus, { label: string; tone: BadgeTone; Icon: LucideIcon }> = {
  pendiente: { label: "Pendiente", tone: "neutral", Icon: Clock },
  entregado: { label: "Entregado", tone: "accent", Icon: CircleCheck },
  tardia: { label: "Tardia", tone: "danger", Icon: AlarmClock },
  no_entrego: { label: "No entrego", tone: "neutral", Icon: Ban },
};

const STATUS_ORDER: SubmissionStatus[] = ["pendiente", "entregado", "tardia", "no_entrego"];

const DOWNLOAD_META: Record<DownloadStatus, { label: string; tone: BadgeTone; Icon: LucideIcon; spin: boolean }> = {
  sin_descargar: { label: "Sin descargar", tone: "neutral", Icon: Circle, spin: false },
  descargando: { label: "Descargando", tone: "accent", Icon: Loader2, spin: true },
  ok: { label: "Descargado", tone: "accent", Icon: Check, spin: false },
  error: { label: "Error", tone: "danger", Icon: AlertTriangle, spin: false },
};

function StatusBadge({ status }: { status: SubmissionStatus }) {
  const meta = STATUS_META[status];
  const { Icon } = meta;

  return (
    <Badge tone={meta.tone}>
      <span className="inline-flex items-center gap-1">
        <Icon size={12} aria-hidden="true" />
        {meta.label}
      </span>
    </Badge>
  );
}

function DownloadCell({ submission }: { submission: Submission }) {
  const meta = DOWNLOAD_META[submission.download_status];
  const { Icon } = meta;
  const title = submission.download_status === "error" ? (submission.download_error ?? "Error de descarga") : undefined;

  return (
    <span title={title}>
      <Badge tone={meta.tone}>
        <span className="inline-flex items-center gap-1">
          <Icon size={12} aria-hidden="true" className={clsx(meta.spin && "animate-spin")} />
          {meta.label}
        </span>
      </Badge>
    </span>
  );
}

// Parsea la nota escrita: vacio es null (sin nota). Devuelve ok false si esta fuera de la escala.
function parseGradeDraft(draft: string, gradeMin: number, gradeMax: number): { ok: true; grade: number | null } | { ok: false } {
  const trimmed = draft.trim().replace(",", ".");
  if (trimmed === "") return { ok: true, grade: null };
  const check = validateGrade(Number(trimmed), gradeMin, gradeMax);
  return check.ok ? { ok: true, grade: check.value } : { ok: false };
}

interface EditSubmissionDialogProps {
  submission: Submission;
  studentName: string;
  gradeMin: number;
  gradeMax: number;
  onSave: SaveSubmission;
  onClose: () => void;
  evalMode?: EvalModeProps;
}

// Edita los campos de una entrega. Solo se guardan los campos que cambiaron.
// Con `evalMode` muestra el progreso de la evaluacion y los botones Siguiente y Salir.
function EditSubmissionDialog({ submission, studentName, gradeMin, gradeMax, onSave, onClose, evalMode }: EditSubmissionDialogProps) {
  const [repoDraft, setRepoDraft] = useState(submission.repo_url ?? "");
  const [statusDraft, setStatusDraft] = useState<SubmissionStatus>(submission.status);
  const [gradeDraft, setGradeDraft] = useState(submission.grade === null ? "" : String(submission.grade));
  const [commentDraft, setCommentDraft] = useState(submission.comment ?? "");
  const [repoError, setRepoError] = useState<string | null>(null);
  const [gradeError, setGradeError] = useState<string | null>(null);

  function save() {
    setRepoError(null);
    setGradeError(null);

    const trimmedRepo = repoDraft.trim();
    let repoUrl: string | null = null;
    if (trimmedRepo !== "") {
      repoUrl = normalizeGithubUrl(trimmedRepo);
      if (repoUrl === null) {
        setRepoError("URL de GitHub invalida");
        return;
      }
    }

    const gradeParse = parseGradeDraft(gradeDraft, gradeMin, gradeMax);
    if (!gradeParse.ok) {
      setGradeError(`Entre ${gradeMin} y ${gradeMax}`);
      return;
    }
    const grade = gradeParse.grade;

    const comment = commentDraft.trim() || null;
    const repoChanged = repoUrl !== (submission.repo_url ?? null);

    // Regla automatica: solo si el usuario no toco el estado en el formulario.
    let status = statusDraft;
    if (statusDraft === submission.status && repoChanged) {
      if (repoUrl !== null && submission.status === "pendiente") status = "entregado";
      if (repoUrl === null && isDelivered(submission)) status = "pendiente";
    }

    const patch: Partial<Submission> = {};
    if (repoChanged) patch.repo_url = repoUrl;
    if (status !== submission.status) patch.status = status;
    if (grade !== submission.grade) patch.grade = grade;
    if (comment !== (submission.comment ?? null)) patch.comment = comment;

    // En modo evaluacion Guardar no cierra el dialogo: el usuario sigue en la misma entrega hasta pulsar Siguiente.
    if (!evalMode) onClose();
    if (Object.keys(patch).length === 0) return;

    const id = submission.id;
    void onSave(id, patch, async () => {
      if (patch.repo_url !== undefined) await submissions.setRepoUrl(id, repoUrl);
      if (patch.status !== undefined) await submissions.setStatus(id, status);
      if (patch.grade !== undefined) await submissions.setGrade(id, grade);
      if (patch.comment !== undefined) await submissions.setComment(id, comment);
    });
  }

  return (
    <Dialog open title={`Entrega de ${studentName}`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {evalMode && (
          <p className="text-sm text-muted tabular-nums">
            Evaluando {evalMode.position} de {evalMode.total}
          </p>
        )}
        <div className="flex flex-col gap-1">
          <Field label="Repositorio">
            <Input
              value={repoDraft}
              onChange={(e) => setRepoDraft(e.target.value)}
              placeholder="https://github.com/usuario/repo"
              aria-invalid={repoError !== null}
              className={clsx(repoError !== null && "border-danger")}
            />
          </Field>
          {/* Linea de error siempre presente para que el dialogo no cambie de altura */}
          <span className="min-h-4 text-xs text-danger">{repoError}</span>
        </div>

        <Field label="Estado">
          <Select value={statusDraft} onChange={(e) => setStatusDraft(e.target.value as SubmissionStatus)}>
            {STATUS_ORDER.map((status) => (
              <option key={status} value={status}>
                {STATUS_META[status].label}
              </option>
            ))}
          </Select>
        </Field>

        <div className="flex flex-col gap-1">
          <Field label="Nota">
            <Input
              type="number"
              min={gradeMin}
              max={gradeMax}
              step="any"
              inputMode="decimal"
              placeholder={`${gradeMin}-${gradeMax}`}
              value={gradeDraft}
              onChange={(e) => setGradeDraft(e.target.value)}
              aria-invalid={gradeError !== null}
              className={clsx("text-right tabular-nums", gradeError !== null && "border-danger")}
            />
          </Field>
          <span className="min-h-4 text-xs text-danger">{gradeError}</span>
        </div>

        <Field label="Comentario">
          <Textarea
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            rows={4}
            maxLength={2000}
          />
        </Field>

        {evalMode ? (
          <div className="flex justify-end gap-2">
            <Button onClick={evalMode.onExit}>Salir del modo evaluacion</Button>
            <Button onClick={evalMode.onNext}>Siguiente</Button>
            <Button variant="primary" onClick={save}>
              Guardar
            </Button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancelar</Button>
            <Button variant="primary" onClick={save}>
              Guardar
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

interface BulkGradeDialogProps {
  count: number;
  gradeMin: number;
  gradeMax: number;
  onConfirm: (grade: number | null) => Promise<void>;
  onClose: () => void;
}

// Pone la misma nota a las entregas seleccionadas. Nota vacia quita la nota.
function BulkGradeDialog({ count, gradeMin, gradeMax, onConfirm, onClose }: BulkGradeDialogProps) {
  const [gradeDraft, setGradeDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    const parsed = parseGradeDraft(gradeDraft, gradeMin, gradeMax);
    if (!parsed.ok) {
      setError(`Entre ${gradeMin} y ${gradeMax}`);
      return;
    }
    setBusy(true);
    try {
      await onConfirm(parsed.grade);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open title="Poner nota" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Se aplicara a {count} {count === 1 ? "entrega" : "entregas"}.
        </p>

        <div className="flex flex-col gap-1">
          <Field label="Nota (vacia para quitarla)">
            <Input
              type="number"
              min={gradeMin}
              max={gradeMax}
              step="any"
              inputMode="decimal"
              placeholder={`${gradeMin}-${gradeMax}`}
              value={gradeDraft}
              onChange={(e) => setGradeDraft(e.target.value)}
              aria-invalid={error !== null}
              className={clsx("text-right tabular-nums", error !== null && "border-danger")}
            />
          </Field>
          {/* Linea de error siempre presente para que el dialogo no cambie de altura */}
          <span className="min-h-4 text-xs text-danger">{error}</span>
        </div>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            Guardar
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

interface BulkStatusDialogProps {
  count: number;
  onConfirm: (status: SubmissionStatus) => Promise<void>;
  onClose: () => void;
}

// Cambia el estado de las entregas seleccionadas. No aplica las reglas automaticas de EditSubmissionDialog.
function BulkStatusDialog({ count, onConfirm, onClose }: BulkStatusDialogProps) {
  const [statusDraft, setStatusDraft] = useState<SubmissionStatus>("pendiente");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    setBusy(true);
    try {
      await onConfirm(statusDraft);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open title="Cambiar estado" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Se aplicara a {count} {count === 1 ? "entrega" : "entregas"}.
        </p>

        <div className="flex flex-col gap-1">
          <Field label="Estado">
            <Select value={statusDraft} onChange={(e) => setStatusDraft(e.target.value as SubmissionStatus)}>
              {STATUS_ORDER.map((status) => (
                <option key={status} value={status}>
                  {STATUS_META[status].label}
                </option>
              ))}
            </Select>
          </Field>
          {/* Linea de error siempre presente para que el dialogo no cambie de altura */}
          <span className="min-h-4 text-xs text-danger">{error}</span>
        </div>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            Guardar
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// Checkbox de cabecera: marca o desmarca solo las filas visibles (las que pasan busqueda y filtro).
function SelectAllCheckbox({ table }: { table: Table<TableRow> }) {
  const rows = table.getRowModel().rows;
  const allSelected = rows.length > 0 && rows.every((row) => row.getIsSelected());

  return (
    <input
      type="checkbox"
      className="accent-accent"
      checked={allSelected}
      disabled={rows.length === 0}
      onChange={(e) => {
        const checked = e.target.checked;
        table.setRowSelection((prev: RowSelectionState) => {
          const next = { ...prev };
          for (const row of rows) {
            if (checked) next[row.id] = true;
            else delete next[row.id];
          }
          return next;
        });
      }}
      aria-label="Seleccionar todas las entregas visibles"
    />
  );
}

const MENU_GAP = 8;

interface RowContextMenuProps {
  x: number;
  y: number;
  count: number;
  onGrade: () => void;
  onStatus: () => void;
  onDialog: (kind: BulkKind) => void;
  onClose: () => void;
}

type BulkKind = "points" | "late" | "minmax" | "comment" | "import";

// Menu flotante en la posicion del cursor, con el mismo estilo que Menu. Se cierra con clic fuera, Esc o al elegir una opcion.
function RowContextMenu({ x, y, count, onGrade, onStatus, onDialog, onClose }: RowContextMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  // Se mide tras montar el panel (oculto) para que no salga fuera de la ventana.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const { offsetWidth: width, offsetHeight: height } = panel;
    setCoords({
      top: Math.max(MENU_GAP, Math.min(y, window.innerHeight - height - MENU_GAP)),
      left: Math.max(MENU_GAP, Math.min(x, window.innerWidth - width - MENU_GAP)),
    });
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      aria-label="Acciones sobre las entregas seleccionadas"
      className="fixed z-[60] flex w-52 flex-col gap-0.5 rounded-md border border-line bg-surface p-1 shadow-sm"
      style={{ top: coords?.top ?? 0, left: coords?.left ?? 0, visibility: coords ? "visible" : "hidden" }}
    >
      <MenuItem onClick={onGrade}>Poner nota ({count})</MenuItem>
      <MenuItem onClick={onStatus}>Cambiar estado ({count})</MenuItem>
      <MenuItem onClick={() => onDialog("points")}>Sumar o restar puntos ({count})</MenuItem>
      <MenuItem onClick={() => onDialog("late")}>Penalizar tardias ({count})</MenuItem>
      <MenuItem onClick={() => onDialog("minmax")}>Nota minima / limite ({count})</MenuItem>
      <MenuItem onClick={() => onDialog("comment")}>Comentario en masa ({count})</MenuItem>
      <MenuItem onClick={() => onDialog("import")}>Importar notas (CSV)</MenuItem>
    </div>,
    document.body,
  );
}

const DOWNLOAD_LABEL: Record<DownloadStatus, string> = {
  sin_descargar: "Descargar",
  descargando: "Descargar",
  ok: "Actualizar",
  error: "Reintentar",
};

// El dialogo de edicion vive aqui (no en SubmissionsTable) para que abrirlo no cambie `meta` ni las columnas.
function ActionsCell({
  submission,
  studentName,
  gradeMin,
  gradeMax,
  onSave,
  busy,
  onDownload,
  onEditStudent,
}: {
  submission: Submission;
  studentName: string;
  gradeMin: number;
  gradeMax: number;
  onSave: SaveSubmission;
  busy: boolean;
  onDownload: () => Promise<void>;
  onEditStudent: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const toast = useToast();
  const repoUrl = submission.repo_url;
  const localPath = submission.local_path;

  async function run(action: () => Promise<void>) {
    try {
      await action();
    } catch (err) {
      toast.show(errorMessage(err));
    }
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        variant="ghost"
        size="icon"
        onClick={() => setEditing(true)}
        aria-label={`Editar entrega de ${studentName}`}
        title="Editar entrega"
      >
        <Pencil size={14} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={onEditStudent}
        aria-label={`Editar estudiante ${studentName}`}
        title="Editar estudiante"
      >
        <UserPen size={14} />
      </Button>
      <Menu label={`Acciones de ${studentName}`} trigger={<MoreHorizontal size={14} />}>
        {(close) => (
          <>
            <MenuItem
              disabled={!repoUrl}
              onClick={() => {
                close();
                if (repoUrl) void run(() => openUrl(repoUrl));
              }}
            >
              Abrir en GitHub
            </MenuItem>
            <MenuItem
              disabled={!localPath}
              onClick={() => {
                close();
                if (localPath) void run(() => openPath(localPath));
              }}
            >
              Abrir carpeta local
            </MenuItem>
            <MenuItem
              disabled={!repoUrl || busy}
              onClick={() => {
                close();
                void run(onDownload);
              }}
            >
              {DOWNLOAD_LABEL[submission.download_status]}
            </MenuItem>
          </>
        )}
      </Menu>
      {editing && (
        <EditSubmissionDialog
          submission={submission}
          studentName={studentName}
          gradeMin={gradeMin}
          gradeMax={gradeMax}
          onSave={onSave}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}

export type EvalModeProps = { submissionId: number; position: number; total: number; onNext: () => void; onExit: () => void };

interface SubmissionsTableProps {
  rows: SubmissionRow[];
  gradeMin: number;
  gradeMax: number;
  // Nota minima para aprobar (Subject.grade_pass). Solo la usan los filtros aprobados y suspensos.
  gradePass: number;
  onSave: SaveSubmission;
  // Estudiantes que arrastran la asignatura de esta evaluacion.
  carrierIds: Set<number>;
  // Hay una descarga en curso: las acciones de descarga por fila quedan deshabilitadas.
  downloading: boolean;
  onDownload: (row: SubmissionRow) => Promise<void>;
  filters: SubmissionFilters;
  onFiltersChange: (filters: SubmissionFilters) => void;
  onPasteStudents: () => void;
  onAddStudent: () => void;
  onEditStudent: (student: Student) => void;
  // Acciones masivas sobre las entregas seleccionadas. Tras exito se limpia la seleccion.
  onBulkGrade: (ids: number[], grade: number | null) => Promise<void>;
  onBulkStatus: (ids: number[], status: SubmissionStatus) => Promise<void>;
  // Aplica cambios de nota/comentario de forma atomica (applyChanges). Los errores se propagan al dialogo.
  onApplyChanges: (changes: GradeChange[]) => Promise<void>;
  // Ultimo cambio en masa que se puede deshacer; null oculta el boton.
  lastBulk: GradeChange[] | null;
  onUndoBulk: () => Promise<void>;
  evalMode?: EvalModeProps;
}

export function SubmissionsTable({
  rows,
  gradeMin,
  gradeMax,
  gradePass,
  carrierIds,
  onSave,
  downloading,
  onDownload,
  filters,
  onFiltersChange,
  onPasteStudents,
  onAddStudent,
  onEditStudent,
  onBulkGrade,
  onBulkStatus,
  onApplyChanges,
  lastBulk,
  onUndoBulk,
  evalMode,
}: SubmissionsTableProps) {
  const [query, setQuery] = useState("");
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [bulkDialog, setBulkDialog] = useState<"grade" | "status" | BulkKind | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // La entrega en evaluacion se busca en todas las filas, no solo en las visibles por busqueda o filtro.
  const evalRow = evalMode ? rows.find((row) => row.submission.id === evalMode.submissionId) : undefined;

  const sorted = useMemo(() => [...rows].sort((a, b) => compareStudentNames(a.student, b.student)), [rows]);

  // Si la entrega en evaluacion ya no existe, el modo queda sin dialogo: se sale del modo.
  useEffect(() => {
    if (evalMode && !evalRow) evalMode.onExit();
  }, [evalMode, evalRow]);

  // `data` de la tabla debe ser estable: un array nuevo en cada render dispara el auto-reset de TanStack
  // y provoca un bucle de renders que congela la pantalla.
  const visible = useMemo<TableRow[]>(() => {
    const q = normalizeText(query.trim());
    const scale = { min: gradeMin, max: gradeMax, pass: gradePass };
    return sorted
      .map((row, index) => ({ ...row, number: index + 1 }))
      .filter(
        (row) =>
          matchesFilter(row.submission, filters, scale) &&
          (q === "" || normalizeText(`${row.student.first_names} ${row.student.last_names}`).includes(q)),
      );
  }, [sorted, query, filters, gradeMin, gradeMax, gradePass]);

  // Cambiar un filtro (select, panel o chips) limpia la seleccion, como hacia el select de antes.
  function changeFilters(next: SubmissionFilters) {
    onFiltersChange(next);
    setRowSelection({});
  }

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: "seleccion",
        header: ({ table }) => <SelectAllCheckbox table={table} />,
        size: 48,
        cell: (info) => (
          <input
            type="checkbox"
            className="accent-accent"
            checked={info.row.getIsSelected()}
            onChange={info.row.getToggleSelectedHandler()}
            onClick={stopRowToggle}
            aria-label={`Seleccionar entrega de ${info.row.original.student.first_names} ${info.row.original.student.last_names}`}
          />
        ),
      }),
      columnHelper.accessor("number", {
        header: "#",
        size: 48,
        cell: (info) => <span className="text-muted tabular-nums">{info.getValue()}</span>,
      }),
      columnHelper.display({
        id: "estudiante",
        header: "Estudiante",
        cell: (info) => {
          const { student, submission } = info.row.original;
          const comment = (submission.comment ?? "").trim();
          const isCarrier = metaOf(info.table).carrierIds.has(student.id);
          return (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">
                {student.first_names} {student.last_names}
              </span>
              {isCarrier && <Badge tone="danger">Arrastre</Badge>}
              {comment !== "" && (
                <span title={comment} className="shrink-0" onClick={stopRowToggle}>
                  <MessageSquare size={12} aria-label="Tiene comentario" className="text-accent" />
                </span>
              )}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: "estado",
        header: "Estado",
        size: 160,
        cell: (info) => <StatusBadge status={info.row.original.submission.status} />,
      }),
      columnHelper.display({
        id: "descarga",
        header: "Descarga",
        size: 140,
        cell: (info) => <DownloadCell submission={info.row.original.submission} />,
      }),
      columnHelper.display({
        id: "nota",
        header: "Nota",
        size: 100,
        cell: (info) => {
          const { grade } = info.row.original.submission;
          return <span className="block text-right tabular-nums">{grade === null ? "-" : grade}</span>;
        },
      }),
      columnHelper.display({
        id: "acciones",
        header: () => <span className="sr-only">Acciones</span>,
        size: 104,
        cell: (info) => {
          const { submission, student } = info.row.original;
          const meta = metaOf(info.table);
          return (
            <ActionsCell
              submission={submission}
              studentName={`${student.first_names} ${student.last_names}`}
              gradeMin={meta.gradeMin}
              gradeMax={meta.gradeMax}
              onSave={meta.onSave}
              busy={meta.downloading}
              onDownload={() => meta.onDownload(info.row.original)}
              onEditStudent={() => meta.onEditStudent(student)}
            />
          );
        },
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: visible,
    columns,
    getCoreRowModel: getCoreRowModel(),
    autoResetAll: false,
    getRowId: (row) => String(row.submission.id),
    state: { rowSelection },
    onRowSelectionChange: setRowSelection,
    meta: { gradeMin, gradeMax, carrierIds, onSave, downloading, onDownload, onEditStudent } satisfies TableMeta,
  });

  // Solo cuentan las filas que hay en la tabla (visibles), porque getSelectedRowModel recorre las filas actuales.
  const selectedIds = table.getSelectedRowModel().rows.map((row) => row.original.submission.id);
  const visibleRows = table.getRowModel().rows;
  const selectedBulkRows = table.getSelectedRowModel().rows.map(
    (r): BulkRow => ({ id: r.original.submission.id, status: r.original.submission.status, grade: r.original.submission.grade, comment: r.original.submission.comment }),
  );
  const scale = { min: gradeMin, max: gradeMax };
  const applyBulk = async (changes: GradeChange[]) => {
    await onApplyChanges(changes);
    setRowSelection({});
    setBulkDialog(null);
  };
  const dialogProps = { rows: selectedBulkRows, scale, onApply: applyBulk, onClose: () => setBulkDialog(null) };
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((row) => row.getIsSelected());

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="relative min-w-0 max-w-xs flex-1">
            <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setRowSelection({});
              }}
              placeholder="Buscar estudiante"
              aria-label="Buscar estudiante"
              className="pl-8"
            />
          </div>
          <FiltersPanel filters={filters} onChange={changeFilters} scale={{ min: gradeMin, max: gradeMax, pass: gradePass }} />
        </div>
        <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-2">
          <span className="whitespace-nowrap text-sm text-muted tabular-nums">{selectedIds.length} seleccionados</span>
          <Button
            disabled={visibleRows.length === 0}
            onClick={() =>
              setRowSelection((prev: RowSelectionState) => {
                const next = { ...prev };
                for (const row of visibleRows) {
                  if (allVisibleSelected) delete next[row.id];
                  else next[row.id] = true;
                }
                return next;
              })
            }
          >
            {allVisibleSelected ? "Deseleccionar todos" : `Seleccionar todos (${visibleRows.length})`}
          </Button>
          <Button
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setContextMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            Acciones
          </Button>
          {lastBulk && <Button onClick={() => void onUndoBulk()}>Deshacer ({lastBulk.length})</Button>}
          <Button onClick={onPasteStudents}>Pegar lista</Button>
          <Button variant="primary" onClick={onAddStudent}>
            + Estudiante
          </Button>
        </div>
      </div>

      <FilterChips filters={filters} onChange={changeFilters} />

      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <table className="w-full table-fixed border-collapse text-left">
          <thead className="bg-hover text-muted">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="h-9">
                {headerGroup.headers.map((header) => (
                  <th key={header.id} style={{ width: header.id === "estudiante" ? undefined : header.getSize() }} className="px-3 font-medium">
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                className={clsx("h-10 cursor-pointer border-t border-line hover:bg-hover", row.getIsSelected() && "bg-hover")}
                onClick={() => row.toggleSelected()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  // Si la fila no estaba seleccionada, el menu actua solo sobre ella. Si lo estaba, sobre la seleccion actual.
                  if (!row.getIsSelected()) setRowSelection({ [row.id]: true });
                  setContextMenu({ x: e.clientX, y: e.clientY });
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <td
                    key={cell.id}
                    className="px-3 align-middle"
                    onClick={NO_ROW_TOGGLE_COLUMNS.has(cell.column.id) ? stopRowToggle : undefined}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
            {table.getRowModel().rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-6 text-center text-muted">
                  Ninguna entrega coincide con la busqueda o el filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {bulkDialog === "grade" && (
        <BulkGradeDialog
          count={selectedIds.length}
          gradeMin={gradeMin}
          gradeMax={gradeMax}
          onConfirm={async (grade) => {
            await onBulkGrade(selectedIds, grade);
            setRowSelection({});
            setBulkDialog(null);
          }}
          onClose={() => setBulkDialog(null)}
        />
      )}
      {bulkDialog === "status" && (
        <BulkStatusDialog
          count={selectedIds.length}
          onConfirm={async (status) => {
            await onBulkStatus(selectedIds, status);
            setRowSelection({});
            setBulkDialog(null);
          }}
          onClose={() => setBulkDialog(null)}
        />
      )}
      {bulkDialog === "points" && <AddPointsDialog {...dialogProps} />}
      {bulkDialog === "late" && <PenalizeLateDialog {...dialogProps} />}
      {bulkDialog === "minmax" && <MinMaxDialog {...dialogProps} />}
      {bulkDialog === "comment" && <BulkCommentDialog {...dialogProps} />}
      {bulkDialog === "import" && (
        <ImportCsvDialog
          {...dialogProps}
          rows={rows.map((r) => ({ submissionId: r.submission.id, student: r.student, grade: r.submission.grade, comment: r.submission.comment }))}
        />
      )}
      {contextMenu && (
        <RowContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          count={selectedIds.length}
          onGrade={() => {
            closeContextMenu();
            setBulkDialog("grade");
          }}
          onStatus={() => {
            closeContextMenu();
            setBulkDialog("status");
          }}
          onDialog={(kind) => {
            closeContextMenu();
            setBulkDialog(kind);
          }}
          onClose={closeContextMenu}
        />
      )}
      {evalMode && evalRow && (
        <EditSubmissionDialog
          key={evalRow.submission.id}
          submission={evalRow.submission}
          studentName={`${evalRow.student.first_names} ${evalRow.student.last_names}`}
          gradeMin={gradeMin}
          gradeMax={gradeMax}
          onSave={onSave}
          onClose={evalMode.onExit}
          evalMode={evalMode}
        />
      )}
    </div>
  );
}
