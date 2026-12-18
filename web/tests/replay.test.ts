import { describe, expect, it } from 'vitest';
import { momentsOf } from '../src/replay/moments';
import { RECORD_OPTIONS, type RrEvent } from '../src/replay/rr';

const DOC = 1;
const base = 1_000_000;
const at = (ms: number) => base + ms;
const meta = (): RrEvent => ({ type: 4, timestamp: at(0), data: { href: 'x', width: 390, height: 800 } });
const full = (): RrEvent => ({ type: 2, timestamp: at(0), data: { node: { id: DOC }, initialOffset: { top: 0, left: 0 } } });
const move = (ms: number, y: number): RrEvent => ({ type: 3, timestamp: at(ms), data: { source: 1, positions: [{ x: 10, y, id: 2, timeOffset: 0 }] } });
const scroll = (ms: number, y: number): RrEvent => ({ type: 3, timestamp: at(ms), data: { source: 3, id: DOC, x: 0, y } });
const click = (ms: number, y: number): RrEvent => ({ type: 3, timestamp: at(ms), data: { source: 2, type: 2, id: 3, x: 5, y } });
const custom = (ms: number, tag: string, payload: object): RrEvent => ({ type: 5, timestamp: at(ms), data: { tag, payload } });
const sectionAt = (y: number) => (y < 1000 ? 'One' : 'Two');

describe('momentsOf', () => {
  it('finds nothing in an empty recording', () => expect(momentsOf([], { touch: false, sectionAt })).toEqual([]));

  it('labels a 3.1 s stop with a pointer as a hesitation, with the section it was in', () => {
    const evs = [meta(), full(), move(100, 50), move(200, 60), move(3300, 70)];
    expect(momentsOf(evs, { touch: false, sectionAt })).toEqual([{ t: 200, lead: 'hesitated', bold: '3.1 s', tail: ' on “One”' }]);
  });

  it('uses touch words on a touch device', () => {
    const evs = [meta(), full(), scroll(100, 0), scroll(200, 900), scroll(300, 1500), click(400, 40), scroll(500, 300), scroll(3600, 310)];
    const words = momentsOf(evs, { touch: true, sectionAt }).map((m) => `${m.lead} ${m.bold}${m.tail}`.trim());
    expect(words).toEqual(['tapped “Two”', 'swiped back up to “One”', 'paused 3.1 s on “One”']);
  });

  it('labels scrolling back up on a pointer device', () => {
    const evs = [meta(), full(), scroll(100, 1500), scroll(200, 200)];
    expect(momentsOf(evs, { touch: false, sectionAt })).toEqual([{ t: 200, lead: 'scrolled back up to', bold: '', tail: '“One”' }]);
  });

  it('keeps taps out of the list on a pointer device', () => {
    expect(momentsOf([meta(), full(), click(100, 10), click(200, 20)], { touch: false, sectionAt })).toEqual([]);
  });

  it('keeps only the lengths of a copy and a tab switch', () => {
    const evs = [meta(), full(), custom(100, 'copy', { n: 12 }), custom(200, 'away', { s: 5.4 })];
    expect(momentsOf(evs, { touch: false, sectionAt }).map((m) => `${m.lead} ${m.bold}`)).toEqual(['copied 12 characters', 'left the tab for 5 s']);
  });
});

describe('what the recording leaves out', () => {
  it('masks every input, masks the typed text and its mirror, and skips the replay and the particle canvas', () => {
    expect(RECORD_OPTIONS.maskAllInputs).toBe(true);
    expect(RECORD_OPTIONS.maskTextSelector).toMatch(/#masked/);
    expect(RECORD_OPTIONS.maskTextSelector).toMatch(/#secret/);
    expect(RECORD_OPTIONS.blockSelector).toMatch(/#mini/);
    expect(RECORD_OPTIONS.recordCanvas).toBe(false);
  });
});
