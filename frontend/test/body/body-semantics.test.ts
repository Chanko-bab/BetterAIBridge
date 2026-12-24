import { describe, expect, it } from 'vitest';
import {
  pullGazeByHead,
  resolveHeadGaze,
  semanticDofTargets,
} from '../../src/emotion-visual/body/forms/semantics';

describe('head/gaze semantics', () => {
  it('keeps the head still while the gaze stays within reach', () => {
    const result = resolveHeadGaze({ x: 0.2, y: -0.3 }, { x: 0.8, y: -0.8 });
    expect(result.head).toEqual({ x: 0.2, y: -0.3 });
    expect(result.gaze).toEqual({ x: 0.8, y: -0.8 });
    expect(result.eye.x).toBeCloseTo(0.6);
    expect(result.eye.y).toBeCloseTo(-0.5);
  });

  it('pulls the head toward an unreachable gaze and pins the eye at its limit', () => {
    const result = resolveHeadGaze({ x: -1, y: 0.5 }, { x: 1, y: -1 });
    expect(result.head.x).toBeCloseTo(0);
    expect(result.gaze.x).toBe(1);
    expect(result.eye.x).toBe(1);
    expect(result.head.y).toBeCloseTo(0);
    expect(result.gaze.y).toBe(-1);
    expect(result.eye.y).toBe(-1);
  });

  it('clamps out-of-range input on both axes', () => {
    const result = resolveHeadGaze({ x: 2, y: -2 }, { x: -2, y: 2 });
    expect(result.head).toEqual({ x: 0, y: 0 });
    expect(result.gaze).toEqual({ x: -1, y: 1 });
    expect(result.eye).toEqual({ x: -1, y: 1 });
  });

  it('keeps reachable gaze while dragging the head and pulls unreachable gaze to the head edge', () => {
    const reachable = pullGazeByHead({ x: 0, y: 0 }, { x: 0.8, y: -0.4 });
    expect(reachable.head).toEqual({ x: 0, y: 0 });
    expect(reachable.gaze).toEqual({ x: 0.8, y: -0.4 });
    expect(reachable.eye.x).toBeCloseTo(0.8);

    const pulled = pullGazeByHead({ x: 0.5, y: -0.5 }, { x: -1, y: 1 });
    expect(pulled.head).toEqual({ x: 0.5, y: -0.5 });
    expect(pulled.gaze).toEqual({ x: -0.5, y: 0.5 });
    expect(pulled.eye).toEqual({ x: -1, y: 1 });
  });

  it('maps the old 49-pose coordinates to H/G/E without changing their meaning', () => {
    const result = resolveHeadGaze({ x: 1, y: 0 }, { x: 0, y: 0 });
    expect(result.head).toEqual({ x: 1, y: 0 });
    expect(result.gaze).toEqual({ x: 0, y: 0 });
    expect(result.eye).toEqual({ x: -1, y: 0 });

    const targets = semanticDofTargets(result);
    expect(targets).toEqual({
      'HeadLine.x': 1,
      'HeadLine.y': 0,
      'EyeLine.x': -1,
      'EyeLine.y': 0,
    });
  });
});
