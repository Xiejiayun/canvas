import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.doUnmock('../../src/types.js'); vi.resetModules(); });

it('rejects instead of returning an approximation when the Jacobi sweep budget is exhausted', async () => {
  // Explicit test-only failure injection; production keeps its fixed 64 sweeps.
  vi.resetModules();
  vi.doMock('../../src/types.js', async () => {
    const actual = await vi.importActual<typeof import('../../src/types.js')>('../../src/types.js');
    return { ...actual, SCENE_CONSTRAINT_LIMITS: { ...actual.SCENE_CONSTRAINT_LIMITS, svdSweeps: 1 } };
  });
  const { solveLinearConstraints } = await import('../../src/constraint-solver.js');
  const rows = [{ constraintId: 'first', coefficients: [1, 2], value: 3 }, { constraintId: 'second', coefficients: [3, 5], value: 4 }], source = [0, 0], before = JSON.stringify({ rows, source });
  expect(() => solveLinearConstraints(rows, source)).toThrow(expect.objectContaining({ code: 'constraint_nonconvergence', constraintIds: ['first', 'second'] }));
  expect(JSON.stringify({ rows, source })).toBe(before);
});
