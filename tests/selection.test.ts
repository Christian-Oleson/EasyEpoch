import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import EasyEpoch from '../lib/index';

// Regression tests for the split between the *visible month* and the
// *selected date*, the range limits on submit, and input validation.

const at = (y: number, m: number, d: number, h = 9, min = 0) => new Date(y, m - 1, d, h, min);
const wrapperOf = (p: EasyEpoch) => (p as any).$easyepochWrapper as HTMLElement;
const q = (p: EasyEpoch, sel: string) => wrapperOf(p).querySelector(sel) as HTMLElement;
const ok = (p: EasyEpoch) => q(p, '.easyepoch-ok-btn') as HTMLButtonElement;
const next = (p: EasyEpoch) => q(p, '.easyepoch-icon-next').click();
const prev = (p: EasyEpoch) => q(p, '.easyepoch-icon-previous').click();
const activeText = (p: EasyEpoch) => q(p, 'td.active')?.textContent;
const isOpen = (p: EasyEpoch) => wrapperOf(p).classList.contains('active');
const pickDay = (p: EasyEpoch, day: number) =>
  Array.from(wrapperOf(p).querySelectorAll('td')).find(td => td.textContent === String(day))!.click();
const typeTime = (p: EasyEpoch, value: string) => {
  const input = q(p, 'input') as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const spy = (p: EasyEpoch) => {
  const submit = vi.fn();
  const close = vi.fn();
  p.on('submit', submit);
  p.on('close', close);
  return { submit, close };
};

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('range limits on submit', () => {
  it('does not select an out-of-range day when changing month', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15), maxDate: at(2024, 6, 20) });
    const { submit } = spy(p);
    p.open();
    next(p);
    expect(q(p, '.easyepoch-selected-date').textContent).toBe('July 2024');
    expect(q(p, '.easyepoch-month-and-year').textContent).toBe('June 2024');
    expect(activeText(p)).toBeUndefined();
    prev(p);
    expect(activeText(p)).toBe('15');
    next(p);
    ok(p).click();
    expect(submit).toHaveBeenCalledWith(at(2024, 6, 15), '15th June 2024 09:00 AM');
    p.destroy();
  });

  it('refuses to submit an out-of-range initial date until a valid one is picked', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 1), minDate: at(2024, 6, 10) });
    const { submit } = spy(p);
    p.open();
    expect(ok(p).disabled).toBe(true);
    press('Enter');
    expect(submit).not.toHaveBeenCalled();
    expect(isOpen(p)).toBe(true);
    pickDay(p, 12);
    expect(ok(p).disabled).toBe(false);
    ok(p).click();
    expect(submit).toHaveBeenCalledWith(at(2024, 6, 12), '12th June 2024 09:00 AM');
    p.destroy();
  });

  it('linked range: end cannot be submitted once start has moved past it', () => {
    const start = new EasyEpoch({ selectedDate: at(2024, 6, 10) });
    const end = new EasyEpoch({ selectedDate: at(2024, 6, 12) });
    EasyEpoch.linkRange(start, end);
    expect(ok(end).disabled).toBe(false);
    // Free start's upper bound, then move it past end.
    start.setMaxDate(undefined);
    start.reset(at(2024, 6, 20));
    start.open();
    ok(start).click();
    expect(ok(end).disabled).toBe(true);
    end.setMinDate(undefined);
    expect(ok(end).disabled).toBe(false);
    start.destroy();
    end.destroy();
  });

  it.each([
    ['min', { minDate: at(2024, 8, 10) }, 'ArrowRight', at(2024, 8, 10)],
    ['max', { maxDate: at(2024, 4, 5) }, 'ArrowLeft', at(2024, 4, 5)],
  ])('arrow keys bring an out-of-range selection to the %s bound', (_n, bounds, key, expected) => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 1), ...bounds });
    p.open();
    press(key);
    expect(p.selectedDate).toEqual(expected);
    p.destroy();
  });
});

