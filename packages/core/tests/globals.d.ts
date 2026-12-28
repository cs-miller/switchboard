/** Web-standard globals the tests use beyond those the core declares in src/globals.d.ts. */
declare function structuredClone<T>(value: T): T;
declare function setTimeout(callback: () => void, ms?: number): void;
declare function queueMicrotask(callback: () => void): void;
