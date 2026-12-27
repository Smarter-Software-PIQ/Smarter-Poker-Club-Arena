/** Event-bus stand-in: the real one loads every store, and the harness plays no hands. */
export const masterBus = { subscribe: () => () => {} };
