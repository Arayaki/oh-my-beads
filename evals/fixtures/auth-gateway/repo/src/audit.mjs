export function createAuditLog() {
  const entries = [];
  return {
    record(ev) {
      entries.push({ ts: new Date().toISOString(), ...ev });
    },
    list() {
      return entries.map((e) => ({ ...e }));
    },
  };
}
