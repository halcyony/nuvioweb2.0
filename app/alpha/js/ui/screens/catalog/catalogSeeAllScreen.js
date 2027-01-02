import { Router } from "../../navigation/router.js";
import { ScreenUtils } from "../../navigation/screen.js";
import { catalogRepository } from "../../../data/repository/catalogRepository.js";
import { watchedItemsRepository } from "../../../data/repository/watchedItemsRepository.js";
import { Environment } from "../../../platform/environment.js";
import { Platform } from "../../../platform/index.js";
import { LayoutPreferences } from "../../../data/local/layoutPreferences.js";
import { I18n } from "../../../i18n/index.js";
import { filterReleasedItems } from "../../../core/util/releaseInfoUtils.js";
import { focusWithoutAutoScroll } from "../../components/sidebarNavigation.js";
import {
  posterItemFromNode,
  PosterOptionsDialogController
} from "../../components/posterOptionsMenu.js";
import {
  buildWatchedTitleIdSet,
  isTitleItemWatched,
  renderTitleWatchedBadge
} from "../../components/watchedTitleBadge.js";
import { renderLoadingIndicator } from "../../components/loadingIndicator.js";
import { bindBrowserCardTouchIntent } from "../../components/browserCardTouchIntent.js";
import { bindMediaContextMenu } from "../../components/mediaContextActions.js";
import { createDesktopMediaHoverPreview } from "../../components/desktopMediaHoverPreview.js";
import {
  getDesktopMediaLibraryMembership,
  openDesktopMediaLibraryDestinationMenu,
  subscribeDesktopMediaLibrarySource,
  toggleDesktopMediaLibraryMembership
} from "../../components/desktopMediaLibraryActions.js";
import {
  resolveDesktopMediaPreviewMetadata,
  resolveDesktopMediaTrailerSource
} from "../../components/desktopMediaPreviewData.js";

const POSTER_HOLD_DELAY_MS = 650;
const LIST_RETRY_AFTER_MS = 10_000;

// How many pages in a row may bring nothing new before the list has ended.
const MAX_REPEATED_PAGES = 3;
// And how many whose titles are all hidden, so a list of nothing but coming
// titles is not fetched to its very end.
const MAX_EMPTY_PAGES = 20;

function isBackEvent(event) {
  return Environment.isBackEvent(event);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function t(key, params = {}, fallback = key) {
  return I18n.t(key, params, { fallback });
}

function extractReleaseYear(item = {}) {
  const candidates = [
    item?.released,
    item?.releaseDate,
    item?.release_date,
    item?.releaseInfo,
    item?.year
  ].filter(Boolean);

  for (const value of candidates) {
    const match = String(value).match(/\b(19|20)\d{2}\b/);
    if (match) {
      return match[0];
    }
  }

  return "";
}

function groupNodesByOffsetTop(nodes = []) {
  const grouped = [];
  nodes.forEach((node) => {
    const top = Math.round(node.offsetTop);
    const bucket = grouped.find((entry) => Math.abs(entry.top - top) <= 6);
    if (bucket) {
      bucket.nodes.push(node);
      return;
    }
    grouped.push({ top, nodes: [node] });
  });
  grouped.sort((left, right) => left.top - right.top);
  return grouped.map((entry) => entry.nodes);
}

function setContainerScrollTop(container, top, behavior = "auto") {
  if (!(container instanceof HTMLElement)) {
    return 0;
  }
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const resolvedTop = Math.max(0, Math.min(maxScrollTop, Number(top || 0)));
  if (behavior === "smooth") {
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: resolvedTop, behavior: "smooth" });
    } else {
      container.scrollTop = resolvedTop;
    }
    return resolvedTop;
  }

  const previousBehavior = container.style.scrollBehavior;
  container.style.scrollBehavior = "auto";
  container.scrollTop = resolvedTop;
  void container.offsetHeight;
  container.style.scrollBehavior = previousBehavior;
  return resolvedTop;
}

