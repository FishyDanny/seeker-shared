import type { JobStatus } from "../types";
import { StatusPill } from "../ui";

/** The status badge. One map for every screen: see ui/index.tsx STATUS_TONE. */
export default function StatusBadge({ status }: { status: JobStatus }): JSX.Element {
  return <StatusPill status={status} />;
}
