/**
 * A read-only membership view for an exported policy table (pi port P1.9, review P1-2).
 *
 * `Object.freeze(new Set(...))` freezes the object, not its members: `Set.prototype.add.call(s, x)` still
 * works. The data here lives in a closure, so no export can reach it. The view keeps the Set read API
 * (`has`, `size`, iteration, `forEach`, `keys`, `values`, `entries`) and has no mutator.
 *
 * @template T
 * @param {Iterable<T>} items
 */
export function readOnlySet(items) {
  const data = new Set(items);
  const view = Object.freeze({
    has: (value) => data.has(value),
    get size() { return data.size; },
    forEach: (fn, thisArg) => { data.forEach((v) => fn.call(thisArg, v, v, view)); },
    keys: () => data.values(),
    values: () => data.values(),
    entries: () => data.entries(),
    [Symbol.iterator]: () => data.values(),
  });
  return view;
}
