import { afterEach, describe, expect, it, vi } from 'vitest';

import { warnBoundaryIssue } from './boundaryDiagnostics';

describe('warnBoundaryIssue', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs once per scope/message in DEV and includes detail when present', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const detail = { raw: true };

    warnBoundaryIssue('unit-boundary', 'dedupe-check', detail);
    warnBoundaryIssue('unit-boundary', 'dedupe-check', detail);
    warnBoundaryIssue('unit-boundary', 'without-detail');

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenNthCalledWith(1, '[boundary:unit-boundary] dedupe-check', detail);
    expect(warnSpy).toHaveBeenNthCalledWith(2, '[boundary:unit-boundary] without-detail');
  });
});
