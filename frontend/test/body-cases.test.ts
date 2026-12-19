import { describe, expect, it } from 'vitest';
import { validateBodyCatalog } from '../src/emotion-visual/body/catalog';

function makeCatalog(): Record<string, unknown> {
  return {
    version: 1,
    gods: [
      {
        id: 'g',
        label: '神',
        cases: [
          {
            id: 'p',
            label: '抬头看远方',
            dimension: 'posture',
            head: { x: 0, y: 0 },
            gaze: { x: 1, y: 0 },
            targets: { 'BodyLine.x': 0.2 },
            transitionMs: 300,
            residualLock: ['HeadLine.x'],
          },
          {
            id: 'e',
            label: '浅笑',
            aliases: ['笑'],
            dimension: 'expression',
            targets: { 'MouthCornerLine.corner': 0.4 },
          },
        ],
        extremeCase: 'p',
      },
    ],
    forms: [],
    faces: [],
  };
}

function errorsOf(raw: unknown): string[] {
  return validateBodyCatalog(raw);
}

describe('body catalog cases validation', () => {
  it('accepts a valid case-based catalog and the old catalog', () => {
    expect(errorsOf(makeCatalog())).toEqual([]);
  });

  it('rejects unknown or duplicate case names', () => {
    const duplicate = makeCatalog() as { gods: any[] };
    duplicate.gods[0].cases[1].aliases = ['抬头看远方'];
    expect(errorsOf(duplicate).join('\n')).toContain('冲突');

    const invalidShape = makeCatalog() as { gods: any[] };
    invalidShape.gods[0].cases = [null];
    expect(errorsOf(invalidShape).join('\n')).toContain('必须是对象');
  });

  it('rejects invalid dimensions, points, durations and missing/unknown extremeCase', () => {
    const badDimension = makeCatalog() as { gods: any[] };
    badDimension.gods[0].cases[0].dimension = 'gesture';
    expect(errorsOf(badDimension).join('\n')).toContain('dimension');

    const badHead = makeCatalog() as { gods: any[] };
    badHead.gods[0].cases[0].head = { x: 2, y: 0 };
    expect(errorsOf(badHead).join('\n')).toContain('.head.x');

    const badGaze = makeCatalog() as { gods: any[] };
    badGaze.gods[0].cases[0].gaze = { x: 1 };
    expect(errorsOf(badGaze).join('\n')).toContain('.gaze.y');

    const badDuration = makeCatalog() as { gods: any[] };
    badDuration.gods[0].cases[0].transitionMs = 0;
    expect(errorsOf(badDuration).join('\n')).toContain('transitionMs');

    const expressionHead = makeCatalog() as { gods: any[] };
    expressionHead.gods[0].cases[1].head = { x: 0, y: 0 };
    expect(errorsOf(expressionHead).join('\n')).toContain('不允许 head/gaze');

    const missingExtreme = makeCatalog() as { gods: any[] };
    delete missingExtreme.gods[0].extremeCase;
    expect(errorsOf(missingExtreme).join('\n')).toContain('extremeCase');

    const unknownExtreme = makeCatalog() as { gods: any[] };
    unknownExtreme.gods[0].extremeCase = 'missing';
    expect(errorsOf(unknownExtreme).join('\n')).toContain('extremeCase 不存在');

    const legacyWithExtreme = makeCatalog() as { gods: any[] };
    delete legacyWithExtreme.gods[0].cases;
    delete legacyWithExtreme.gods[0].extremeCase;
    legacyWithExtreme.gods[0].targets = {};
    legacyWithExtreme.gods[0].extremeCase = 'p';
    expect(errorsOf(legacyWithExtreme).join('\n')).toContain('仅在定义 cases 时可用');
  });

  it('rejects targets outside the owning dimension and missing legacy targets', () => {
    const postureEye = makeCatalog() as { gods: any[] };
    postureEye.gods[0].cases[0].targets['EyeLine.x'] = 0.5;
    expect(errorsOf(postureEye).join('\n')).toContain('不属于 posture');

    const postureMouth = makeCatalog() as { gods: any[] };
    postureMouth.gods[0].cases[0].targets['MouthLine.open'] = -1;
    expect(errorsOf(postureMouth).join('\n')).toContain('不属于 posture');

    const expressionBody = makeCatalog() as { gods: any[] };
    expressionBody.gods[0].cases[1].targets['BodyLine.x'] = 0.2;
    expect(errorsOf(expressionBody).join('\n')).toContain('不属于 expression');

    const noTargets = makeCatalog() as { gods: any[] };
    delete noTargets.gods[0].cases;
    delete noTargets.gods[0].extremeCase;
    expect(errorsOf(noTargets).join('\n')).toContain('targets 必须是对象');

    const casesWithForms = makeCatalog() as { gods: any[]; forms: any[] };
    casesWithForms.gods[0].forms = ['f'];
    casesWithForms.forms = [{
      id: 'f', label: '形', mode: 'offset',
      enter: { fromGod: 'g', how: { type: 'spring' } },
      exit: { toGod: 'g', how: { type: 'spring' } },
      durationMs: 500,
      curves: { 'BodyLine.x': [{ atMs: 0, value: 0 }, { atMs: 500, value: 0 }] },
    }];
    expect(errorsOf(casesWithForms)).toEqual([]);
  });
});
