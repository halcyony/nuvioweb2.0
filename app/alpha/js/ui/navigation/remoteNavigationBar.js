// Reaching the Home / Search / Library / Settings bar with a TV remote. Up from
// the highest thing on the screen goes to the bar, Left and Right move along
// it, and Up, Down or Back return to where you were.
const ROUTES_WITH_BAR = new Set(["home", "search", "discover", "library", "settings"]);

let returnNode = null;

function isShown(node) {
  const rect = node.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function barItems(container) {
  return Array.from(
    container.querySelectorAll(".desktop-navigation [data-desktop-route]")
  ).filter((node) => isShown(node) && node.getBoundingClientRect().right > 0);
}

function hasOpenMenu(screen) {
  return Boolean(
    screen._homeHoldDialog ||
      screen.continueWatchingMenu ||
      screen.posterHoldMenu ||
      screen.textDialog ||
      screen.optionDialog ||
      Array.from(
        screen.container.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"]')
      ).some(isShown)
  );
}

function leaveBar(container) {
  const target =
    returnNode && container.contains(returnNode)
      ? returnNode
      : container.querySelector(".focusable");
  returnNode = null;
  document.activeElement?.blur?.();
  target?.classList.add("focused");
  target?.focus?.();
}

export function handleNavigationBarKey(event, screen, routeName) {
  const container = screen?.container;
  if (!container || typeof container.querySelectorAll !== "function") return false;
  const code = Number(event?.keyCode || 0);
  const items = barItems(container);
  const index = items.indexOf(document.activeElement);

  if (index >= 0) {
    if (code === 13) {
      // The button's own click does the work; give the content its mark back.
      returnNode?.classList.add("focused");
      return true;
    }
    if (code === 37 || code === 39) {
      items[index + (code === 39 ? 1 : -1)]?.focus();
    } else if (code === 38 || code === 40 || event.isBack) {
      leaveBar(container);
    } else {
      return false;
    }
    event.preventDefault?.();
    return true;
  }

  if (code !== 38 || !items.length || !ROUTES_WITH_BAR.has(routeName) || hasOpenMenu(screen)) {
    return false;
  }
  const current =
    container.querySelector(".focusable.focused") ||
    (container.contains(document.activeElement) ? document.activeElement : null);
  if (!current) return false;
  const top = current.getBoundingClientRect().top;
  const somethingAbove = Array.from(container.querySelectorAll(".focusable")).some(
    (node) => node !== current && isShown(node) && node.getBoundingClientRect().bottom <= top + 1
  );
  if (somethingAbove) return false;

  event.preventDefault?.();
  returnNode = current;
  current.classList.remove("focused");
  (items.find((node) => node.classList.contains("is-active")) || items[0]).focus();
  return true;
}