function scrollNodeIntoContainerView(
  node,
  container,
  { center = false, padding = 18, behavior = "smooth" } = {}
) {
  if (!(node instanceof HTMLElement) || !(container instanceof HTMLElement)) {
    return null;
  }
  const itemTop = node.offsetTop;
  const itemBottom = itemTop + node.offsetHeight;
  const currentTop = container.scrollTop;
  const viewTop = currentTop + padding;
  const viewBottom = currentTop + container.clientHeight - padding;
  let nextScrollTop = currentTop;

  if (center) {
    nextScrollTop = itemTop - (container.clientHeight - node.offsetHeight) / 2;
  } else if (itemTop < viewTop) {
    nextScrollTop = itemTop - padding;
  } else if (itemBottom > viewBottom) {
    nextScrollTop = itemBottom - container.clientHeight + padding;
  }
  const resolvedTop = Math.max(0, nextScrollTop);
  if (Math.abs(resolvedTop - currentTop) <= 1) {
    return resolvedTop;
  }
  if (behavior === "smooth") {
    setContainerScrollTop(container, resolvedTop, "smooth");
  } else {
    setContainerScrollTop(container, resolvedTop, "auto");
  }
  return resolvedTop;
}

export const CatalogSeeAllScreen = {
  getRouteStateKey(params = {}) {
    const addonBaseUrl = String(params?.addonBaseUrl || "").trim();
    const catalogId = String(params?.catalogId || "").trim();
    const type = String(params?.type || "movie").trim() || "movie";
    if (!addonBaseUrl || !catalogId) {
      return null;
    }
    return `catalogSeeAll:${addonBaseUrl}:${catalogId}:${type}`;
  },

  captureRouteState() {
    this.captureViewState();
    return {
      params: this.params ? { ...this.params } : {},
      items: Array.isArray(this.items) ? [...this.items] : [],
      nextSkip: Number(this.nextSkip || 0),
      hasMore: Boolean(this.hasMore),
      retryAt: this.retryAt,
      lastFocusedKey: this.lastFocusedKey ? String(this.lastFocusedKey) : null,
      savedScrollTop: Number(this.savedScrollTop || 0)
    };
  },

  hydrateFromRouteState(restoredState = null, params = {}) {
    const snapshot = restoredState && typeof restoredState === "object" ? restoredState : null;
    if (!snapshot?.params) {
      return false;
    }
    const currentKey = this.getRouteStateKey(params);
    const snapshotKey = this.getRouteStateKey(snapshot.params);
    if (!currentKey || !snapshotKey || currentKey !== snapshotKey) {
      return false;
    }
    this.params = params || {};
    const snapshotItems = Array.isArray(snapshot.items) ? snapshot.items : [];
    this.items = this.layoutPrefs?.hideUnreleasedContent
      ? filterReleasedItems(snapshotItems)
      : [...snapshotItems];
    this.nextSkip = Number(snapshot.nextSkip || 0);
    this.hasMore = Boolean(snapshot.hasMore);
    this.retryAt = Number(snapshot.retryAt || 0);
    this.lastFocusedKey = snapshot.lastFocusedKey ? String(snapshot.lastFocusedKey) : null;
    this.savedScrollTop = Number(snapshot.savedScrollTop || 0);
    this.pendingRestoreFocus = true;
    this.preserveViewportOnNextRender = false;
    return true;
  },

  async refreshWatchedTitleIds() {
    const watchedItems = await watchedItemsRepository.getAll().catch(() => []);
    this.watchedTitleIds = buildWatchedTitleIdSet(watchedItems);
  },

  async mount(params = {}, navigationContext = {}) {
    this.container = document.getElementById("catalogSeeAll");
    ScreenUtils.show(this.container);
    this.params = params || {};
    this.layoutPrefs = LayoutPreferences.get();
    const initialItems = Array.isArray(params?.initialItems) ? params.initialItems : [];
    this.items = this.layoutPrefs?.hideUnreleasedContent
      ? filterReleasedItems(initialItems)
      : [...initialItems];
    // The next page starts after what the add-on already sent. Pages differ in
    // size, and counting in hundreds skipped titles on add-ons that send 20.
    this.nextSkip = initialItems.length;
    this.loading = false;
    this.hasMore = true;
    this.retryAt = 0;
    this.lastFocusedKey = this.items[0]?.id ? `item:${this.items[0].id}` : null;
    this.pendingRestoreFocus = false;
    this.preserveViewportOnNextRender = false;
    this.savedScrollTop = 0;
    this.repeatedPages = 0;
    this.emptyPages = 0;
    this.receivedIds = new Set(initialItems.map((item) => item?.id));
    this.loadToken = (this.loadToken || 0) + 1;
    this.posterOptionsController = null;
    this.posterOptionsFocusKey = "";
    this.pendingPosterHoldTarget = null;
    this.pendingPosterHoldTimer = null;
    this.browserCardTouchIntentCleanup?.();
    this.browserCardTouchIntentCleanup = null;
    this.mediaContextMenuCleanup?.();
    this.mediaContextMenuCleanup = null;
    this.desktopMediaHoverPreview?.destroy?.();
    this.desktopMediaHoverPreview = null;
    await this.refreshWatchedTitleIds();

    if (
      navigationContext?.isBackNavigation &&
      this.hydrateFromRouteState(navigationContext?.restoredState || null, params)
    ) {
      this.loading = false;
      this.render();
      if (this.retryAt) this.fillScreen(Math.max(0, this.retryAt - Date.now()));
      return;
    }

    this.render();
    if (this.items.length) {
      this.fillScreen();
    } else {
      await this.loadNextPage();
    }
  },

  async loadNextPage({ preserveViewport = false } = {}) {
    if (!this.canLoadNextPage()) {
      return;
    }
    const descriptor = this.params || {};
    if (!descriptor.addonBaseUrl || !descriptor.catalogId || !descriptor.type) {
      this.hasMore = false;
      this.render();
      return;
    }
    this.loading = true;
    this.retryAt = 0;
    this.captureViewState();
    this.pendingRestoreFocus = true;
    this.preserveViewportOnNextRender = Boolean(preserveViewport);
    if (preserveViewport) this.updatePageStatus();
    else this.render();
    const token = this.loadToken;
    const skip = Math.max(0, Number(this.nextSkip || 0));
    const result = await catalogRepository.getCatalog({
      addonBaseUrl: descriptor.addonBaseUrl,
      addonId: descriptor.addonId,
      addonName: descriptor.addonName,
      catalogId: descriptor.catalogId,
      catalogName: descriptor.catalogName,
      type: descriptor.type,
      skip,
      extraArgs: descriptor.extraArgs || {},
      supportsSkip: true
    }).catch(() => null);
    if (token !== this.loadToken) {
      return;
    }
    this.loading = false;
    if (result?.status !== "success") {
      this.retryAt = Date.now() + LIST_RETRY_AFTER_MS;
      this.updatePageStatus();
      this.fillScreen(LIST_RETRY_AFTER_MS);
      return;
    }
    const rawIncoming = Array.isArray(result?.data?.items) ? result.data.items : [];
    const incoming = this.layoutPrefs?.hideUnreleasedContent
      ? filterReleasedItems(rawIncoming)
      : rawIncoming;
    let addedCount = 0;
    const shownBefore = this.items.length;
    if (rawIncoming.length) {
      const seen = new Set(this.items.map((item) => item.id));
      incoming.forEach((item) => {
        if (!item?.id || seen.has(item.id)) {
          return;
        }
        seen.add(item.id);
        this.items.push(item);
        addedCount += 1;
      });
      this.nextSkip = skip + rawIncoming.length;
    }
    this.hasMore = rawIncoming.length > 0;
    this.pendingRestoreFocus = true;
    this.preserveViewportOnNextRender = Boolean(preserveViewport && addedCount > 0);
    if (!preserveViewport || !this.appendCards(shownBefore)) this.render();
    else this.updatePageStatus();
    // A page can add nothing to scroll to: every title was here already, or is
    // not out yet and hidden. Only the first kind means the list has ended.
    const newlySeen = rawIncoming.filter((item) => item?.id && !this.receivedIds.has(item.id));
    newlySeen.forEach((item) => this.receivedIds.add(item.id));
    if (rawIncoming.length && !addedCount) {
      this.emptyPages += 1;
      this.repeatedPages = newlySeen.length ? 0 : this.repeatedPages + 1;
      if (this.repeatedPages > MAX_REPEATED_PAGES || this.emptyPages > MAX_EMPTY_PAGES) {
        // An add-on that cannot page answers with the same titles for ever.
        this.hasMore = false;
        return;
      }
      await this.loadNextPage({ preserveViewport });
      return;
    }
    this.repeatedPages = 0;
    this.emptyPages = 0;
    this.fillScreen();
  },

  captureViewState() {
    const shell = this.container?.querySelector(".seeall-shell");
    if (shell) {
      this.savedScrollTop = shell.scrollTop;
    }
    const focused = this.container?.querySelector(".seeall-card.focused");
    if (focused?.dataset?.focusKey) {
      this.lastFocusedKey = focused.dataset.focusKey;
    }
  },

  canLoadNextPage() {
    return !this.loading && this.hasMore && Date.now() >= this.retryAt;
  },

  shouldAutoLoadMore(index) {
    if (!this.canLoadNextPage()) {
      return false;
    }
    const remaining = this.items.length - 1 - Number(index || 0);
    return remaining <= 10;
  },

  shouldAutoLoadMoreFromScroll(shell) {
    if (!(shell instanceof HTMLElement) || !this.canLoadNextPage()) {
      return false;
    }
    // In a browser the screen scrolls, not the shell inside it. The end of the
    // shell's content says how much is left whichever of them moves.
    const inner = shell.scrollHeight - (shell.scrollTop + shell.clientHeight);
    const below = shell.getBoundingClientRect().bottom - Number(globalThis.innerHeight || 0);
    return Math.max(inner, 0) + Math.max(below, 0) <= 640;
  },

  buildNavigationModel() {
    const cards = Array.from(this.container?.querySelectorAll(".seeall-card.focusable") || []);
    const rows = groupNodesByOffsetTop(cards);
    rows.forEach((rowNodes, rowIndex) => {
      rowNodes.forEach((node, colIndex) => {
        node.dataset.navRow = String(rowIndex);
        node.dataset.navCol = String(colIndex);
      });
    });
    this.navModel = { rows };
  },

  rememberRowFocus(node) {
    if (!node?.dataset) {
      return;
    }
    const row = Number(node.dataset.navRow || -1);
    const col = Number(node.dataset.navCol || 0);
    if (row < 0) {
      return;
    }
    this.rowFocusedIndexByRow = {
      ...(this.rowFocusedIndexByRow || {}),
      [row]: Math.max(0, col)
    };
  },

  resolvePreferredNodeForRow(rowNodes = []) {
    if (!Array.isArray(rowNodes) || !rowNodes.length) {
      return null;
    }
    const rowIndex = Number(rowNodes[0]?.dataset?.navRow || -1);
    const storedIndex = rowIndex >= 0 ? Number(this.rowFocusedIndexByRow?.[rowIndex]) : Number.NaN;
    const preferredIndex = Number.isFinite(storedIndex) ? storedIndex : 0;
    return rowNodes[Math.max(0, Math.min(rowNodes.length - 1, preferredIndex))] || rowNodes[0];
  },

  focusNode(target) {
    if (!target) {
      return false;
    }
    this.container?.querySelectorAll(".focusable.focused").forEach((node) => {
      if (node !== target) {
        node.classList.remove("focused");
      }
    });
    target.classList.add("focused");
    focusWithoutAutoScroll(target);
    this.lastFocusedKey = target.dataset.focusKey || this.lastFocusedKey;
    this.rememberRowFocus(target);
    const shell = this.container?.querySelector(".seeall-shell") || null;
    const isFirstRow = Number(target.dataset.navRow || 0) === 0;
    const shouldLoadMore = this.shouldAutoLoadMore(target.dataset.itemIndex);
    // Instant scroll on per-keypress focus: a smooth scrollTo restarts its easing
    // on every held-down repeat, so the view jittered and only caught up on release.
    const nextScrollTop = isFirstRow
      ? setContainerScrollTop(shell, 0, "auto")
      : scrollNodeIntoContainerView(target, shell, {
          center: false,
          padding: 20,
          behavior: "auto"
        });
    if (Number.isFinite(nextScrollTop)) {
      this.savedScrollTop = nextScrollTop;
    }
    if (shouldLoadMore) {
      this.loadNextPage({ preserveViewport: true });
    }
    return true;
  },

  handleGridDpad(event) {
    const code = Number(event?.keyCode || 0);
    const direction =
      code === 38
        ? "up"
        : code === 40
          ? "down"
          : code === 37
            ? "left"
            : code === 39
              ? "right"
              : null;
    if (!direction) {
      return false;
    }

    const nav = this.navModel;
    const current = this.container?.querySelector(".seeall-card.focused") || null;
    if (!nav?.rows?.length || !current) {
      return false;
    }

    event?.preventDefault?.();

    const row = Number(current.dataset.navRow || 0);
    const col = Number(current.dataset.navCol || 0);
    const rowNodes = nav.rows[row] || [];

    if (direction === "left") {
      return this.focusNode(rowNodes[col - 1] || current) || true;
    }

    if (direction === "right") {
      return this.focusNode(rowNodes[col + 1] || current) || true;
    }

    if (direction === "up" || direction === "down") {
      const delta = direction === "up" ? -1 : 1;
      const targetRowNodes = nav.rows[row + delta] || null;
      if (!targetRowNodes?.length) {
        if (direction === "up" && row === 0) {
          const shell = this.container?.querySelector(".seeall-shell") || null;
          this.savedScrollTop = setContainerScrollTop(shell, 0, "smooth");
        }
        return true;
      }
      return this.focusNode(this.resolvePreferredNodeForRow(targetRowNodes)) || true;
    }

    return false;
  },

  restoreFocusedCard({ scrollMode = "center" } = {}) {
    const shell = this.container?.querySelector(".seeall-shell");
    const target =
      (this.lastFocusedKey
        ? this.container?.querySelector(`.seeall-card[data-focus-key="${this.lastFocusedKey}"]`)
        : null) ||
      this.container?.querySelector(".seeall-card.focusable") ||
      null;

    if (shell) {
      this.savedScrollTop = setContainerScrollTop(shell, this.savedScrollTop, "auto");
    }

    if (!target) {
      return;
    }

    this.container?.querySelectorAll(".focusable.focused").forEach((node) => {
      if (node !== target) node.classList.remove("focused");
    });
    target.classList.add("focused");
    focusWithoutAutoScroll(target);
    this.rememberRowFocus(target);
    if (scrollMode !== "none") {
      scrollNodeIntoContainerView(target, shell, { center: scrollMode === "center", padding: 20 });
    }
    this.lastFocusedKey = target.dataset.focusKey || this.lastFocusedKey;
  },

  isPosterHoldTarget(node) {
    return Boolean(node?.matches?.(".seeall-card.focusable[data-action='openDetail']"));
  },

  cancelPendingPosterHold() {
    if (this.pendingPosterHoldTimer) {
      clearTimeout(this.pendingPosterHoldTimer);
      this.pendingPosterHoldTimer = null;
    }
    this.pendingPosterHoldTarget = null;
  },

  hasPendingPosterHold(node) {
    const pending = this.pendingPosterHoldTarget;
    if (!pending || !node) {
      return false;
    }
    return String(node.dataset.focusKey || "") === String(pending.focusKey || "");
  },

  startPendingPosterHold(node) {
    if (!this.isPosterHoldTarget(node)) {
      return false;
    }
    this.cancelPendingPosterHold();
    this.pendingPosterHoldTarget = {
      focusKey: String(node.dataset.focusKey || "")
    };
    this.pendingPosterHoldTimer = setTimeout(() => {
      this.pendingPosterHoldTimer = null;
      const current =
        this.container?.querySelector(".seeall-card.focusable.focused[data-action='openDetail']") ||
        null;
      if (!this.hasPendingPosterHold(current)) {
        return;
      }
      this.pendingPosterHoldTarget.holdTriggered = true;
      void this.openPosterOptionsMenu(current);
    }, POSTER_HOLD_DELAY_MS);
    return true;
  },

  completePendingPosterHold(node, event = null) {
    const pending = this.pendingPosterHoldTarget;
    if (!pending) {
      return false;
    }
    const holdTriggered = Boolean(pending.holdTriggered);
    const heldLongEnough = Number(event?.keyDownDurationMs || 0) >= POSTER_HOLD_DELAY_MS;
    const shouldOpenHoldMenu = !holdTriggered && heldLongEnough && this.hasPendingPosterHold(node);
    this.cancelPendingPosterHold();
    if (holdTriggered || shouldOpenHoldMenu) {
      if (shouldOpenHoldMenu) {
        void this.openPosterOptionsMenu(node);
      }
      return true;
    }
    if (!this.isPosterHoldTarget(node)) {
      return false;
    }
    this.openDetailFromNode(node);
    return true;
  },

  async openPosterOptionsMenu(node, invokeOptions = {}) {
    const item = posterItemFromNode(node, this.params?.type || "movie");
    if (!item?.id) {
      return false;
    }
    this.captureViewState();
    this.posterOptionsFocusKey = String(node.dataset.focusKey || this.lastFocusedKey || "");
    if (!this.posterOptionsController) {
      this.posterOptionsController = new PosterOptionsDialogController({
        onDetails: (target) => {
          Router.navigate("detail", {
            itemId: target.id,
            itemType: target.type || "movie",
            fallbackTitle: target.title || "Untitled",
            fallbackPoster: target.poster || "",
            fallbackBackground: target.background || "",
            addonBaseUrl: target.addonBaseUrl || "",
            addonId: target.addonId || "",
            addonName: target.addonName || "",
            catalogType: target.catalogType || target.type || "movie"
          });
        },
        onDismiss: () => {
          this.lastFocusedKey = this.posterOptionsFocusKey || this.lastFocusedKey;
          this.posterOptionsFocusKey = "";
          this.pendingRestoreFocus = true;
          this.preserveViewportOnNextRender = true;
          this.render();
        },
        onChanged: (state) => {
          const itemId = String(state?.item?.id || "").trim();
          if (!itemId) {
            return;
          }
          const watchedTitleIds = new Set(this.watchedTitleIds || []);
          if (state.isWatched) {
            watchedTitleIds.add(itemId);
          } else {
            watchedTitleIds.delete(itemId);
          }
          this.watchedTitleIds = watchedTitleIds;
        }
      });
    }
    return this.posterOptionsController.open(item, {
      focusKey: this.posterOptionsFocusKey,
      itemIndex: Number(node.dataset.itemIndex || -1),
      ...invokeOptions
    });
  },

  closePosterOptionsMenu() {
    if (!this.posterOptionsController?.dialog) {
      return false;
    }
    this.posterOptionsController.destroy();
    this.posterOptionsFocusKey = "";
    return true;
  },

  openDetailFromNode(node) {
    if (!node) {
      return false;
    }
    Router.navigate("detail", {
      itemId: node.dataset.itemId,
      itemType: node.dataset.itemType || "movie",
      fallbackTitle: node.dataset.itemTitle || "Untitled",
      fallbackPoster: node.dataset.posterSrc || "",
      fallbackBackground: node.dataset.backdropSrc || "",
      addonBaseUrl: node.dataset.addonBaseUrl || "",
      addonId: node.dataset.addonId || "",
      addonName: node.dataset.addonName || "",
      catalogType: node.dataset.catalogType || node.dataset.itemType || "movie"
    });
    return true;
  },

  renderBrowserBackButton() {
    if (!Platform.isBrowser()) {
      return "";
    }
    return `
      <button class="catalog-seeall-browser-back" type="button" data-catalog-seeall-back
              aria-label="${escapeHtml(t("common.back", {}, "Back"))}">
        <span class="material-icons" aria-hidden="true">chevron_left</span>
      </button>
    `;
  },

  getDesktopHoverPreviewItem(node) {
    if (!node?.matches?.(".seeall-card.focusable[data-action='openDetail']")) {
      return null;
    }
    return {
      id: String(node.dataset.itemId || "").trim(),
      type: node.dataset.itemType || "movie",
      name: node.dataset.itemTitle || "Untitled",
      poster: node.dataset.posterSrc || "",
      background: node.dataset.backdropSrc || "",
      backdrop: node.dataset.backdropSrc || ""
    };
  },

  bindBrowserCardInteractions() {
    if (!Platform.isBrowser() || !this.container) {
      return;
    }

    this.browserCardTouchIntentCleanup ||= bindBrowserCardTouchIntent(this.container, {
      cardSelector: ".seeall-card[data-action='openDetail']",
      onLongPress: (node) =>
        void this.openPosterOptionsMenu(node, { invocation: { type: "touch" } })
    });
    this.mediaContextMenuCleanup ||= bindMediaContextMenu(this.container, {
      cardSelector: ".seeall-card[data-action='openDetail']",
      onInvoke: (node, pointer) =>
        void this.openPosterOptionsMenu(node, {
          invocation: { type: "pointer", x: pointer.x, y: pointer.y }
        })
    });

    this.desktopMediaHoverPreview ||= createDesktopMediaHoverPreview({
      getItem: (node) => this.getDesktopHoverPreviewItem(node),
      openDetail: (node) => this.openDetailFromNode(node),
      resolveTrailer: resolveDesktopMediaTrailerSource,
      resolveMetadata: resolveDesktopMediaPreviewMetadata,
      getLibraryMembership: getDesktopMediaLibraryMembership,
      toggleLibrary: toggleDesktopMediaLibraryMembership,
      openLibraryDestinationMenu: openDesktopMediaLibraryDestinationMenu,
      subscribeLibrarySource: subscribeDesktopMediaLibrarySource,
      cardSelector: ".seeall-card.focusable[data-action='openDetail']",
      subtitleSelector: ".seeall-card-year"
    });
    this.desktopMediaHoverPreview.bind(this.container);

    if (this.container.__catalogSeeAllBrowserEventsBound) {
      return;
    }
    this.container.__catalogSeeAllBrowserEventsBound = true;
    this.container.addEventListener("click", (event) => {
      const backButton = event.target?.closest?.("[data-catalog-seeall-back]");
      if (backButton && this.container.contains(backButton)) {
        event.preventDefault();
        void Router.back();
        return;
      }
      const card = event.target?.closest?.(".seeall-card.focusable[data-action='openDetail']");
      if (!card || !this.container.contains(card)) {
        return;
      }
      this.focusNode(card);
      this.openDetailFromNode(card);
    });
  },

  renderCard(item, index) {
    const descriptor = this.params || {};
    return `
          <article class="seeall-card focusable"
                   data-action="openDetail"
                   data-item-id="${item.id || ""}"
                    data-item-type="${item.type || item.catalogType || descriptor.type || "movie"}"
                   data-item-title="${escapeHtml(item.name || t("list_untitled", {}, "Untitled"))}"
                    data-poster-src="${escapeHtml(item.poster || "")}"
                    data-backdrop-src="${escapeHtml(item.background || item.backdrop || "")}"
                    data-addon-base-url="${escapeHtml(descriptor.addonBaseUrl || item.addonBaseUrl || "")}"
                    data-addon-id="${escapeHtml(descriptor.addonId || item.addonId || "")}"
                    data-addon-name="${escapeHtml(descriptor.addonName || item.addonName || "")}"
                    data-catalog-type="${escapeHtml(descriptor.type || item.catalogType || "")}"
                    data-focus-key="item:${item.id || index}"
                    data-item-index="${index}">
            <div class="seeall-card-poster-wrap">
              ${
                item.poster
                  ? `<img class="seeall-card-poster-image" src="${escapeHtml(item.poster)}" alt="${escapeHtml(item.name || "content")}" loading="lazy" decoding="async" />`
                  : `<div class="seeall-card-poster placeholder"></div>`
              }
              ${isTitleItemWatched(item, this.watchedTitleIds) ? renderTitleWatchedBadge() : ""}
            </div>
            ${
              this.layoutPrefs?.posterLabelsEnabled !== false
                ? `
              <div class="seeall-card-title">${escapeHtml(item.name || t("list_untitled", {}, "Untitled"))}</div>
              <div class="seeall-card-year">${escapeHtml(extractReleaseYear(item))}</div>
            `
                : ""
            }
          </article>
        `;
  },

  // Adds the new cards after the ones on screen, so a page that is being
  // scrolled is not redrawn under the finger.
  appendCards(start) {
    const grid = this.container?.querySelector(".seeall-grid");
    if (!grid || grid.querySelectorAll(".seeall-card").length !== start || !this.items.length) return false;
    if (!start) grid.innerHTML = "";
    grid.insertAdjacentHTML(
      "beforeend",
      this.items.slice(start).map((item, position) => this.renderCard(item, start + position)).join("")
    );
    ScreenUtils.indexFocusables(this.container);
    this.buildNavigationModel();
    this.bindCardEvents();
    this.bindBrowserCardInteractions();
    this.pendingRestoreFocus = false;
    this.preserveViewportOnNextRender = false;
    return true;
  },

  renderPageStatus() {
    if (this.loading) {
      return `${renderLoadingIndicator()}<span class="sr-only">${escapeHtml(t("discover_loading", {}, "Loading..."))}</span>`;
    }
    return this.retryAt ? escapeHtml(t("catalog_see_all_retrying", {}, "Trying again…")) : "";
  },

  updatePageStatus() {
    const status = this.container?.querySelector(".seeall-page-status");
    if (status) status.innerHTML = this.renderPageStatus();
  },

  render() {
    const descriptor = this.params || {};
    const title = descriptor.catalogName || "Catalog";
    const cards = this.items.length
      ? this.items.map((item, index) => this.renderCard(item, index)).join("")
      : this.loading || this.retryAt
        ? ""
        : `<div class="seeall-empty">${escapeHtml(t("catalog_see_all_empty_title", {}, "No items available"))}</div>`;

    this.container.innerHTML = `
      <div class="seeall-shell">
        <header class="seeall-header">
          ${this.renderBrowserBackButton()}
          <div class="seeall-header-copy">
            <h2 class="seeall-title">${escapeHtml(title)}</h2>
            ${
              this.layoutPrefs?.catalogAddonNameEnabled !== false && descriptor.addonName
                ? `<div class="seeall-subtitle">${escapeHtml(t("catalog_see_all_from", [descriptor.addonName], "from %1$s"))}</div>`
                : ""
            }
          </div>
        </header>
        <section class="seeall-grid">
          ${cards}
        </section>
        <div class="seeall-loading seeall-page-status" role="status">${this.renderPageStatus()}</div>
      </div>
    `;

    ScreenUtils.indexFocusables(this.container);
    this.buildNavigationModel();
    this.bindCardEvents();
    this.bindShellEvents();
    this.bindBrowserCardInteractions();
    if (this.pendingRestoreFocus) {
      const scrollMode = this.preserveViewportOnNextRender ? "none" : "center";
      this.pendingRestoreFocus = false;
      this.preserveViewportOnNextRender = false;
      this.restoreFocusedCard({ scrollMode });
      return;
    }
    ScreenUtils.setInitialFocus(this.container);
  },

  bindCardEvents() {
    this.container?.querySelectorAll(".seeall-card.focusable").forEach((node) => {
      if (node.__boundFocusHandlers) return;
      node.__boundFocusHandlers = true;
      node.addEventListener("focus", () => {
        this.lastFocusedKey = node.dataset.focusKey || this.lastFocusedKey;
        this.savedScrollTop = this.container?.querySelector(".seeall-shell")?.scrollTop || 0;
      });
      node.addEventListener("mouseenter", () => {
        this.lastFocusedKey = node.dataset.focusKey || this.lastFocusedKey;
      });
    });
  },

  // The screen itself outlives every render, so it is listened to once.
  bindScreenScroll() {
    if (this.scrollScreen === this.container) return;
    this.scrollScreen = this.container;
    this.scrollScreenHandler = (event) => {
      if (event.target === this.container) this.loadMoreNearEnd();
    };
    this.container.addEventListener("scroll", this.scrollScreenHandler, { passive: true });
  },

  // A page of 20 can end above the bottom of a large screen, where there is
  // nothing to scroll and so nothing that would ask for more.
  fillScreen(delay = 120) {
    const token = this.loadToken;
    setTimeout(() => {
      if (token === this.loadToken) this.loadMoreNearEnd();
    }, delay);
  },

  loadMoreNearEnd() {
    const shell = this.container?.querySelector(".seeall-shell");
    if (this.shouldAutoLoadMoreFromScroll(shell)) void this.loadNextPage({ preserveViewport: true });
  },

  bindShellEvents() {
    this.bindScreenScroll();
    const shell = this.container?.querySelector(".seeall-shell") || null;
    if (!shell || shell.__catalogSeeAllShellBound) {
      return;
    }
    shell.__catalogSeeAllShellBound = true;
    shell.addEventListener(
      "scroll",
      () => {
        this.savedScrollTop = Number(shell.scrollTop || 0);
        if (this.shouldAutoLoadMoreFromScroll(shell)) {
          this.loadNextPage({ preserveViewport: true });
        }
      },
      { passive: true }
    );
  },

  async onKeyDown(event) {
    if (isBackEvent(event)) {
      event?.preventDefault?.();
      if (this.closePosterOptionsMenu()) {
        return;
      }
      Router.back();
      return;
    }
    const code = Number(event?.keyCode || 0);
    const focusedBeforeDpad = this.container?.querySelector(".focusable.focused") || null;
    if (code === 13 && this.isPosterHoldTarget(focusedBeforeDpad)) {
      event?.preventDefault?.();
      if (!event?.repeat && !this.hasPendingPosterHold(focusedBeforeDpad)) {
        this.startPendingPosterHold(focusedBeforeDpad);
      }
      return;
    }
    if (this.handleGridDpad(event)) {
      return;
    }
    if (code !== 13) {
      return;
    }
    const current = this.container.querySelector(".focusable.focused");
    if (!current) {
      return;
    }
    const action = String(current.dataset.action || "");
    if (action === "openDetail") {
      this.openDetailFromNode(current);
    }
  },

  onKeyUp(event) {
    if (Number(event?.keyCode || 0) !== 13) {
      return;
    }
    const current =
      this.container?.querySelector(".seeall-card.focusable.focused[data-action='openDetail']") ||
      null;
    if (this.completePendingPosterHold(current, event)) {
      event?.preventDefault?.();
    }
  },

  consumeBackRequest() {
    return this.closePosterOptionsMenu();
  },

  cleanup() {
    this.scrollScreen?.removeEventListener("scroll", this.scrollScreenHandler);
    this.scrollScreen = null;
    this.loadToken = (this.loadToken || 0) + 1;
    this.cancelPendingPosterHold();
    this.posterOptionsController?.destroy?.({ restoreFocus: false });
    this.posterOptionsController = null;
    this.posterOptionsFocusKey = "";
    this.browserCardTouchIntentCleanup?.();
    this.browserCardTouchIntentCleanup = null;
    this.mediaContextMenuCleanup?.();
    this.mediaContextMenuCleanup = null;
    this.desktopMediaHoverPreview?.destroy?.();
    this.desktopMediaHoverPreview = null;
    ScreenUtils.hide(this.container);
  }
};
