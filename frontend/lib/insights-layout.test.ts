import { test, expect, describe } from 'bun:test';
import {
  INSIGHTS_CARDS, columnsOf, defaultLayout, parseLayout, sameLayout, serializeLayout, shownCards, withCardAt, withCardShown,
} from './insights-layout';

const SIX = ['tips', 'monthlySpending', 'savingsRate', 'netWorth', 'categoryBreakdown', 'forecast'] as const;

describe('the starting layout', () => {
  test('phones start with the six cards, in order', () => {
    expect(shownCards(defaultLayout(false))).toEqual([...SIX]);
  });

  test('a wide window adds a few after them', () => {
    expect(shownCards(defaultLayout(true))).toEqual([...SIX, 'cashflow', 'incomeSankey', 'categoryDeltas', 'weeklyDigest']);
  });

  test('every card is in the order, shown or not, so all can be turned on', () => {
    expect([...defaultLayout(false).order].sort()).toEqual([...INSIGHTS_CARDS].sort());
  });
});

describe('a saved layout', () => {
  test('comes back as it was saved', () => {
    const layout = withCardAt(withCardShown(defaultLayout(false), 'whatIf', true), 'whatIf', 0);
    const back = parseLayout(serializeLayout(layout))!;
    expect(sameLayout(back, layout)).toBe(true);
    expect(shownCards(back)).toEqual(['whatIf', ...SIX]);
  });

  test('a card this version does not have is ignored', () => {
    const layout = parseLayout(JSON.stringify({ order: ['ghost', ...INSIGHTS_CARDS], hidden: ['ghost', 'tips'] }))!;
    expect(layout.order).toEqual([...INSIGHTS_CARDS]);
    expect([...layout.hidden]).toEqual(['tips']);
  });

  test('a card added since it was saved appears, last, without a reset', () => {
    const before = INSIGHTS_CARDS.filter((id) => id !== 'cashflow');
    const layout = parseLayout(JSON.stringify({ order: ['netWorth', ...before], hidden: ['tips', 'whatIf'] }))!;
    expect(shownCards(layout).at(-1)).toBe('cashflow');
    expect(shownCards(layout)[0]).toBe('netWorth');
    expect(shownCards(layout)).not.toContain('tips');
  });

  test('an id listed twice counts once', () => {
    expect(parseLayout(JSON.stringify({ order: ['tips', 'tips', ...INSIGHTS_CARDS], hidden: [] }))!.order).toEqual([...INSIGHTS_CARDS]);
  });

  test('nothing saved, or something unreadable, is no layout', () => {
    for (const raw of [null, '', 'not json', 'null', '[]', '{"order":"tips"}']) expect(parseLayout(raw)).toBeNull();
  });
});

describe('two columns', () => {
  test('left and right take turns', () => {
    expect(columnsOf(defaultLayout(true))).toEqual([
      ['tips', 'savingsRate', 'categoryBreakdown', 'cashflow', 'categoryDeltas'],
      ['monthlySpending', 'netWorth', 'forecast', 'incomeSankey', 'weeklyDigest'],
    ]);
  });

  test('turning any one card off leaves every other in its column', () => {
    const [left, right] = columnsOf(defaultLayout(true));
    for (const id of [...left, ...right]) {
      const off = columnsOf(withCardShown(defaultLayout(true), id, false));
      expect(off).toEqual([left.filter((c) => c !== id), right.filter((c) => c !== id)]);
    }
  });

  test('no column is left empty beside a full one', () => {
    for (const side of [0, 1]) {
      const hidden = new Set(INSIGHTS_CARDS.filter((_, i) => i % 2 === side));
      const [left, right] = columnsOf({ order: INSIGHTS_CARDS, hidden });
      expect(left.length + right.length).toBe(INSIGHTS_CARDS.length - hidden.size);
      expect(Math.abs(left.length - right.length)).toBeLessThanOrEqual(2);
    }
  });
});

describe('changing it', () => {
  test('a hidden card keeps its place', () => {
    const off = withCardShown(defaultLayout(false), 'savingsRate', false);
    expect(shownCards(off)).not.toContain('savingsRate');
    expect(shownCards(withCardShown(off, 'savingsRate', true))).toEqual([...SIX]);
  });

  test('a card moves to the place asked for, and stops at the ends', () => {
    const start = defaultLayout(false);
    expect(withCardAt(start, 'tips', 2).order.slice(0, 3)).toEqual(['monthlySpending', 'savingsRate', 'tips']);
    expect(withCardAt(start, 'forecast', -3).order[0]).toBe('forecast');
    expect(withCardAt(start, 'tips', 99).order.at(-1)).toBe('tips');
    expect(start.order).toEqual(INSIGHTS_CARDS);
  });
});
