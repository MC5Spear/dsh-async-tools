import { assertOffline } from './_host-resolve.mjs';
assertOffline();
// Only the exact direct dependency is installed offline; schemastery is an
// optional peer supplied by the host and must be absent here.
await import('zod');