describe('visible month vs selected date', () => {
  it('changing a bound keeps the header, and a later time edit keeps the day', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.setMinDate(at(2024, 6, 2));
    expect(q(p, '.easyepoch-date').textContent).toBe('15th');
    typeTime(p, '10:30');
    expect(p.selectedDate).toEqual(at(2024, 6, 15, 10, 30));
    expect(p.readableDate).toBe('15th June 2024 10:30 AM');
    p.destroy();
  });

  it('arrow keys act on the selection after browsing to another month', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 10), maxDate: at(2024, 6, 20) });
    p.open();
    next(p);
    next(p);
    press('ArrowDown');
    expect(p.selectedDate).toEqual(at(2024, 6, 17));
    expect(q(p, '.easyepoch-selected-date').textContent).toBe('June 2024');
    expect(activeText(p)).toBe('17');
    p.destroy();
  });

  it('month buttons keep focus so they can be pressed repeatedly', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    const btn = q(p, '.easyepoch-icon-next');
    btn.focus();
    btn.click();
    expect(document.activeElement).toBe(btn);
    p.destroy();
  });

  it('disabling time from the time pane un-fades the date header', () => {
    const p = new EasyEpoch();
    q(p, '.easyepoch-icon-time').click();
    p.disableTimeSection();
    expect(q(p, '.easyepoch-date').classList.contains('easyepoch-fade')).toBe(false);
    p.destroy();
  });
});

describe('cancel', () => {
  it.each([
    ['Cancel', (p: EasyEpoch) => q(p, '.easyepoch-cancel-btn').click()],
    ['the overlay', (p: EasyEpoch) => wrapperOf(p).click()],
    ['Escape', () => { press('Escape'); }],
  ])('%s restores the date, time and month from open()', (_n, cancel) => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    let seen: Date | undefined;
    p.on('close', () => { seen = p.selectedDate; });
    p.open();
    next(p);
    pickDay(p, 20);
    typeTime(p, '10:30');
    cancel(p);
    expect(seen).toEqual(at(2024, 6, 15));
    expect(p.readableDate).toBe('15th June 2024 09:00 AM');
    expect((q(p, 'input') as HTMLInputElement).value).toBe('09:00');
    expect(q(p, '.easyepoch-selected-date').textContent).toBe('June 2024');
    p.destroy();
  });

  it('keeps a submitted selection, and a reset() made while open', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    pickDay(p, 20);
    ok(p).click();
    p.open();
    q(p, '.easyepoch-cancel-btn').click();
    expect(p.selectedDate).toEqual(at(2024, 6, 20));
    p.open();
    p.reset(at(2024, 7, 4));
    q(p, '.easyepoch-cancel-btn').click();
    expect(p.selectedDate).toEqual(at(2024, 7, 4));
    p.destroy();
  });
});

describe('keyboard and focus', () => {
  it('Escape in the time input cancels', () => {
    const p = new EasyEpoch();
    const { close } = spy(p);
    p.open();
    press('Escape', q(p, 'input'));
    expect(close).toHaveBeenCalledTimes(1);
    expect(isOpen(p)).toBe(false);
    p.destroy();
  });

  it.each(['altKey', 'ctrlKey', 'metaKey'])('leaves %s shortcuts to the browser', (mod) => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    const e = press('ArrowLeft', document.body, { [mod]: true });
    expect(e.defaultPrevented).toBe(false);
    expect(p.selectedDate).toEqual(at(2024, 6, 15));
    p.destroy();
  });

  it('a second open() does not lose the element to restore focus to', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    const p = new EasyEpoch();
    trigger.focus();
    p.open();
    p.open();
    p.close();
    expect(document.activeElement).toBe(trigger);
    p.destroy();
  });
});

