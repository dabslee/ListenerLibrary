import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import PageAnnouncer from './PageAnnouncer';

afterEach(cleanup);

it('goes along when the player makes way for the e-reader', async () => {
  const app = (page: 'focus' | 'reader', title: string) => (
    <MemoryRouter initialEntries={['/play_focus/']}>
      <PageAnnouncer />
      <div>
        <main key={page} className={page}>
          <h1>{title}</h1>
        </main>
      </div>
    </MemoryRouter>
  );
  const view = render(app('focus', 'Chapter 1'));
  await act(async () => {});
  const said = () => document.querySelector('[aria-live]')!.textContent;
  expect(said()).toBe('Chapter 1');
  view.rerender(app('reader', 'The Lamp'));
  await act(async () => {});
  expect(said()).toBe('The Lamp');
  view.rerender(app('reader', 'The Lamp, again'));
  await act(async () => {});
  expect(said()).toBe('The Lamp, again');
});
