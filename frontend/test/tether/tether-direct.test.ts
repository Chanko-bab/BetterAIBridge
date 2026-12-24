import { describe, expect, it } from 'vitest';
import { CoordRuntime, type RuntimeHost } from '../../src/emotion-visual/tether/runtime/runtime';
import { DynamicsLayer } from '../../src/emotion-visual/tether/dynamics';

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
  const values = new Map<string, number>();
  return {
    values,
    host: {
      hasParam: () => true,
      writeParam: (id, value) => values.set(id, value),
    },
  };
}

describe('CoordRuntime direct DOF overrides', () => {
  it('overrides listed DOFs exactly while unlisted DOFs keep dynamics', () => {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setMany({ BodyLine: { x: 12 } });
    rt.setDirectNorms({ 'HeadLine.x': 0.5 });
    rt.tick(1 / 60);
    expect(rt.state().HeadLine.x).toBe(15);
    for (let i = 0; i < 120; i++) rt.tick(1 / 60);
    expect(rt.state().HeadLine.x).toBe(15);
    expect(rt.state().BodyLine.x).toBeGreaterThan(9);
  });

  it('clamps values and ignores unknown keys', () => {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host);
    rt.setDirectNorms({ 'HeadLine.x': 2, 'NoSuchLine.x': 0.5, 'HeadLine.y': Number.NaN });
    rt.tick();
    expect(rt.state().HeadLine.x).toBe(30);
    expect(rt.state().HeadLine.y).toBe(0);
  });

  it('releases a removed key back to its semantic target without residual bounce', () => {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setDirectNorms({ 'HeadLine.x': 0.5 });
    rt.tick(1 / 60);
    expect(rt.state().HeadLine.x).toBe(15);
    rt.setDirectNorms({});
    rt.tick(1 / 60);
    expect(Math.abs(rt.state().HeadLine.x)).toBeLessThan(1);
  });

  it('setDof takes a DOF back from direct controlling', () => {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setDirectNorms({ 'HeadLine.x': 0.5 });
    rt.tick(1 / 60);
    rt.setDof('HeadLine', 'x', -6);
    rt.tick(1 / 60);
    expect(Math.abs(rt.state().HeadLine.x + 6)).toBeLessThan(1);
  });

  it('applies direct values even when dynamics is disabled', () => {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    rt.setDirectNorms({ 'HeadLine.x': -0.5 });
    rt.tick(1 / 60);
    expect(rt.state().HeadLine.x).toBe(-15);
  });
});
