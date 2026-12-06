export function formatTaskLine(task) {
  return `[${task.status}] ${task.id} (P${task.priority}): ${task.title}`;
}
