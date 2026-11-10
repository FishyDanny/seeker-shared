import type { JobPriority } from "../types";
import { Badge, type Tone } from "../ui";

const TONES: Record<JobPriority, Tone> = {
  High: "danger",
  Medium: "neutral",
  Low: "neutral",
};

// Priority is the operator's own call about a role, so an unset one renders as
// nothing at all rather than defaulting to Medium: "I have not decided" and "I
// decided this is middling" are different, and only one of them is a judgement.
export default function PriorityBadge({ priority }: { priority?: JobPriority }) {
  if (!priority) return null;
  return <Badge tone={TONES[priority]}>{priority} priority</Badge>;
}
