export function createMemoryStorage() {
  const map = new Map();
  return {
    get(k) { return map.get(k); },
    set(k, v) { map.set(k, v); },
    size() { return map.size; },
  };
}
