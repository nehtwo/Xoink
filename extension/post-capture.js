(() => {
  const { postSelector, authorSelector, textSelector, motionSelector, replySelector, capturePost } = globalThis.xoinkPosts;
  const formats = [
    ["image", "Download Image", "This post has no photos."],
    ["mp4", "Download Video", "This post has no video or animation."],
    ["trim-gif", "Convert to GIF", "This post has no video to convert."],
    ["media-gif", "Download GIF", "This post has no GIF attachment."],
    ["mp3", "Download Audio", "This post has no video audio to extract."],
    ["png", "Download Post"],
    ["copy-png", "Copy Post"],
    ["gif", "Download Post (GIF)"],
  ];
  const buttonWidth = 72;
  const buttonHeight = 28;
  const headerGap = 12;
  const headerControl = '[data-testid="caret"], button[aria-label="More"], button[aria-label="Explain this post"]';
  const postContent = `${textSelector}, ${authorSelector}, ${motionSelector}, ${replySelector}`;
  const posts = new Map();
  const wordmark = document.createElement("canvas");
  let layer;
  let scanFrame;
  let needsScan = false;
  let toast;
  let toastTimer;
  let openMenu;
  let copying = false;

  function paintWordmark(canvas) {
    canvas.width = wordmark.width;
    canvas.height = wordmark.height;
    canvas.getContext("2d").drawImage(wordmark, 0, 0);
  }

  function setWordmarkColors(palette) {
    const hex = /^#[0-9a-f]{6}$/i;
    if (!hex.test(palette?.base) || !hex.test(palette?.highlight)) return;
    globalThis.drawXoinkWordmark(wordmark, palette);
    for (const { button } of posts.values()) {
      if (button) paintWordmark(button.firstElementChild);
    }
  }

  function showStatus(text) {
    clearTimeout(toastTimer);
    toast?.remove();
    toast = document.createElement("div");
    toast.id = "xoink-post-status";
    toast.setAttribute("role", "status");
    toast.textContent = text;
    document.documentElement.append(toast);
    toastTimer = setTimeout(() => toast.remove(), 5000);
  }

  async function download(post, format) {
    showStatus("Preparing download…");
    try {
      const result = await chrome.runtime.sendMessage({ action: "xoink-post-download", post, format });
      showStatus(result?.error || result?.status || "Couldn’t start the download.");
    } catch {
      showStatus("Couldn’t reach Xoink. Reload the X tab and try again.");
    }
  }

  async function copyPostPng(post) {
    if (copying) return;
    copying = true;
    showStatus("Preparing image…");
    let renderError;
    let image;
    try {
      image = chrome.runtime.sendMessage({ action: "xoink-copy-post-png", post }).then(result => {
        if (!result?.png) throw new Error(result?.error || "Couldn’t create a PNG of this post.");
        const bytes = Uint8Array.from(atob(result.png), character => character.charCodeAt(0));
        return new Blob([bytes], { type: "image/png" });
      }).catch(error => {
        renderError = error.message;
        throw error;
      });
      // Start the clipboard write during the click so rendering can finish asynchronously.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      showStatus("Tweet copied as PNG.");
    } catch {
      void image?.catch(() => {});
      showStatus(renderError || "Chrome couldn’t copy the PNG. Try again or download the PNG instead.");
    } finally {
      copying = false;
    }
  }

  function isPost(article) {
    return article && !article.parentElement?.closest(postSelector) &&
      article.querySelector(postContent);
  }

  function showMenu(article, anchor, trigger) {
    if (openMenu?.trigger === trigger && trigger && openMenu.element.matches(":popover-open")) {
      openMenu.element.hidePopover();
      return;
    }
    let post;
    try {
      post = capturePost(article);
    } catch {
      showStatus("Couldn’t read this post. Open it on X and try again.");
      return;
    }
    const media = [...post.media, ...(post.quote?.media ?? [])];
    const available = {
      image: media.some(item => item.kind === "photo" && item.url),
      mp4: media.some(item => item.kind !== "photo"),
      "trim-gif": media.some(item => item.kind === "video"),
      "media-gif": media.some(item => item.kind === "gif" ||
        /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.gif(?:[?#]|$)/i.test(item.url)),
      mp3: media.some(item => item.kind === "video"),
      png: true,
      "copy-png": true,
      gif: true,
    };
    if (openMenu) {
      openMenu.trigger?.setAttribute("aria-expanded", "false");
      openMenu.element.remove();
    }
    const menu = document.createElement("div");
    menu.id = "xoink-post-menu";
    menu.popover = "auto";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "Xoink post actions");
    const enabled = [];
    for (const [format, label, unavailable] of formats) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = !available[format];
      if (button.disabled) button.title = unavailable;
      else enabled.push(button);
      button.addEventListener("click", event => {
        if (!event.isTrusted || !article.isConnected) return;
        event.stopPropagation();
        menu.hidePopover();
        if (format === "copy-png") void copyPostPng(post);
        else void download(post, format);
      });
      menu.append(button);
    }
    menu.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const current = enabled.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 :
        (current + enabled.length + (event.key === "ArrowUp" ? -1 : 1)) % enabled.length;
      enabled[next].focus({ preventScroll: true });
    });
    menu.addEventListener("toggle", event => {
      if (event.newState !== "closed") return;
      trigger?.setAttribute("aria-expanded", "false");
      menu.remove();
      if (openMenu?.element === menu) openMenu = null;
    });
    document.documentElement.append(menu);
    openMenu = { element: menu, trigger };
    menu.showPopover();
    trigger?.setAttribute("aria-expanded", "true");
    const left = Math.max(4, Math.min(anchor.left, innerWidth - menu.offsetWidth - 4));
    const preferredTop = anchor.bottom + menu.offsetHeight + 8 <= innerHeight
      ? anchor.bottom + 4 : anchor.top - menu.offsetHeight - 4;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(4, preferredTop)}px`;
    enabled[0]?.focus({ preventScroll: true });
  }

  function makeButton(article) {
    if (!layer?.isConnected) {
      layer = document.createElement("div");
      layer.id = "xoink-post-layer";
      document.documentElement.append(layer);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "xoink-post-floater";
    button.title = "Xoink post actions";
    const logo = document.createElement("canvas");
    logo.setAttribute("aria-hidden", "true");
    paintWordmark(logo);
    button.append(logo);
    button.setAttribute("aria-label", "Xoink post actions");
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", event => {
      if (!event.isTrusted || !article.isConnected) return;
      event.stopPropagation();
      showMenu(article, button.getBoundingClientRect(), button);
    });
    layer.append(button);
    return button;
  }

  function position(article) {
    const bounds = article.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    if (bounds.width < 130 || bounds.height < buttonHeight + 4 || bounds.top >= viewportHeight || bounds.bottom <= 0) return null;
    const anchor = [...article.querySelectorAll(headerControl)]
      .filter(node => node.closest(postSelector) === article)
      .map(node => node.getBoundingClientRect())
      .find(box => box.width && box.height && box.top < bounds.top + 64);
    const center = anchor ? anchor.top + anchor.height / 2 : bounds.top + 17;
    let rightEdge = Math.min(bounds.right, viewportWidth);
    if (anchor) {
      // Follow can share this row on the post detail page.
      for (const action of article.querySelectorAll('button, [role="button"]')) {
        if (action.closest(postSelector) !== article) continue;
        const box = action.getBoundingClientRect();
        if (box.width && box.height && box.top <= center && box.bottom >= center &&
            (action.matches(headerControl) || box.right > bounds.left + bounds.width / 2)) {
          rightEdge = Math.min(rightEdge, box.left);
        }
      }
    }
    const left = Math.floor(rightEdge - headerGap - buttonWidth);
    const top = Math.round(center - buttonHeight / 2);
    if (left < Math.max(bounds.left, 4) || top < 2 || top + buttonHeight > viewportHeight) return null;
    const anchorX = anchor ? anchor.left + anchor.width / 2 : left + buttonWidth / 2;
    const visible = document.elementsFromPoint(anchorX, center)
      .find(node => !layer?.contains(node));
    if (!visible || (!article.contains(visible) && !visible.contains(article))) return null;
    return { left, top };
  }

  const intersects = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const record = posts.get(entry.target);
      if (record) record.visible = entry.isIntersecting;
    }
    queueUpdate();
  });
  const sizes = new ResizeObserver(() => queueUpdate());

  function scanPosts() {
    const current = new Set([...document.querySelectorAll(postSelector)].filter(isPost));
    for (const [article, record] of posts) {
      if (current.has(article)) continue;
      intersects.unobserve(article);
      sizes.unobserve(article);
      record.button?.remove();
      posts.delete(article);
    }
    for (const article of current) {
      if (posts.has(article)) continue;
      posts.set(article, { visible: false, button: null });
      intersects.observe(article);
      sizes.observe(article);
    }
  }

  function update() {
    scanFrame = 0;
    if (needsScan) {
      needsScan = false;
      scanPosts();
    }
    for (const [article, record] of posts) {
      const point = record.visible && position(article);
      if (!point) {
        if (record.button) record.button.hidden = true;
        continue;
      }
      if (!record.button?.isConnected) record.button = makeButton(article);
      record.button.style.transform = `translate(${point.left}px, ${point.top}px)`;
      record.button.hidden = false;
    }
  }

  function queueUpdate(scan = false) {
    needsScan ||= scan;
    if (!scanFrame) scanFrame = requestAnimationFrame(update);
  }

  function start() {
    const relevant = `${postSelector}, ${postContent}, ${headerControl}`;
    new MutationObserver(records => {
      if (records.some(record => record.type === "attributes" ? record.target.matches(relevant) :
        [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(relevant) || node.querySelector(relevant))))) queueUpdate(true);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-testid", "role", "data-engagement-action", "aria-label"] });
    sizes.observe(document.documentElement);
    queueUpdate(true);
  }

  function clickedPost(event) {
    const target = event.composedPath()[0];
    if (!(target instanceof Element) || target.closest('input, textarea, [contenteditable="true"]')) return null;
    const article = target.closest(postSelector);
    return isPost(article) ? article : null;
  }

  setWordmarkColors({ base: "#000000", highlight: "#FFFFFF" });
  void chrome.storage.local.get("xoinkWordmarkColors")
    .then(({ xoinkWordmarkColors }) => setWordmarkColors(xoinkWordmarkColors)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.xoinkWordmarkColors) setWordmarkColors(changes.xoinkWordmarkColors.newValue);
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();

  for (const eventType of ["pointerdown", "pointerup", "mousedown", "mouseup", "auxclick"]) {
    window.addEventListener(eventType, event => {
      if (event.isTrusted && event.button === 2 && !event.shiftKey && clickedPost(event)) event.stopImmediatePropagation();
    }, { capture: true, passive: true });
  }
  window.addEventListener("contextmenu", event => {
    if (!event.isTrusted || event.shiftKey) return;
    const article = clickedPost(event);
    if (!article) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const bounds = article.getBoundingClientRect();
    const x = event.button === 2 ? event.clientX : bounds.left + 7;
    const y = event.button === 2 ? event.clientY : Math.min(bounds.bottom, innerHeight - 12);
    showMenu(article, { left: x, top: y, bottom: y });
  }, { capture: true });
  window.addEventListener("scroll", event => {
    if (openMenu && !openMenu.element.contains(event.target)) openMenu.element.hidePopover();
    queueUpdate();
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => queueUpdate());
  window.addEventListener("pageshow", () => queueUpdate(true));
})();
