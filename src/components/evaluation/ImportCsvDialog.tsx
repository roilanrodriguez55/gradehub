import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useMemo, useState } from "react";
import { buildImportChanges, parseGradesCsv, type CsvStudent } from "../../lib/bulkGrades";
import { errorMessage } from "../../lib/errorMessage";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Textarea } from "../ui/Textarea";
import { PreviewDialog, type BulkDialogProps } from "./BulkActionDialogs";

export interface ImportRow {
  submissionId: number;
  student: CsvStudent;
  grade: number | null;
  comment: string | null;
}

// Importa notas desde un CSV (archivo o texto pegado). Se aplica a todas las entregas de la evaluacion.
export function ImportCsvDialog({
  rows,
  scale,
  onApply,
  onClose,
}: Omit<BulkDialogProps, "rows"> & { rows: ImportRow[] }) {
  const [text, setText] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);

  const parsed = useMemo(() => {
    if (text.trim() === "") return null;
    const { rows: ok, errors } = parseGradesCsv(text, rows.map((r) => r.student), scale);
    const result = buildImportChanges(
      ok,
      rows.map((r) => ({ id: r.submissionId, studentId: r.student.id, grade: r.grade, comment: r.comment })),
      scale,
    );
    return { ok, errors, result };
  }, [text, rows, scale]);

  async function pickFile() {
    setFileError(null);
    try {
      const path = await open({ multiple: false, filters: [{ name: "CSV", extensions: ["csv", "txt"] }] });
      if (typeof path === "string") setText(await readTextFile(path));
    } catch (err) {
      setFileError(errorMessage(err));
    }
  }

  const nameOf = (id: number) => {
    const s = rows.find((r) => r.submissionId === id)?.student;
    return s ? `${s.first_names} ${s.last_names}` : String(id);
  };
  const changes = parsed?.result.ok ? parsed.result.changes : [];

  return (
    <PreviewDialog
      title="Importar notas (CSV)"
      total={rows.length}
      result={parsed?.result ?? null}
      onApply={onApply}
      onClose={onClose}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Button onClick={() => void pickFile()}>Elegir archivo CSV</Button>
          <span className="text-xs text-danger">{fileError}</span>
        </div>
        <Field label="O pega el texto (encabezado: estudiante,nota)">
          <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" />
        </Field>
      </div>
      {parsed && (
        <div className="flex max-h-48 flex-col gap-1 overflow-auto text-xs">
          {changes.map((c) => (
            <span key={c.id} className="tabular-nums">
              {nameOf(c.id)}: {c.prevGrade ?? "-"} {"->"} {c.newGrade}
            </span>
          ))}
          {parsed.errors.map((e) => (
            <span key={e.line} className="text-danger">
              Linea {e.line}: {e.message}
            </span>
          ))}
        </div>
      )}
    </PreviewDialog>
  );
}
