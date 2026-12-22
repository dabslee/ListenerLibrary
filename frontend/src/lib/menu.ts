// The bars at the bottom (and a phone's top bar) lie over the page: a menu
// that would reach under them moves up instead.
const menuRoom = { padding: { top: 64, bottom: 136, left: 8, right: 8 } };
export const MENU_POPPER = {
  modifiers: [
    { name: 'flip', options: menuRoom },
    { name: 'preventOverflow', options: { ...menuRoom, altAxis: true } },
  ],
};
