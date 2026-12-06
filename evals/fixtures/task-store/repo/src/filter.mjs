export function filterTasks(tasks, { status, maxPriority } = {}) {
  return tasks.filter((t) => {
    if (status && t.status !== status) return false;
    // BUG (seeded for eval): strict `<` drops tasks equal to maxPriority
    if (typeof maxPriority === "number" && !(t.priority < maxPriority)) return false;
    return true;
  });
}
