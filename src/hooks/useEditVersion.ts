import { useEffect, useState } from "react";
import type { Project } from "@opendaw/studio-core";

/**
 * A number that rises after every committed edit and every undo/redo, so a component that derives its view from the
 * box graph re-reads it. Nothing is written from the subscription (a `modify` inside it is forbidden).
 */
export function useEditVersion(project: Pick<Project, "editing">): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const subscription = project.editing.subscribe(() => setVersion(value => value + 1));
    return () => subscription.terminate();
  }, [project]);
  return version;
}
