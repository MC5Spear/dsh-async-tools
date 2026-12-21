import { registerHooks } from 'node:module';
import { assertHost, resolve } from './_host-resolve.mjs';
assertHost();
registerHooks({ resolve });
