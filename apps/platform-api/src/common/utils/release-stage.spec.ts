import { isBeta, releaseStage } from './release-stage';

describe('releaseStage', () => {
  const previous = process.env.RELEASE_STAGE;
  afterEach(() => {
    if (previous === undefined) delete process.env.RELEASE_STAGE;
    else process.env.RELEASE_STAGE = previous;
  });

  it('is ga when nothing says otherwise', () => {
    delete process.env.RELEASE_STAGE;
    expect(releaseStage()).toBe('ga');
    expect(isBeta()).toBe(false);
  });

  it('is ga for anything that is not an explicit beta', () => {
    process.env.RELEASE_STAGE = 'preview';
    expect(isBeta()).toBe(false);
    process.env.RELEASE_STAGE = ' GA ';
    expect(releaseStage()).toBe('ga');
  });

  it('is beta only when written down', () => {
    process.env.RELEASE_STAGE = ' BETA ';
    expect(releaseStage()).toBe('beta');
    expect(isBeta()).toBe(true);
  });
});
