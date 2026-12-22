import { test, expect } from 'bun:test';
import { setupDom } from './dom.fixtures';

const dom = setupDom();

test('GroupCard: starts open, folds from its heading, and keeps the name and subtotal', async () => {
  const { GroupCard } = await import('@/components/ui/group-card');
  const changes: boolean[] = [];
  const el = await dom.render(
    <GroupCard title="Cash" figure="$10.00" action={<button type="button">menu</button>} onOpenChange={(open) => changes.push(open)}>
      <div>Wallet</div>
    </GroupCard>,
  );
  const heading = el.querySelector('h2 button')!;
  expect(heading.getAttribute('aria-expanded')).toBe('true');
  expect(el.textContent).toContain('Wallet');
  // The heading is a real button, and the menu is not inside it.
  expect(heading.tagName).toBe('BUTTON');
  expect(heading.querySelector('button')).toBeNull();

  await dom.click(heading);
  expect(changes).toEqual([false]);
  expect(heading.getAttribute('aria-expanded')).toBe('false');
  expect(heading.textContent).toBe('Cash$10.00');
});

test('GroupCard: `open` puts the caller in charge', async () => {
  const { GroupCard } = await import('@/components/ui/group-card');
  const el = await dom.render(<GroupCard title="Cash" open={false} onOpenChange={() => {}}><div>Wallet</div></GroupCard>);
  const heading = el.querySelector('h2 button')!;
  await dom.click(heading);
  expect(heading.getAttribute('aria-expanded')).toBe('false');
});
