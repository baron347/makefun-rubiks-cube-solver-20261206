// main.ts — entry point of the Rubik's Cube solver entry.
//
// Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) for each instance
// i001..i010 and writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR):
// one line of moves separated by spaces, in the half-turn metric.
// Deterministic: the solver's limits are node counts, never the clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cubeFromFacelets, initTables, moveName, solveCube } from './solver.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8'));
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube, { nodeBudget: 2000000 });
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
