/**
 * Declares a route open to anyone (sign-in, public booking, share links,
 * health). Does nothing at runtime: it exists so scripts/test-route-coverage.ts
 * can tell a route that is public on purpose from one that forgot its check.
 * No server-only import, so the client-rendered sign-in pages can call it too.
 */
export function publicRoute(_reason: string): void {}
