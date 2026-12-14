/* Custom dropdown for every <select>. The native popup stays the OS menu and cannot be themed. */
(function () {
  if (window.__awdSelectPatched) return;
  window.__awdSelectPatched = true;

  function notify(select) {
    select.dispatchEvent(new Event("awd-select-sync"));
  }

  function patchProp(name) {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, name);
    if (!desc || !desc.set || !desc.configurable) return;
    Object.defineProperty(HTMLSelectElement.prototype, name, {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set(value) {
        const before = desc.get ? desc.get.call(this) : null;
        desc.set.call(this, value);
        const after = desc.get ? desc.get.call(this) : value;
        if (before !== after) notify(this);
      },
    });
  }

  patchProp("value");
  patchProp("selectedIndex");

  let openMenu = null;
  let openSelect = null;

  function closeMenu() {
    if (!openMenu) return;
    openMenu.remove();
    openMenu = null;
    if (openSelect) {
      openSelect.closest(".awd-select-wrap")?.classList.remove("is-open");
      openSelect = null;
    }
  }

  function selectedText(select) {
    const opt = select.selectedOptions && select.selectedOptions[0];
    if (opt && opt.textContent.trim()) return opt.textContent.trim();
    const fallback = select.options[select.selectedIndex];
    if (fallback && fallback.textContent.trim()) return fallback.textContent.trim();
    return select.getAttribute("data-placeholder") || "Pilih";
  }

  function place(menu, anchor) {
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(rect.width, 196);
    menu.style.width = width + "px";
    menu.hidden = false;
    const height = menu.offsetHeight;
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 10) top = Math.max(10, rect.top - height - 6);
    let left = rect.left;
    if (left + width > window.innerWidth - 10) left = Math.max(10, window.innerWidth - width - 10);
    menu.style.top = top + "px";
    menu.style.left = left + "px";
  }

  function buildMenu(select) {
    const menu = document.createElement("div");
    menu.className = "awd-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;
    const groups = select.querySelectorAll("optgroup");
    if (groups.length) {
      groups.forEach((group) => {
        const title = document.createElement("div");
        title.className = "awd-menu-label";
        title.textContent = group.label || "";
        menu.appendChild(title);
        [...group.children].forEach((opt) => menu.appendChild(optionButton(select, opt, menu)));
      });
    }
    [...select.children].forEach((node) => {
      if (node.tagName === "OPTION") menu.appendChild(optionButton(select, node, menu));
    });
    if (!menu.childElementCount) {
      const empty = document.createElement("div");
      empty.className = "awd-menu-empty";
      empty.textContent = "Tidak ada pilihan";
      menu.appendChild(empty);
    }
    return menu;
  }

  function optionButton(select, opt, menu) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "awd-opt";
    btn.setAttribute("role", "option");
    btn.dataset.value = opt.value;
    btn.disabled = opt.disabled;
    const mark = document.createElement("span");
    mark.className = "awd-opt-mark";
    mark.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "awd-opt-label";
    label.textContent = opt.textContent.trim();
    btn.append(mark, label);
    if (opt.selected || opt.value === select.value) {
      btn.classList.add("is-on");
      btn.setAttribute("aria-selected", "true");
    }
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (opt.disabled) return;
      select.value = opt.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      closeMenu();
    });
    return btn;
  }

  function open(select, anchor) {
    closeMenu();
    const menu = buildMenu(select);
    document.body.appendChild(menu);
    openMenu = menu;
    openSelect = select;
    anchor.classList.add("is-open");
    place(menu, anchor);
    const current = menu.querySelector(".awd-opt.is-on") || menu.querySelector(".awd-opt");
    current?.focus();
  }

  function enhance(select) {
    if (!select || select.dataset.awdReady === "1") return;
    if (select.multiple || Number(select.size) > 1) return;
    select.dataset.awdReady = "1";
    select.classList.add("awd-native");
    select.tabIndex = -1;

    const wrap = document.createElement("span");
    wrap.className = select.closest(".hist-field") ? "awd-select-wrap awd-select-wrap--inline" : "awd-select-wrap awd-select-wrap--box";
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "awd-pick";
    pick.setAttribute("aria-haspopup", "listbox");
    const text = document.createElement("span");
    text.className = "awd-pick-label";
    pick.appendChild(text);
    wrap.appendChild(pick);

    function paint() {
      text.textContent = selectedText(select);
      pick.disabled = select.disabled;
      wrap.classList.toggle("is-disabled", select.disabled);
      pick.setAttribute("aria-expanded", openSelect === select ? "true" : "false");
    }

    pick.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (select.disabled) return;
      if (openSelect === select) closeMenu();
      else open(select, wrap);
      paint();
    });

    pick.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (openSelect !== select) open(select, wrap);
      } else if (event.key === "Escape") {
        closeMenu();
      }
      paint();
    });

    select.addEventListener("mousedown", (event) => event.preventDefault());
    select.addEventListener("keydown", (event) => event.preventDefault());
    select.addEventListener("awd-select-sync", paint);
    select.addEventListener("change", paint);

    new MutationObserver(paint).observe(select, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "label"],
    });

    paint();
  }

  document.addEventListener("click", (event) => {
    if (!openMenu) return;
    if (event.target.closest(".awd-menu") || event.target.closest(".awd-select-wrap.is-open")) return;
    closeMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (!openMenu) return;
    const items = [...openMenu.querySelectorAll(".awd-opt:not(:disabled)")];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      const pick = openSelect?.parentElement?.querySelector(".awd-pick");
      closeMenu();
      pick?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      items[Math.min(items.length - 1, index + 1)]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[Math.max(0, index < 0 ? 0 : index - 1)]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  });

  window.addEventListener("resize", closeMenu);
  window.addEventListener("scroll", (event) => {
    const target = event.target;
    if (target && target.nodeType === 1 && target.closest(".awd-menu")) return;
    closeMenu();
  }, true);

  function boot() {
    document.querySelectorAll("select").forEach(enhance);
    new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach((node) => {
          if (node.nodeType !== 1) return;
          if (node.matches && node.matches("select")) enhance(node);
          node.querySelectorAll && node.querySelectorAll("select").forEach(enhance);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.body) boot();
  else document.addEventListener("DOMContentLoaded", boot);
})();
