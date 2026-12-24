// Shared by the host and the bundled UI. A bounded rendering is not the
// denominator of a complete checklist; an unreadable item has no known status.
export function boundedTodoProgress(task) {
  const ctx = task?.sessionContext;
  // Retained checkboxes can describe a previous request even after the new
  // turn ends. Keep them visible without borrowing their completion ratio.
  // A manual card imports the selected checklist deliberately.
  if (ctx?.previousChecklist && task.origin !== "manual" && task.status !== "done" && !task.archived &&
      (!task.primarySessionId || task.primarySessionId === ctx.sessionId) &&
      !task.lockedFields?.includes("subtasks") && task.subtasks?.length &&
      task.subtasks.every(item => item?.source === "todo" && item.sessionId === ctx.sessionId && !item.doneByUser)) {
    return { value: null, historical: true };
  }
  // A protected blank is an explicit unknown, not permission to reconstruct
  // 100% from visible checkboxes. Keep an actual manual value (including zero).
  if (task?.lockedFields?.includes("progress")) {
    return task.progress == null && task.status !== "done" ? { value: null } : null;
  }
  // Preserve the real checkboxes. A completed plan does not measure the
  // remaining validation work, and an arbitrary 99% would be just as misleading.
  if ((ctx?.verificationPending || ctx?.progressUnconfirmed) && task.status !== "done" && !task.archived &&
      (!task.primarySessionId || task.primarySessionId === ctx.sessionId) &&
      !(ctx.todoCoverage === "clipped" && ctx.todoDone < ctx.todoTotal) &&
      !task.subtasks?.some(item => !item?.done)) return { value: null };
  // The reader only sets todoCoverage for snapshots newer than the owner
  // request. Such counts are already current while that turn is still open.
  if (!ctx?.todoCoverage || task.archived || task.lockedFields?.includes("subtasks") ||
      (task.status === "done" && task.completionBasis !== "session_todos") ||
      (task.primarySessionId && task.primarySessionId !== ctx.sessionId)) return null;
  if (ctx.todoCoverage === "partial") return { value: null };
  if (ctx.todoCoverage !== "clipped") return null;
  const done = ctx.todoDone, total = ctx.todoTotal;
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(done) || done < 0 || done > total) return { value: null };
  // A manually adjusted or mixed checklist cannot be silently equated to
  // the native snapshot. The user can still explicitly set the card progress.
  if (task.subtasks?.some(item => item?.source !== "todo" || item.doneByUser === true || item.sessionId !== ctx.sessionId)) return { value: null };
  return { done, total, value: done === total ? 100 : Math.min(99, Math.round(100 * done / total)) };
}
