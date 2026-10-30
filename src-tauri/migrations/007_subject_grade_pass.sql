-- Nota minima para aprobar por asignatura: una nota aprueba si grade >= grade_pass.
ALTER TABLE subjects ADD COLUMN grade_pass REAL NOT NULL DEFAULT 3;
