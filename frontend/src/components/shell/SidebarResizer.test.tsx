import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLook, setLook, syncLook } from '../../lib/look';
import SidebarResizer from './SidebarResizer';

vi.mock('../../api/endpoints', () => ({ putAppearance: vi.fn(async () => ({})), deleteBackground: vi.fn(), uploadBackground: vi.fn() }));

const edge = () => screen.getByRole('separator');
const painted = () => document.documentElement.style.getPropertyValue('--ll-sidebar-set');
const pointer = (type: string, clientX: number) => fireEvent(edge(), new MouseEvent(type, { bubbles: true, clientX }));

beforeEach(() => {
  window.innerWidth = 1500;
  syncLook({ id: 1, username: 'u', avatar_url: null, appearance: {}, background_url: null }, 0);
  setLook({ sidebar: 248 });
  render(<SidebarResizer />);
});
afterEach(cleanup);

describe('SidebarResizer', () => {
  it('follows the pointer and saves the width when let go', () => {
    pointer('pointerdown', 250);
    pointer('pointermove', 302);
    expect(painted()).toBe('300px');
    expect(getLook().sidebar).toBe(248);
    pointer('pointerup', 302);
    expect(getLook().sidebar).toBe(300);
    expect(edge().getAttribute('aria-valuenow')).toBe('300');
  });

  it('stays within its limits, and within a third of the window', () => {
    pointer('pointerdown', 248);
    pointer('pointermove', 5);
    expect(painted()).toBe('200px');
    pointer('pointermove', 1400);
    expect(painted()).toBe('420px');
    window.innerWidth = 1020;
    pointer('pointermove', 1000);
    expect(painted()).toBe('340px');
  });

  it('goes back when the drag is interrupted', () => {
    pointer('pointerdown', 248);
    pointer('pointermove', 300);
    pointer('pointercancel', 300);
    expect(painted()).toBe('248px');
    expect(getLook().sidebar).toBe(248);
  });

  it('works with the keyboard, and a double click restores the default', () => {
    fireEvent.keyDown(edge(), { key: 'ArrowRight' });
    expect(getLook().sidebar).toBe(264);
    fireEvent.keyDown(edge(), { key: 'End' });
    expect(getLook().sidebar).toBe(420);
    fireEvent.keyDown(edge(), { key: 'Home' });
    expect(getLook().sidebar).toBe(200);
    fireEvent.doubleClick(edge());
    expect(getLook().sidebar).toBe(248);
  });
});
