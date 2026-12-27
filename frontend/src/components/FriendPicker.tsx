import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Person } from '../api/types';
import { matches } from '../lib/search';
import Avatar from './Avatar';

/** A search field with the matching friends in a list under it. */
export default function FriendPicker<T extends Person>({ friends, onPick, allPicked }: {
  friends: T[];
  onPick(person: T): void;
  /** Said when `friends` is empty. */
  allPicked: string;
}) {
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const found = useMemo(() => friends.filter((f) => matches(query, f.username)), [friends, query]);
  // The list gets shorter as friends are picked.
  const at = Math.min(active, found.length - 1);
  const optionId = (person: T) => `${listId}-${person.id}`;

  useEffect(() => {
    if (open) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [open, at]);

  const pick = (person: T) => {
    onPick(person);
    setQuery('');
    setActive(0);
    // So the dialog shows them in its list.
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Keys for an input method (Japanese, say), as Enter to accept its text; 229 is Safari's.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (found.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && found[at]) pick(found[at]);
    } else if (e.key === 'Escape' && open) {
      // Only the list: the dialog closes with the next one.
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="friend-picker">
      <div className="search-box">
        <i className="fas fa-user-plus" aria-hidden="true"></i>
        <input
          type="text"
          className="form-control"
          placeholder="Add friends"
          aria-label="Add friends"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && found[at] ? optionId(found[at]) : undefined}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>
      {/* Pressing it must not take the focus from the field, which closes it. */}
      <div className={`dropdown-menu${open ? ' show' : ''}`} onMouseDown={(e) => e.preventDefault()}>
        <ul ref={list} id={listId} role="listbox" aria-label="Friends">
          {found.map((f, i) => (
            <li
              key={f.id}
              id={optionId(f)}
              role="option"
              aria-selected={i === at}
              className={`dropdown-item${i === at ? ' active' : ''}`}
              onMouseMove={() => setActive(i)}
              onClick={() => pick(f)}
            >
              <Avatar name={f.username} url={f.avatar_url} color={f.avatar_color} size={32} />
              <span className="min-w-0 text-break">{f.username}</span>
            </li>
          ))}
        </ul>
        {!found.length && (
          <div className="dropdown-item-text text-muted" role="status">
            {friends.length ? 'No friend with this name' : allPicked}
          </div>
        )}
      </div>
    </div>
  );
}
