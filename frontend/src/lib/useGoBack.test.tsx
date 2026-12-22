import { act, cleanup, render, screen } from '@testing-library/react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { afterEach, describe, it } from 'vitest';
import { useGoBack } from './useGoBack';

function Player() {
  return <button onClick={useGoBack('/')}>Close</button>;
}
const start = (url: string) => {
  window.history.replaceState(null, '', url);
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/" element="home" />
        <Route path="/tracks/" element={<Link to="/player/">open</Link>} />
        <Route path="/login/" element={<Link to="/player/" replace>log in</Link>} />
        <Route path="/player/" element={<Player />} />
      </Routes>
    </BrowserRouter>,
  );
};
const press = async (name: string) => act(async () => (await screen.findByText(name)).click());

afterEach(cleanup);

describe('useGoBack', () => {
  it('goes to the fallback when logging in led here, with nothing to go back to', async () => {
    start('/login/');
    await press('log in');
    await press('Close');
    await screen.findByText('home');
  });

  it('goes back to the page it was opened from', async () => {
    start('/tracks/');
    await press('open');
    await press('Close');
    await screen.findByText('open');
  });
});
