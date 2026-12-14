import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
try {
  const { resizeBranchCorner, expandBranchToPointer } = await server.ssrLoadModule('/src/branchResize.ts');
  const bounds = { left: 100, top: 100, right: 520, bottom: 545 };
  assert.deepEqual(expandBranchToPointer(bounds, 200, 200, 1000, 800), bounds);
  assert.deepEqual(expandBranchToPointer(bounds, 50, 600, 1000, 800), { left: 50, top: 100, right: 520, bottom: 600 });
  assert.deepEqual(expandBranchToPointer(bounds, 80, 575, 1000, 800), { left: 80, top: 100, right: 520, bottom: 575 });
  assert.deepEqual(expandBranchToPointer(bounds, 300, 300, 1000, 800), bounds);
  assert.deepEqual(expandBranchToPointer(bounds, 1200, -20, 1000, 800), { left: 100, top: 0, right: 1000, bottom: 545 });
  assert.deepEqual(resizeBranchCorner(bounds, 'nw', -50, -20, 1000, 800), { left: 50, top: 80, right: 520, bottom: 545 });
  assert.deepEqual(resizeBranchCorner(bounds, 'ne', 50, -20, 1000, 800), { left: 100, top: 80, right: 570, bottom: 545 });
  assert.deepEqual(resizeBranchCorner(bounds, 'sw', -50, 20, 1000, 800), { left: 50, top: 100, right: 520, bottom: 565 });
  assert.deepEqual(resizeBranchCorner(bounds, 'se', -500, -500, 1000, 800), { left: 100, top: 100, right: 380, bottom: 320 });
  console.log('Branch resize geometry passed');
} finally {
  await server.close();
}
