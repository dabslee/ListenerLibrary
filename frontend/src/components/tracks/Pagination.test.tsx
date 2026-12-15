import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import Pagination, { ELLIPSIS, elidedPageRange } from './Pagination';

afterEach(cleanup);

const E = ELLIPSIS;

describe('elidedPageRange (Django get_elided_page_range, on_each_side=1, on_ends=1)', () => {
  it('lists every page when there are few', () => {
    expect(elidedPageRange(1, 1)).toEqual([1]);
    expect(elidedPageRange(2, 4)).toEqual([1, 2, 3, 4]);
  });

  it('elides around the current page', () => {
    expect(elidedPageRange(20, 42)).toEqual([1, E, 19, 20, 21, E, 42]);
    expect(elidedPageRange(1, 42)).toEqual([1, 2, E, 42]);
    expect(elidedPageRange(42, 42)).toEqual([1, E, 41, 42]);
  });

  it('only elides gaps of more than one page', () => {
    // Django: 1 2 3 4 … 10 for page 3 (no "1 … 3" skipping just page 2).
    expect(elidedPageRange(3, 10)).toEqual([1, 2, 3, 4, E, 10]);
    expect(elidedPageRange(4, 10)).toEqual([1, 2, 3, 4, 5, E, 10]);
    expect(elidedPageRange(5, 10)).toEqual([1, E, 4, 5, 6, E, 10]);
    expect(elidedPageRange(7, 10)).toEqual([1, E, 6, 7, 8, 9, 10]);
    expect(elidedPageRange(8, 10)).toEqual([1, E, 7, 8, 9, 10]);
    expect(elidedPageRange(5, 5)).toEqual([1, E, 4, 5]);
  });

  it('clamps an out-of-range page', () => {
    expect(elidedPageRange(99, 10)).toEqual(elidedPageRange(10, 10));
    expect(elidedPageRange(0, 10)).toEqual(elidedPageRange(1, 10));
  });
});

function renderPager(page: number, numPages: number) {
  return render(
    <MemoryRouter>
      <Pagination
        page={page}
        numPages={numPages}
        hasPrevious={page > 1}
        hasNext={page < numPages}
        hrefFor={(p) => `?page=${p}`}
      />
    </MemoryRouter>,
  );
}

describe('Pagination', () => {
  it('is hidden with a single page', () => {
    const { container } = renderPager(1, 1);
    expect(container.querySelector('nav')).toBeNull();
  });

  it('shows arrows and the elided window', () => {
    const { container } = renderPager(20, 42);
    const items = Array.from(container.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual(['«', '‹', '1', E, '19', '20', '21', E, '42', '›', '»']);
    expect(container.querySelector('ul')?.className).toContain('pagination-sm');
    expect(container.querySelector('ul')?.className).toContain('flex-wrap');
    expect(screen.getByLabelText('First page').getAttribute('href')).toBe('/?page=1');
    expect(screen.getByLabelText('Previous page').getAttribute('href')).toBe('/?page=19');
    expect(screen.getByLabelText('Next page').getAttribute('href')).toBe('/?page=21');
    expect(screen.getByLabelText('Last page').getAttribute('href')).toBe('/?page=42');
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe('20');
    // Ellipses are not links.
    for (const li of Array.from(container.querySelectorAll('li')).filter((l) => l.textContent === E)) {
      expect(li.className).toContain('disabled');
      expect(li.querySelector('a')).toBeNull();
    }
  });

  it('disables the arrows at the ends', () => {
    const { container } = renderPager(1, 3);
    const lis = Array.from(container.querySelectorAll('li'));
    expect(lis[0].className).toContain('disabled');
    expect(lis[1].className).toContain('disabled');
    expect(lis[0].querySelector('a')).toBeNull();
    expect(screen.queryByLabelText('First page')).toBeNull();
    expect(screen.getByLabelText('Last page').getAttribute('href')).toBe('/?page=3');
  });
});
