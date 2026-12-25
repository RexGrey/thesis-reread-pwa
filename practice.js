// No manuscript content, credentials or network requests here. Both hosts supply their own
// snapshot, self-assessment persistence and existing dictation form.
const GROUPS = [
  ["starter", "先练六题"], ["picture", "看图"], ["concept", "概念"],
  ["oral", "答辩"], ["again", "再练"],
];
const LEVELS = [
  ["again", "要再练"], ["recall", "能讲清"], ["transfer", "能换例"], ["defend", "能回应反驳"],
];
const LEVEL_TITLES = {
  again: "答得不完整，加入再练",
  recall: "能复述要点和证据边界",
  transfer: "换一个例子也能解释",
  defend: "能独立回应不同意见",
};
const GROUP_LABELS = { picture: "看图辨认", concept: "辨析概念", oral: "模拟答辩" };
const node = (tag, cls, content) => {
  const el = document.createElement(tag);
  if (cls) el.className = "rrp-" + cls;
  if (content != null) el.textContent = content;
  return el;
};
function button(label, action, run, pressed) {
  const el = node("button", action, label);
  el.type = "button";
  if (pressed != null) el.setAttribute("aria-pressed", String(pressed));
  el.addEventListener("click", run);
  return el;
}
function section(heading, body, cls = "section") {
  const el = node("section", cls);
  el.append(node("h3", "label", heading), node("p", "text", body));
  return el;
}
function readPosition(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function prefersReducedMotion() {
  return Boolean(typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function hasPractice(reread) {
  const resources = reread?.practice;
  if (reread?.snapshot_contract_version !== 2 || reread?.top_redlines_parsed !== true) return false;
  if (!Array.isArray(reread?.cards) || !Array.isArray(resources?.starter) || !resources.starter.length) return false;
  const retiredIds = new Set(Array.isArray(reread?.retired_card_ids) ? reread.retired_card_ids : []);
  const suspendedIds = new Set(Array.isArray(reread?.suspended_card_ids) ? reread.suspended_card_ids : []);
  const cards = reread.cards.filter((card) =>
    Boolean(card?.practice) && card.retired !== true && card.suspended !== true &&
    !retiredIds.has(card.id) && !suspendedIds.has(card.id));
  if (!cards.length) return false;
  const ids = new Set(cards.map((card) => card.id));
  const allIds = new Set(reread.cards.filter((card) => card && card.retired !== true && card.suspended !== true).map((card) => card.id));
  if (ids.size !== cards.length || !resources.starter.every((id) => ids.has(id))) return false;
  return cards.every(({ id, title, epistemic_tier: tier, practice: p }) =>
    typeof id === "string" && typeof title === "string" && typeof tier === "string" && p && Object.hasOwn(GROUP_LABELS, p.group) &&
    [p.answer, p.follow, p.reply, p.basis, p.limit, p.point, p.label].every((s) => typeof s === "string" && s.trim()) &&
    Array.isArray(p.links) && p.links.every((key) => allIds.has(key)) &&
    Array.isArray(p.pictures) && (p.group !== "picture" || p.pictures.length > 0) &&
    p.pictures.every((key) => resources.pictures?.[key]?.jpeg) &&
    Array.isArray(p.sources) && p.sources.every((key) => resources.references?.[key]?.url));
}

export function mountPractice(host, options) {
  const { reread, storageKey, onVoice, onRate, onCitation, onCase, onSource } = options;
  const retiredIds = new Set(Array.isArray(reread?.retired_card_ids) ? reread.retired_card_ids : []);
  const suspendedIds = new Set(Array.isArray(reread?.suspended_card_ids) ? reread.suspended_card_ids : []);
  const cards = reread.cards.filter((c) =>
    Boolean(c?.practice) && c.retired !== true && c.suspended !== true &&
    !retiredIds.has(c.id) && !suspendedIds.has(c.id));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const { pictures, references, starter } = reread.practice;
  const marks = new Map();
  for (const c of cards) {
    const level = options.getLevel ? options.getLevel(c) : c.review_stats?.practice_level;
    if (Object.hasOwn(LEVEL_TITLES, level)) marks.set(c.id, level);
  }
  const saved = readPosition(storageKey);
  const list = (group) => group === "starter" ? starter.map((id) => byId.get(id)).filter(Boolean)
    : cards.filter((c) => group === "again" ? marks.get(c.id) === "again" : c.practice.group === group);
  const normalize = (pos) => {
    const group = GROUPS.some(([k]) => k === pos?.group) ? pos.group : "starter";
    const current = list(group).find((c) => c.id === pos?.id);
    const fallback = list(group)[0];
    return {
      group, id: (current || fallback)?.id || "",
      stage: current && [0, 1, 2, 3].includes(pos.stage) ? pos.stage : 0,
      photo: current && Number.isInteger(pos.photo) && current.practice.pictures[pos.photo] ? pos.photo : 0,
      scroll: Number.isFinite(pos?.scroll) ? pos.scroll : 0,
    };
  };
  const initial = byId.get(options.initialCardId);
  let pos = normalize(initial ? { group: initial.practice.group, id: initial.id, stage: options.initialFollow ? 2 : 0 } : saved);
  let trail = !initial && Array.isArray(saved.trail)
    ? saved.trail.filter((p) => byId.has(p?.id)).slice(-20).map(normalize) : [];
  let timer = null;
  let started = Date.now();
  let destroyed = false;
  const savingById = new Set();
  let query = "";
  let showNames = false;
  let motionHint = "none";
  let dialogTrigger = null;
  const root = node("div", "root");
  const menu = node("nav", "menu");
  menu.setAttribute("aria-label", "练习分组");
  const layout = node("div", "layout");
  const main = node("div", "main");
  const rail = node("aside", "rail");
  const message = node("div", "error");
  message.setAttribute("role", "alert");
  const dialog = node("dialog", "dialog");
  const sidebar = node("div", "directory");
  const search = node("input", "search");
  search.type = "search";
  search.placeholder = "搜题目、作品、概念或文献编号";
  search.setAttribute("aria-label", "搜索全部练习");
  const choices = node("div", "choices");
  const progress = node("div", "progress");
  const names = button("显示作品名", "names", () => {
    showNames = !showNames;
    paintChoices();
  });
  sidebar.append(progress, search, names, choices);
  rail.append(sidebar);
  layout.append(main, rail);
  root.append(menu, message, layout, dialog);
  host.replaceChildren(root);

  const current = () => byId.get(pos.id);
  const voiceTarget = () => {
    const card = current();
    if (!card) return null;
    return pos.stage >= 2
      ? { ...card, practice_stage: "follow", title: "追问 · " + card.practice.label + "｜" + card.practice.follow }
      : { ...card, practice_stage: "question" };
  };
  const persist = () => {
    try { localStorage.setItem(storageKey, JSON.stringify({ ...pos, trail })); }
    catch { message.textContent = "设备存储空间不足，关闭页面后可能无法恢复上次练习位置。"; }
  };
  function resetTimer() {
    clearInterval(timer);
    timer = null;
    const clock = main.querySelector(".rrp-clock");
    if (clock) {
      clock.textContent = "练 30 秒";
      clock.classList.remove("rrp-timeout");
    }
  }
  function toggleTimer() {
    const clock = main.querySelector(".rrp-clock");
    if (!clock) return;
    if (timer != null) return resetTimer();
    const deadline = Date.now() + 30_000;
    clock.classList.remove("rrp-timeout");
    function tick() {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      clock.textContent = seconds ? seconds + " 秒 · 停止" : "时间到 · 再练";
      if (!seconds) {
        clearInterval(timer);
        timer = null;
        clock.classList.add("rrp-timeout");
      }
    }
    tick();
    timer = setInterval(tick, 250);
  }
  function navigate(next, history = "clear", motion = "fade") {
    if (history === "link") trail = [...trail.slice(-19), { ...pos, scroll: window.scrollY }];
    if (history === "clear") trail = [];
    if (dialog.open) dialog.close();
    pos = normalize(next);
    started = Date.now();
    query = "";
    search.value = "";
    motionHint = motion;
    render();
    window.scrollTo(0, pos.scroll);
    main.querySelector("h2")?.focus({ preventScroll: true });
  }
  function step(delta) {
    const batch = list(pos.group);
    if (!batch.length) return;
    const index = batch.findIndex((c) => c.id === pos.id);
    navigate(
      { group: pos.group, id: batch[(index + delta + batch.length) % batch.length].id },
      "clear",
      delta >= 0 ? "next" : "prev",
    );
  }
  function changeStage() {
    const next = (pos.stage + 1) % 4;
    pos = { ...pos, stage: next };
    motionHint = "stage";
    render();
    if (next % 2 === 0) window.scrollTo(0, 0);
    const target = main.querySelector(next % 2 ? ".rrp-answer" : "h2");
    target?.focus({ preventScroll: true });
    if (target && next % 2 && target.getBoundingClientRect().top > Math.min(window.innerHeight * 0.42, 340)) {
      target.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  }
  function openDialog(title, content, cls) {
    dialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const bar = node("div", "bar");
    bar.append(node("strong", "", title), button("关闭", "plain", () => dialog.close()));
    dialog.dataset.mode = cls;
    dialog.setAttribute("aria-label", title);
    dialog.replaceChildren(bar, content);
    dialog.showModal();
  }
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (dialog.contains(sidebar)) rail.append(sidebar);
    dialog.replaceChildren();
    query = ""; search.value = ""; paintChoices();
    if (dialogTrigger && dialogTrigger.isConnected) {
      dialogTrigger.focus({ preventScroll: true });
    }
    dialogTrigger = null;
  });
  function selectTopic() {
    openDialog("选一道题", sidebar, "list");
    paintChoices();
    if (window.matchMedia("(pointer: fine)").matches) search.focus();
  }
  function paintProgress() {
    const done = marks.size - list("again").length;
    const row = node("div", "bar");
    row.append(node("strong", "", "能讲清及以上"), node("span", "number", done + " / " + cards.length));
    const meter = node("progress", "meter");
    meter.setAttribute("aria-label", "能讲清及以上");
    meter.max = cards.length;
    meter.value = done;
    progress.replaceChildren(row, meter, node("small", "muted",
      "还没自评 " + (cards.length - marks.size) + " 题 · 要再练 " + list("again").length + " 题"));
  }
  function paintChoices() {
    const results = query ? cards.filter(({ title, practice: p }) =>
      [title, p.label, p.answer, p.topic, p.basis, p.point, p.limit, p.follow, p.reply,
        ...p.sources.map((s) => references[s]?.label)].join(" ").toLowerCase().includes(query))
      : list(pos.group);
    names.hidden = !!query || dialog.contains(sidebar) || !results.some((c) => c.practice.group === "picture");
    names.textContent = showNames ? "遮住作品名" : "显示作品名";
    names.setAttribute("aria-pressed", String(showNames));
    choices.replaceChildren();
    if (!results.length) {
      choices.append(node("p", "muted", query ? "没有匹配的题目，试试其他关键词。" : "暂时没有需要再练的题。"));
    }
    results.forEach((card, index) => {
      const p = card.practice;
      const active = card.id === pos.id;
      const hidden = !query && !showNames && p.group === "picture" && !(active && pos.stage > 0) && !dialog.contains(sidebar);
      const b = button("", "choice", () => navigate({ group: query ? p.group : pos.group, id: card.id }), active);
      const mark = marks.get(card.id);
      b.append(node("span", "number", String(index + 1).padStart(2, "0")),
        node("span", "choiceLabel", hidden ? "看图辨认" : p.label));
      if (mark) {
        const flag = node("small", mark === "again" ? "warn" : "ok", LEVELS.find(([k]) => k === mark)[1]);
        b.append(flag);
      }
      choices.append(b);
    });
    const selected = choices.querySelector('[aria-pressed="true"]');
    if (selected && !query) choices.scrollTop = Math.max(0, selected.offsetTop - choices.offsetTop - 130);
  }
  search.addEventListener("input", () => { query = search.value.trim().toLowerCase(); paintChoices(); });
  function paintMenu() {
    menu.replaceChildren();
    for (const [key, label] of GROUPS) {
      const b = button(label, "group", () => navigate({ group: key }), key === pos.group);
      if (key !== "starter") b.append(node("small", "count", list(key).length));
      menu.append(b);
    }
    menu.append(button("选题", "select", selectTopic));
  }
  function imageOf(key, swapped = false) {
    const pic = pictures[key];
    if (!pic?.jpeg) return node("p", "warn", "图片未载入，请重新拉取卡包。");
    const img = node("img", "image");
    img.alt = pic.alt;
    img.src = "data:image/jpeg;base64," + pic.jpeg;
    if (swapped) img.dataset.swap = "true";
    img.addEventListener("error", () => img.replaceWith(node("p", "warn", "图片无法显示，请重新拉取卡包。")));
    return img;
  }
  function figure(p) {
    const wrap = node("figure", "figure");
    const label = node("figcaption", "caption");
    const zoom = button("", "zoom", () => {
      const big = node("div", "large");
      big.append(imageOf(p.pictures[pos.photo]));
      openDialog(pos.stage ? p.answer : "作品细节", big, "photo");
    });
    zoom.setAttribute("aria-label", "放大作品图");
    function show(swapped = false) {
      const key = p.pictures[pos.photo];
      zoom.replaceChildren(imageOf(key, swapped), node("span", "expand", "放大"));
      label.replaceChildren();
      if (p.pictures.length > 1) {
        const switcher = node("div", "switch");
        p.pictures.forEach((_, i) => switcher.append(button("图 " + (i + 1), "pic", () => {
          if (pos.photo === i) return;
          pos = { ...pos, photo: i };
          persist();
          show(true);
        }, pos.photo === i)));
        label.append(switcher);
      }
      if (pos.stage === 1) label.append(node("span", "muted", pictures[key]?.caption));
    }
    show(false);
    wrap.append(zoom, label);
    return wrap;
  }
  function sourcesFor(card) {
    const p = card.practice;
    const refs = p.sources.map((key) => references[key]).filter(Boolean);
    const wrap = node("details", "sources");
    const title = node("summary", "", "核对原文" + (refs.length ? "与来源 · " + refs.length : ""));
    const content = node("div", "sourcesBody");
    wrap.append(title, content);
    if (p.reading_hint) content.append(node("p", "hint", p.reading_hint));
    if (card.source_line && card.quote_snapshot) {
      const label = node("strong", "locator", card.source_file + " · 第 " + card.source_line + " 行");
      const quote = node("blockquote", "quote", card.quote_snapshot
        .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gu, "$1")
        .replace(/<br\s*\/?>/giu, "\n").replace(/\*\*|^\s*(?:-\s|\d+\.\s)|\x60/gu, ""));
      content.append(label, quote);
      if (onSource) content.append(button("查看原文上下文", "plain", () => onSource(card.source_file, card.source_line)));
    } else {
      content.append(node("p", "warn", "原稿定位已变或有多处匹配，请重新核对后再引用。"));
    }
    for (const ref of refs) {
      // All manuscript fields, captions and remote labels are untrusted text.
      let url;
      try { url = new URL(ref.url); } catch { continue; }
      if (url.protocol !== "https:" || url.username || url.password) continue;
      const item = node("div", "ref");
      const line = node("div", "bar");
      const a = node("a", "refLink", ref.label + " ↗");
      a.href = url.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      line.append(a);
      if (ref.citation_id && onCitation) {
        line.append(button("查引注", "plain", () => onCitation(ref.citation_id)));
      }
      item.append(line);
      if (ref.verification_label) {
        item.append(node("small", "muted", "档案登记 · " + ref.verification_label +
          " · 开题 " + ref.proposal_hits + " 处 · 储备 " + ref.draft_hits + " 处"));
      }
      if (ref.bibliography) {
        const detail = node("details", "bib");
        detail.append(node("summary", "", "查看题录"), node("p", "hint", ref.bibliography));
        item.append(detail);
      }
      content.append(item);
    }
    if (onCase && p.case_id) content.append(button("对照视觉白板中的个案", "plain", () => onCase(p.case_id)));
    return wrap;
  }
  function answerFor(card, reveal = false) {
    const p = card.practice;
    const answer = node("div", "answer");
    answer.tabIndex = -1;
    if (reveal) answer.dataset.reveal = "true";
    answer.append(node("h2", "answerTitle", p.answer));
    if (pos.stage === 1) {
      if (card.audience_effect) answer.append(section("观众生效与作品形态", card.audience_effect));
      if (card.contrast_pair) {
        const cp = card.contrast_pair;
        answer.append(section("易混概念辨析（A ≠ B）", `${cp.left} ≠ ${cp.right}。区分：${cp.diff}`));
      }
      answer.append(section("依据", p.basis), section("怎么解释", p.point), section("答到哪里为止", p.limit, "limit"));
    } else {
      answer.append(section("回应思路", p.reply));
    }
    const weak = p.sources.map((key) => references[key]).filter((ref) =>
      ref && ["abstract_only", "partial", "sealed"].includes(ref.verification_status));
    if (weak.length) {
      const notes = [...new Set(weak.map((ref) => "[" + ref.citation_id + "] " + ref.verification_label))];
      answer.append(node("p", "warning", "档案登记为 " + notes.join("、") + "。答辩时请按自己实际核读的范围说明。"));
    }
    answer.append(sourcesFor(card));
    const related = node("div", "related");
    related.append(node("h3", "label", "关联练习"));
    for (const id of p.links) {
      const linked = byId.get(id);
      if (!linked) continue;
      const b = button(linked.practice.label + " ↗", "link", () => {
        navigate({ group: linked.practice.group, id }, "link");
      });
      b.title = linked.title;
      related.append(b);
    }
    answer.append(related);
    return answer;
  }
  async function rate(card, nextLevel) {
    const id = card.id;
    if (savingById.has(id)) return;
    savingById.add(id);
    message.textContent = "";
    const focusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusedLevel = focusedEl?.closest?.(".rrp-rating")?.dataset?.level || null;
    const activeSlot = pos.id === id ? main.querySelector(".rrp-ratings") : null;
    if (activeSlot) {
      activeSlot.querySelectorAll("button").forEach((btn) => { btn.disabled = true; });
    }
    const level = marks.get(id) === nextLevel ? "clear" : nextLevel;
    const previous = list("again");
    const before = previous.findIndex((c) => c.id === id);
    const elapsed = Math.min(600, Math.max(0, Math.round((Date.now() - started) / 1000)));
    try {
      await onRate(card, level, elapsed);
      if (destroyed) return;
      if (level === "clear") marks.delete(id);
      else marks.set(id, level);
      if (pos.id === id) started = Date.now();
      savingById.delete(id);
      if (pos.group === "again" && pos.id === id && level !== "again") {
        const batch = list("again");
        navigate({ group: "again", id: batch[before % batch.length]?.id }, "clear", "next");
      } else {
        paintMenu();
        paintProgress();
        paintChoices();
        if (pos.id === id) {
          const slot = main.querySelector(".rrp-ratings");
          const cur = current();
          if (slot && cur && cur.id === id) {
            const active = document.activeElement;
            const focusStillHere = !active || active === document.body || active === focusedEl || slot.contains(active);
            const nextRow = ratings(cur, level === "clear" ? null : level);
            slot.replaceWith(nextRow);
            if (focusedLevel && focusStillHere) {
              nextRow.querySelector('[data-level="' + focusedLevel + '"]')?.focus({ preventScroll: true });
            }
          }
        }
      }
    } catch (e) {
      savingById.delete(id);
      if (!destroyed) {
        if (pos.id === id) {
          const slot = main.querySelector(".rrp-ratings");
          if (slot) slot.querySelectorAll("button").forEach((btn) => { btn.disabled = false; });
        }
        message.textContent = e?.message || "自评未能保存，请重试。";
        message.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      }
    } finally {
      savingById.delete(id);
    }
  }
  function ratings(card, justSelected = null) {
    const row = node("div", "ratings");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "掌握程度，再点一次可取消");
    const isBusy = savingById.has(card.id);
    for (const [key, label] of LEVELS) {
      const selected = marks.get(card.id) === key;
      const b = button(label, "rating", () => rate(card, key), selected);
      b.dataset.level = key;
      b.disabled = isBusy;
      if (selected && justSelected === key) b.dataset.justSelected = "true";
      b.title = LEVEL_TITLES[key] + "，再点一次取消";
      row.append(b);
    }
    return row;
  }
  function render() {
    const motion = motionHint;
    motionHint = "none";
    resetTimer();
    paintMenu();
    paintProgress();
    paintChoices();
    main.replaceChildren();
    if (trail.length) {
      const back = node("div", "back");
      back.append(button("← 返回上题", "plain", () => navigate(trail.pop(), "keep", "prev")));
      if (trail.length > 1) {
        back.append(button("回到起点", "plain", () => navigate(trail[0], "clear", "prev")));
      }
      main.append(back);
    }
    const card = current();
    if (!card) {
      const empty = node("div", "empty");
      empty.append(node("h2", "question", "暂无需要再练的题"),
        node("p", "text", "在练习中点「要再练」，下次就能从这里开始。"),
        button("从六题开始", "primary", () => navigate({ group: "starter" })));
      main.append(empty);
      persist();
      return;
    }
    const p = card.practice;
    const batch = list(pos.group);
    const index = batch.findIndex((c) => c.id === card.id);
    const top = node("div", "top");
    const committeeTag = card.committee_member_name
      ? (card.committee_context === "pre_defense_simulation_7" ? " · 答辩前模拟 · " : " · 评委 ") + card.committee_member_name
      : "";
    const tierTag = card.epistemic_label && card.epistemic_tier !== "primary_verified"
      ? " · " + card.epistemic_label
      : "";
    const stepLabel = (pos.stage >= 2 ? "继续追问" : GROUP_LABELS[p.group]) + committeeTag + tierTag + " · " + p.topic;
    top.append(node("span", "eyebrow", stepLabel),
      node("span", "number", (index + 1) + " / " + batch.length));
    const body = node("article", "card");
    if (motion === "next" || motion === "prev" || motion === "fade") {
      body.dataset.enter = motion;
      body.addEventListener("animationend", () => { delete body.dataset.enter; }, { once: true });
    }
    body.append(top);
    if (p.pictures.length && pos.stage < 2) body.append(figure(p));
    const prompt = node("div", "prompt");
    if (motion === "stage" && pos.stage % 2 === 0) prompt.dataset.reveal = "true";
    const q = node("h2", "question", pos.stage >= 2 ? p.follow : card.title);
    q.tabIndex = -1;
    prompt.append(q);
    if (!(pos.stage % 2)) {
      prompt.append(node("p", "hint", pos.stage === 2 ? "先试着回应质疑，再核对思路。" :
        p.group === "picture" ? "先说看到的细节，再说它能证明什么。" : "先开口回答，再核对依据与边界。"));
    }
    body.append(prompt);
    const actions = node("div", "actions");
    const action = ["核对要点", "接受追问", "核对追问", "重答原题"][pos.stage];
    actions.append(button(action, "primary", changeStage));
    if (pos.stage % 2 === 0) {
      actions.append(button("练 30 秒", "clock", toggleTimer));
    } else {
      actions.append(button("再答一次", "plain", () => {
        pos = { ...pos, stage: pos.stage - 1 };
        motionHint = "stage";
        render();
        window.scrollTo(0, 0);
      }));
    }
    actions.append(button(pos.stage >= 2 ? "口述追问" : "口述本题", "voice", () => {
      resetTimer();
      onVoice(voiceTarget());
    }));
    if (pos.stage % 2 === 1) body.append(answerFor(card, motion === "stage"));
    body.append(actions);
    const bottom = node("div", "bottom");
    const prev = button("← 上一题", "plain", () => step(-1));
    const next = button("下一题 →", "plain", () => step(1));
    prev.disabled = next.disabled = batch.length < 2;
    bottom.append(prev, node("span", "muted", "自评 · 再点可取消"), next);
    body.append(bottom, ratings(card));
    main.append(body);
    persist();
  }

  function onKey(e) {
    if (document.querySelector('[role="dialog"]:not([aria-hidden="true"]), .sheet-bg.open') || dialog.open || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest?.("textarea, input, select, button, a, summary, [contenteditable], [role=dialog]")) return;
    if (e.target !== document.body && !root.contains(e.target)) return;
    if (!current()) return;
    if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.code === "Space") changeStage();
    else return;
    e.preventDefault();
  }
  let finger = null;
  let dragLock = null;
  let dragCard = null;
  function clearTouchDrag() {
    if (dragCard) {
      dragCard.classList.remove("rrp-dragging");
      dragCard.style.transform = "";
      dragCard = null;
    }
    finger = null;
    dragLock = null;
  }
  main.addEventListener("touchstart", (e) => {
    clearTouchDrag();
    if (e.touches.length !== 1 || list(pos.group).length < 2 || e.target.closest("button,a,input,summary,details")) return;
    const p = e.touches[0];
    if (p.clientX > 25 && window.innerWidth - p.clientX > 25) {
      finger = { x: p.clientX, y: p.clientY };
      dragCard = main.querySelector(".rrp-card");
    }
  }, { passive: true });
  main.addEventListener("touchmove", (e) => {
    if (!finger || !dragCard || e.touches.length !== 1) return;
    const p = e.touches[0];
    const dx = p.clientX - finger.x;
    const dy = p.clientY - finger.y;
    if (dragLock === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        dragLock = "y";
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        dragLock = "x";
        delete dragCard.dataset.enter;
        if (!prefersReducedMotion()) dragCard.classList.add("rrp-dragging");
      }
    }
    if (dragLock === "x" && !prefersReducedMotion()) {
      dragCard.style.transform = "translate3d(" + dx.toFixed(1) + "px, 0, 0)";
    }
  }, { passive: true });
  main.addEventListener("touchend", (e) => {
    if (!finger) return;
    const p = e.changedTouches[0];
    const dx = p.clientX - finger.x;
    const dy = p.clientY - finger.y;
    const locked = dragLock;
    clearTouchDrag();
    if (locked !== "y" && Math.abs(dx) > 72 && Math.abs(dy) < Math.abs(dx) * 0.65) {
      step(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
  main.addEventListener("touchcancel", clearTouchDrag, { passive: true });
  document.addEventListener("keydown", onKey);
  render();
  return {
    voiceTarget,
    resetTimer,
    destroy() {
      destroyed = true;
      clearTouchDrag();
      resetTimer();
      document.removeEventListener("keydown", onKey);
      if (dialog.open) dialog.close();
      root.remove();
    },
  };
}
