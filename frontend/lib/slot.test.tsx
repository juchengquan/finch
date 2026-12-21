import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Slot } from '@/components/ui/slot';

// The Slot shim (components/ui/slot.tsx) backs `asChild` on Button/Badge while
// the app migrates from Radix to Base UI. It must merge props onto its single
// child the way Radix's Slot did: child props win for plain attributes, styles
// merge (child wins), class names join, handlers run child first, and refs
// compose.

test('Slot renders its merged props on a button-like child', () => {
  const html = renderToStaticMarkup(
    <Slot
      className="slot-class"
      style={{ color: 'red', marginTop: 4 }}
      aria-label="from slot"
      data-owner="slot"
      onClick={() => {}}
    >
      <button
        type="submit"
        className="child-class"
        style={{ color: 'blue' }}
        data-owner="child"
        onClick={() => {}}
      >
        Save
      </button>
    </Slot>,
  );

  // Both class names survive; the slot's other props are forwarded.
  expect(html).toContain('type="submit"');
  expect(html).toContain('aria-label="from slot"');
  expect(html).toContain('class="child-class slot-class"');
  // Style objects merge, with the child's declarations winning.
  expect(html).toContain('color:blue');
  expect(html).toContain('margin-top:4px');
  // A prop on both sides: the child's value wins, like Radix's Slot.
  expect(html).toContain('data-owner="child"');
  expect(html).toContain('Save');
});

test('Slot runs the child handler first, then its own', () => {
  const calls: string[] = [];
  let merged: React.ComponentProps<'button'> | undefined;

  function Probe(props: React.ComponentProps<'button'>) {
    merged = props;
    return <button>probe</button>;
  }

  renderToStaticMarkup(
    <Slot onClick={() => calls.push('slot')}>
      <Probe onClick={() => calls.push('child')} />
    </Slot>,
  );

  expect(merged).toBeDefined();
  merged?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
  expect(calls).toEqual(['child', 'slot']);
});

test('Slot composes the child ref with its own ref', () => {
  // Base UI only merges refs when a DOM exists; stub one so the ref branch runs.
  const hadDocument = 'document' in globalThis;
  const previousDocument = globalThis.document;
  (globalThis as { document?: unknown }).document = {};
  try {
    const received: Array<[string, unknown]> = [];
    function Probe(props: React.ComponentProps<'button'> & { ref?: React.Ref<HTMLButtonElement> }) {
      if (typeof props.ref === 'function') props.ref('sentinel' as never);
      return <button>probe</button>;
    }
    renderToStaticMarkup(
      <Slot ref={(value) => {
        received.push(['slot', value]);
      }}>
        <Probe ref={(value) => {
          received.push(['child', value]);
        }} />
      </Slot>,
    );
    // Both refs receive the same instance from the child.
    expect(received.map(([, value]) => value)).toEqual(['sentinel', 'sentinel']);
    expect(received.map(([name]) => name).sort()).toEqual(['child', 'slot']);
  } finally {
    if (!hadDocument) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = previousDocument;
  }
});

test('Slot keeps its own handler when the child has none', () => {
  const calls: string[] = [];
  let merged: React.ComponentProps<'button'> | undefined;
  function Probe(props: React.ComponentProps<'button'>) {
    merged = props;
    return <button>probe</button>;
  }
  renderToStaticMarkup(<Slot onClick={() => calls.push('slot')}><Probe /></Slot>);
  merged?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
  expect(calls).toEqual(['slot']);
});
