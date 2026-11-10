// The one place a job id is judged before it reaches a route handler.
//
// Registered as `app.param("id", jobIdParam)`, so every route carrying `:id`
// -- present and future -- refuses an id that could leave the profile's own
// directory before the handler runs. It exists because two readers were found
// on 24 September 2026 joining the raw parameter into a path, and Express
// decodes `%2F` inside a parameter, so `..%2F..%2F<other>%2Fcover-letters%2F<id>`
// returned another account's letter. Per-route `isSafeJobId` calls covered 11
// routes and missed those two; a guard on the parameter covers all of them and
// cannot be forgotten by the next route.
//
// 400 rather than 404: an id with a slash in it is malformed, not missing, and
// saying so is not an oracle -- it reveals nothing about any profile.

import type { NextFunction, Request, Response } from "express";
import { isSafeJobId } from "./pipeline-run.js";

// `:id` is also an account id under /api/admin/users and a token id under
// /api/auth/tokens, and account ids carry underscores that the job-id rule
// refuses. The guard therefore applies only where the parameter is a job id.
const JOB_ROUTE_PREFIX = "/api/jobs/";

export function jobIdParam(
  req: Request,
  res: Response,
  next: NextFunction,
  id: string,
): void {
  if (!req.path.startsWith(JOB_ROUTE_PREFIX)) {
    next();
    return;
  }
  if (!isSafeJobId(id)) {
    res.status(400).json({ error: "invalid_job_id" });
    return;
  }
  next();
}
