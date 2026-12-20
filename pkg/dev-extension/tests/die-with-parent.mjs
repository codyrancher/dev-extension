// The node arguments that make a spawned agents-api end when the test that spawned it does, however that test ends
// (die-with-parent-watch.mjs says why). Every spawn of state-api.mjs in tests/ puts them first:
//
//   spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], ...)
//
// tests/agents-api-orphan.test.mjs holds every such spawn to it.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DIE_WITH_PARENT = ['--import', pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'die-with-parent-watch.mjs')).href];
