import { WouldDenyCounter, envSwitchOn } from './enforce-switch';

describe('envSwitchOn', () => {
  it('is on only for on, 1, true and yes', () => {
    for (const v of ['on', 'ON', ' 1 ', 'true', 'yes']) expect(envSwitchOn(v)).toBe(true);
    for (const v of [undefined, '', 'off', '0', 'no', 'enabled']) expect(envSwitchOn(v)).toBe(false);
  });
});

describe('WouldDenyCounter', () => {
  it('counts every hit and logs at most once a minute with the running total', () => {
    const warn = jest.fn();
    let t = 1_000_000;
    const c = new WouldDenyCounter({ warn }, 'X=on would refuse', () => t);
    c.hit('a');
    c.hit('b');
    t += 30_000;
    c.hit('c');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('would-deny: X=on would refuse (1 since start; latest: a)');
    t += 31_000;
    c.hit('d');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1][0]).toBe('would-deny: X=on would refuse (4 since start; latest: d)');
    expect(c.total).toBe(4);
  });
});
