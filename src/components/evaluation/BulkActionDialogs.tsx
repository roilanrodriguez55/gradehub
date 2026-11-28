import { useMemo, useState, type ReactNode } from "react";
import {
  addPoints,
  applyComment,
  capAt,
  penalizeLate,
  raiseToMin,
  type BulkResult,
  type BulkRow,
  type GradeChange,
  type Scale,
} from "../../lib/bulkGrades";
import { errorMessage } from "../../lib/errorMessage";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Textarea } from "../ui/Textarea";

export interface BulkDialogProps {
  rows: BulkRow[];
  scale: Scale;
  onApply: (changes: GradeChange[]) => Promise<void>;
  onClose: () => void;
}

// Numero escrito por el usuario (admite coma decimal). null si esta vacio.
function parseNum(draft: string): number | null {
  const t = draft.trim().replace(",", ".");
  return t === "" ? null : Number(t);
}

const plural = (n: number) => `${n} ${n === 1 ? "entrega" : "entregas"}`;

// Marco comun: campos + vista previa (R13 a R16) + boton aplicar. Si result es error, no se guarda nada (R19).
export function PreviewDialog({
  title,
  total,
  result,
  onApply,
  onClose,
  children,
}: {
  title: string;
  total: number;
  result: BulkResult | null;
  onApply: (changes: GradeChange[]) => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changes = result?.ok ? result.changes : [];

  async function save() {
    setError(null);
    setBusy(true);
    try {
      await onApply(changes);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const message = error ?? (result && !result.ok ? result.error : null);
  return (
    <Dialog open title={title} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">Seleccionadas: {plural(total)}.</p>
        {children}
        <div className="flex flex-col gap-1 text-sm">
          {result?.ok && (
            <span>
              {plural(changes.length)} {changes.length === 1 ? "cambia" : "cambian"}, {total - changes.length} no{" "}
              {total - changes.length === 1 ? "cambia" : "cambian"}.
            </span>
          )}
          {/* Linea de error siempre presente para que el dialogo no cambie de altura */}
          <span className="min-h-4 text-xs text-danger">{message}</span>
        </div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || changes.length === 0}>
            Aplicar
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function AddPointsDialog({ rows, scale, onApply, onClose }: BulkDialogProps) {
  const [draft, setDraft] = useState("");
  const result = useMemo(() => {
    const n = parseNum(draft);
    return n === null ? null : addPoints(rows, n, scale);
  }, [draft, rows, scale]);
  return (
    <PreviewDialog title="Sumar o restar puntos" total={rows.length} result={result} onApply={onApply} onClose={onClose}>
      <Field label="Puntos (negativo para restar)">
        <Input type="number" step="any" inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} className="text-right tabular-nums" />
      </Field>
    </PreviewDialog>
  );
}

export function PenalizeLateDialog({ rows, scale, onApply, onClose }: BulkDialogProps) {
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"puntos" | "porcentaje">("puntos");
  const result = useMemo(() => {
    const n = parseNum(draft);
    return n === null ? null : penalizeLate(rows, n, mode, scale);
  }, [draft, mode, rows, scale]);
  return (
    <PreviewDialog title="Penalizar tardias" total={rows.length} result={result} onApply={onApply} onClose={onClose}>
      <Field label="Tipo">
        <Select value={mode} onChange={(e) => setMode(e.target.value as "puntos" | "porcentaje")}>
          <option value="puntos">Puntos</option>
          <option value="porcentaje">Porcentaje de la nota</option>
        </Select>
      </Field>
      <Field label="Penalizacion">
        <Input type="number" step="any" min={0} inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} className="text-right tabular-nums" />
      </Field>
    </PreviewDialog>
  );
}

export function MinMaxDialog({ rows, scale, onApply, onClose }: BulkDialogProps) {
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"minima" | "limite">("minima");
  const [noGrade, setNoGrade] = useState(false);
  const result = useMemo(() => {
    const n = parseNum(draft);
    if (n === null) return null;
    return mode === "minima" ? raiseToMin(rows, n, scale, noGrade) : capAt(rows, n, scale);
  }, [draft, mode, noGrade, rows, scale]);
  return (
    <PreviewDialog title="Nota minima / limite" total={rows.length} result={result} onApply={onApply} onClose={onClose}>
      <Field label="Accion">
        <Select value={mode} onChange={(e) => setMode(e.target.value as "minima" | "limite")}>
          <option value="minima">Subir a una nota minima</option>
          <option value="limite">Bajar a una nota limite</option>
        </Select>
      </Field>
      <Field label="Nota">
        <Input
          type="number"
          step="any"
          inputMode="decimal"
          placeholder={`${scale.min}-${scale.max}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="text-right tabular-nums"
        />
      </Field>
      {mode === "minima" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-accent" checked={noGrade} onChange={(e) => setNoGrade(e.target.checked)} />
          Dar la nota minima ({scale.min}) a quienes no tienen nota
        </label>
      )}
    </PreviewDialog>
  );
}

export function BulkCommentDialog({ rows, scale: _scale, onApply, onClose }: BulkDialogProps) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"reemplazar" | "agregar">("agregar");
  const result = useMemo(() => (text.trim() === "" ? null : applyComment(rows, text, mode)), [text, mode, rows]);
  return (
    <PreviewDialog title="Comentario en masa" total={rows.length} result={result} onApply={onApply} onClose={onClose}>
      <Field label="Modo">
        <Select value={mode} onChange={(e) => setMode(e.target.value as "reemplazar" | "agregar")}>
          <option value="agregar">Agregar al final</option>
          <option value="reemplazar">Reemplazar</option>
        </Select>
      </Field>
      <Field label="Comentario">
        <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
    </PreviewDialog>
  );
}
