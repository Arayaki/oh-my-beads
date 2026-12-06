export function createTaskStore(initial = []) {
  const tasks = initial.map((t) => ({ ...t }));
  return {
    list() {
      return tasks.map((t) => ({ ...t }));
    },
    add(title, priority = 2) {
      const id = `t-${tasks.length + 1}`;
      const item = { id, title: String(title), priority, status: "open" };
      tasks.push(item);
      return { ...item };
    },
    close(id) {
      const found = tasks.find((t) => t.id === id);
      if (!found) return false;
      found.status = "closed";
      return true;
    },
  };
}