describe('input validation', () => {
  const bad = new Date('nope');

  it.each([
    ['null element', () => new EasyEpoch(null as any)],
    ['svg element', () => new EasyEpoch(document.createElementNS('http://www.w3.org/2000/svg', 'svg') as any)],
    ['invalid selectedDate', () => new EasyEpoch({ selectedDate: bad })],
    ['invalid minDate', () => new EasyEpoch({ minDate: bad })],
    ['string minDate', () => new EasyEpoch({ minDate: '2024-06-10' as any })],
    ['empty-string selectedDate', () => new EasyEpoch({ selectedDate: '' as any })],
    ['empty-string minDate', () => new EasyEpoch({ minDate: '' as any })],
    ['zero maxDate', () => new EasyEpoch({ maxDate: 0 as any })],
    ['invalid maxDate', () => new EasyEpoch({ maxDate: bad })],
  ])('throws on %s without leaving markup behind', (_n, make) => {
    expect(make).toThrow(/EasyEpoch/);
    expect(document.querySelector('.easyepoch-wrapper')).toBeNull();
  });

  it('runtime setters and reset() reject invalid dates and change nothing', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15), minDate: at(2024, 6, 10) });
    expect(() => p.setMinDate(bad)).toThrow(TypeError);
    expect(() => p.setMaxDate(bad)).toThrow(TypeError);
    expect(() => p.reset(bad)).toThrow(TypeError);
    expect(() => p.setMinDate('' as any)).toThrow(TypeError);
    expect(() => p.setMaxDate('' as any)).toThrow(TypeError);
    expect(() => p.reset('' as any)).toThrow(TypeError);
    expect(p.selectedDate).toEqual(at(2024, 6, 15));
    expect(wrapperOf(p).querySelectorAll('[data-disabled]').length).toBe(9);
    p.destroy();
  });
});

describe('callers mutating dates', () => {
  it('cancel restores the date even if selectedDate was mutated in place', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    p.selectedDate.setDate(20);
    q(p, '.easyepoch-cancel-btn').click();
    expect(p.selectedDate).toEqual(at(2024, 6, 15));
    p.destroy();
  });

  it('a submit handler cannot change the picker or what later handlers get', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.on('submit', (d) => { (d as Date).setDate(1); });
    const { submit } = spy(p);
    p.open();
    ok(p).click();
    expect(p.selectedDate).toEqual(at(2024, 6, 15));
    expect(submit).toHaveBeenCalledWith(at(2024, 6, 15), '15th June 2024 09:00 AM');
    p.destroy();
  });
});

describe('throwing handlers', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('do not stop later handlers, and the error is still reported', () => {
    const p = new EasyEpoch();
    p.on('submit', () => { throw new Error('boom'); });
    const { submit } = spy(p);
    p.open();
    ok(p).click();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(() => vi.runAllTimers()).toThrow('boom');
    p.destroy();
  });
});

describe('several open pickers', () => {
  it.each([[0, 1], [1, 0]])('one Escape closes only the topmost (opened in order %i, %i)', (first, second) => {
    const pickers = [new EasyEpoch(), new EasyEpoch()];
    const [below, top] = [pickers[first], pickers[second]];
    below.open();
    top.open();
    press('Escape');
    expect([isOpen(below), isOpen(top)]).toEqual([true, false]);
    press('Escape');
    expect(isOpen(below)).toBe(false);
    pickers.forEach(p => p.destroy());
  });

  it('an overlay removed by the page, or a destroyed picker, does not block others', () => {
    const below = new EasyEpoch();
    const removed = new EasyEpoch();
    const destroyed = new EasyEpoch();
    destroyed.destroy();
    below.open();
    removed.open();
    destroyed.open();
    wrapperOf(removed).remove();
    press('Escape');
    expect(isOpen(below)).toBe(false);
    removed.destroy();
    below.destroy();
  });
});

describe('incomplete time', () => {
  it('blocks OK until a time is entered', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    q(p, '.easyepoch-icon-time').click();
    typeTime(p, '');
    expect(ok(p).disabled).toBe(true);
    typeTime(p, '10:30');
    expect(ok(p).disabled).toBe(false);
    p.destroy();
  });

  it('is restored on returning to the calendar, and ignored with time disabled', () => {
    const p = new EasyEpoch({ selectedDate: at(2024, 6, 15) });
    p.open();
    q(p, '.easyepoch-icon-time').click();
    typeTime(p, '');
    q(p, '.easyepoch-icon-calender').click();
    expect((q(p, 'input') as HTMLInputElement).value).toBe('09:00');
    expect(ok(p).disabled).toBe(false);
    q(p, '.easyepoch-icon-time').click();
    typeTime(p, '');
    p.disableTimeSection();
    expect(ok(p).disabled).toBe(false);
    p.destroy();
  });
});
