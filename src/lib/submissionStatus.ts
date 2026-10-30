import type { Submission } from "../db/types";

// Entregada a tiempo o tarde.
export function isDelivered(submission: Pick<Submission, "status">): boolean {
  return submission.status === "entregado" || submission.status === "tardia";
}

// Entregada y sin nota todavia.
export function isEvaluable(submission: Pick<Submission, "status" | "grade">): boolean {
  return isDelivered(submission) && submission.grade == null;
}
