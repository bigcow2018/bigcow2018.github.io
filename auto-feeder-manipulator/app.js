/* 《自动上下料装置与工业机械手》静态互动课程引擎 */
(function () {
  "use strict";

  const STORAGE_KEY = "auto_feeder_manipulator_v1_state";
  let indexData = null;
  const pageCache = new Map();
  let activeCharts = [];
  let currentPageId = null;
  let currentFilter = "all";
  let searchQuery = "";
  let state = loadState();

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          completed: Array.isArray(parsed.completed) ? parsed.completed : [],
          lastPage: typeof parsed.lastPage === "string" ? parsed.lastPage : null,
          quizScores: parsed.quizScores && typeof parsed.quizScores === "object" ? parsed.quizScores : {}
        };
      }
    } catch (_) {}
    return { completed: [], lastPage: null, quizScores: {} };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function isDone(pid) {
    return state.completed.includes(pid);
  }

  function toggleDone(pid, forceVal) {
    const idx = state.completed.indexOf(pid);
    const shouldBeDone = typeof forceVal === "boolean" ? forceVal : idx === -1;
    if (shouldBeDone && idx === -1) state.completed.push(pid);
    if (!shouldBeDone && idx !== -1) state.completed.splice(idx, 1);
    saveState();
    updateProgressUI();
    renderToc();
    const btn = document.getElementById("page-done-btn");
    if (btn && currentPageId === pid) {
      btn.classList.toggle("is-done", shouldBeDone);
      btn.textContent = shouldBeDone ? "✓ 已学完本节" : "○ 标记本节已学";
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* Math-safe Markdown renderer: protect code & LaTeX before marked parses */
  function renderMd(raw) {
    if (!raw) return "";
    let text = String(raw);
    const tokens = [];
    const stash = (html) => {
      const key = "ZZMATHTOKEN" + tokens.length + "ZZ";
      tokens.push(html);
      return key;
    };

    // 1. Protect fenced code blocks (triple backticks)
    text = text.replace(/\x60\x60\x60([a-zA-Z0-9_-]*)\n([\s\S]*?)\x60\x60\x60/g, (m, lang, code) => {
      return stash('<pre><code class="lang-' + escapeHtml(lang) + '">' + escapeHtml(code.replace(/\n$/, "")) + "</code></pre>");
    });
    // 2. Protect inline code
    text = text.replace(/\x60([^\x60\n]+)\x60/g, (m, code) => {
      return stash("<code>" + escapeHtml(code) + "</code>");
    });

    const renderKatex = (expr, displayMode) => {
      if (typeof window.katex !== "undefined") {
        try {
          return window.katex.renderToString(expr.trim(), {
            displayMode,
            throwOnError: false,
            strict: "ignore"
          });
        } catch (_) {}
      }
      return escapeHtml(expr);
    };

    // 3. Display math: $$...$$ and \[...\]
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => stash('<div class="katex-display">' + renderKatex(expr, true) + "</div>"));
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => stash('<div class="katex-display">' + renderKatex(expr, true) + "</div>"));

    // 4. Inline math: \(...\) and $...$
    text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_, expr) => stash(renderKatex(expr, false)));
    text = text.replace(/(?<!\\)\$([^\$\n]+?)(?<!\\)\$/g, (m, expr) => {
      if (/^\d[\d,.\s]*$/.test(expr.trim())) return m;
      return stash(renderKatex(expr, false));
    });

    let html = typeof window.marked !== "undefined"
      ? window.marked.parse(text, { gfm: true, breaks: false })
      : "<p>" + escapeHtml(text).replace(/\n/g, "<br>") + "</p>";

    // Restore stashed tokens
    html = html.replace(/ZZMATHTOKEN(\d+)ZZ/g, (_, idx) => tokens[Number(idx)] ?? "");

    // Wrap tables for horizontal scrolling
    html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");
    return html;
  }

  function updateProgressUI() {
    if (!indexData) return;
    const total = indexData.pages.length;
    const done = state.completed.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const topText = document.getElementById("top-progress-text");
    const topFill = document.getElementById("top-progress-fill");
    const sidePct = document.getElementById("side-progress-pct");
    const sideFill = document.getElementById("side-progress-fill");
    if (topText) topText.textContent = done + " / " + total;
    if (topFill) topFill.style.width = pct + "%";
    if (sidePct) sidePct.textContent = pct + "% (" + done + "/" + total + ")";
    if (sideFill) sideFill.style.width = pct + "%";
  }

  /* Sidebar TOC */
  const openGroups = new Set(["ch-0", "ch-1", "ch-2", "ch-3"]);

  function pageMatchesFilter(pMeta) {
    if (currentFilter === "video" && !pMeta.hasVideo) return false;
    if (currentFilter === "interactive" && !pMeta.hasInteractive) return false;
    if (currentFilter === "todo" && isDone(pMeta.id)) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const hay = (pMeta.title + " " + pMeta.summary + " " + (pMeta.headings || []).join(" ")).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderToc() {
    if (!indexData) return;
    const tree = document.getElementById("toc-tree");
    const metaById = new Map(indexData.pages.map((p) => [p.id, p]));
    const filtering = Boolean(searchQuery || currentFilter !== "all");

    const parts = [];
    let matchedCount = 0;

    for (const grp of indexData.groups) {
      const visiblePages = grp.pages.filter((gp) => pageMatchesFilter(metaById.get(gp.id)));
      if (visiblePages.length === 0) continue;
      matchedCount += visiblePages.length;

      const isOpen = filtering || openGroups.has(grp.id);
      const doneInGroup = grp.pages.filter((gp) => isDone(gp.id)).length;

      parts.push(
        '<div class="toc-group' + (isOpen ? " open" : "") + '" data-group="' + escapeHtml(grp.id) + '">' +
          '<button class="toc-group-btn" type="button" data-toggle-group="' + escapeHtml(grp.id) + '">' +
            '<span class="toc-group-left">' +
              '<span class="toc-caret">▶</span>' +
              '<span class="toc-group-title">' + escapeHtml(grp.title) + "</span>" +
            "</span>" +
            '<span class="toc-group-count mono">' + doneInGroup + "/" + grp.pages.length + "</span>" +
          "</button>" +
          '<div class="toc-items">' +
            visiblePages.map((gp) => {
              const active = gp.id === currentPageId ? " active" : "";
              const done = isDone(gp.id) ? " done" : "";
              const badges =
                (gp.hasVideo ? '<span title="含Manim动画">🎬</span>' : "") +
                (gp.hasInteractive ? '<span title="含交互仿真">⚙</span>' : "");
              return (
                '<a class="toc-item' + active + done + '" href="#page/' + escapeHtml(gp.id) + '" data-pid="' + escapeHtml(gp.id) + '">' +
                  '<span class="toc-check" aria-hidden="true">✓</span>' +
                  '<span class="toc-item-title">' + escapeHtml(gp.title) + "</span>" +
                  (badges ? '<span class="toc-badges">' + badges + "</span>" : "") +
                "</a>"
              );
            }).join("") +
          "</div>" +
        "</div>"
      );
    }

    tree.innerHTML = matchedCount
      ? parts.join("")
      : '<div class="toc-empty mono">未找到匹配的章节，请尝试其他关键词。</div>';
  }

  /* Modal helpers */
  function openModal(title, contentEl) {
    const modal = document.getElementById("modal");
    const mTitle = document.getElementById("modal-title");
    const mBody = document.getElementById("modal-body");
    mTitle.textContent = title;
    mBody.innerHTML = "";
    mBody.appendChild(contentEl);
    modal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal() {
    const modal = document.getElementById("modal");
    const mBody = document.getElementById("modal-body");
    modal.hidden = true;
    mBody.innerHTML = "";
    document.body.style.overflow = "";
  }

  /* Block Renderers */
  function bridgeHtml(payload) {
    if (!payload || !payload.bridge_text) return "";
    return '<p class="bridge-note">' + escapeHtml(payload.bridge_text) + "</p>";
  }

  function renderSectionBlock(blk) {
    const p = blk.payload || {};
    let html = bridgeHtml(p) + '<section class="block-card">';
    if (p.intro) {
      html += '<div class="section-intro md-body">' + renderMd(p.intro) + "</div>";
    }
    for (const sub of p.subsections || []) {
      const body = sub.body || "";
      const hasHeading = /^#{1,4}\s/m.test(body.trim());
      html += '<div class="subsection md-body">';
      if (!hasHeading && sub.heading) {
        html += "<h3>" + escapeHtml(sub.heading) + "</h3>";
      }
      html += renderMd(body) + "</div>";
    }
    if (p.key_takeaway) {
      html +=
        '<div class="takeaway-box">' +
          '<div class="takeaway-label mono">KEY TAKEAWAY · 本节核心结论</div>' +
          '<div class="md-body">' + renderMd(p.key_takeaway) + "</div>" +
        "</div>";
    }
    html += "</section>";
    return html;
  }

  function renderTextBlock(blk) {
    const p = blk.payload || {};
    const body = p.body || p.content || "";
    return bridgeHtml(p) + '<section class="block-card md-body">' + renderMd(body) + "</section>";
  }

  function renderCalloutBlock(blk) {
    const p = blk.payload || {};
    const variant = p.variant || "key_idea";
    const icons = {
      key_idea: "◆",
      common_pitfall: "▲",
      warning: "▲",
      tip: "●",
      insight: "✦"
    };
    const defaultLabels = {
      key_idea: "核心要点",
      common_pitfall: "常见误区",
      warning: "注意事项",
      tip: "工程提示",
      insight: "设计洞察"
    };
    const label = p.label || defaultLabels[variant] || "提示";
    return (
      bridgeHtml(p) +
      '<aside class="callout-card variant-' + escapeHtml(variant) + '">' +
        '<div class="callout-label"><span>' + (icons[variant] || "◆") + "</span><span>" + escapeHtml(label) + "</span></div>" +
        '<div class="md-body">' + renderMd(p.body || "") + "</div>" +
      "</aside>"
    );
  }

  function renderFigureBlock(blk, idx) {
    const p = blk.payload || {};
    const rt = p.render_type || "svg";
    const codeStr = (p.code && p.code.content) ? String(p.code.content) : "";
    const tagMap = { svg: "工程图解 · SVG", mermaid: "结构关系图 · MERMAID", chartjs: "数据曲线 · CHART" };

    let stage = "";
    let actions = "";
    if (rt === "svg") {
      stage = '<div class="figure-stage svg-stage" data-svg-idx="' + idx + '">' + codeStr + "</div>";
      actions = '<button class="action-btn mono" type="button" data-zoom-svg="' + idx + '">放大查看</button>';
    } else if (rt === "mermaid") {
      stage = '<div class="figure-stage mermaid-host" data-mermaid-idx="' + idx + '"><pre class="mermaid-src">' + escapeHtml(codeStr) + "</pre></div>";
    } else if (rt === "chartjs") {
      stage = '<div class="figure-stage"><div class="chart-box"><canvas data-chart-idx="' + idx + '"></canvas></div></div>';
    } else {
      stage = '<div class="figure-stage"><pre>' + escapeHtml(codeStr) + "</pre></div>";
    }

    return (
      bridgeHtml(p) +
      '<figure class="block-card" style="margin:0">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">' + (tagMap[rt] || "图示") + "</span>" +
          actions +
        "</div>" +
        stage +
        (p.description ? '<figcaption class="figure-caption">' + escapeHtml(p.description) + "</figcaption>" : "") +
      "</figure>"
    );
  }

  function renderInteractiveBlock(blk, idx) {
    const p = blk.payload || {};
    return (
      bridgeHtml(p) +
      '<section class="block-card interactive-block" data-interactive-idx="' + idx + '">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">交互式工程仿真 · INTERACTIVE</span>' +
          '<div style="display:flex;gap:6px">' +
            '<button class="action-btn mono" type="button" data-toggle-tall="' + idx + '">加高视图</button>' +
            '<button class="action-btn mono" type="button" data-fullscreen-interactive="' + idx + '">全屏仿真</button>' +
          "</div>" +
        "</div>" +
        (p.description ? '<p class="interactive-desc">' + escapeHtml(p.description) + "</p>" : "") +
        '<div class="interactive-frame-wrap">' +
          '<iframe class="interactive-iframe" data-iframe-idx="' + idx + '" sandbox="allow-scripts" loading="lazy" title="交互式工程仿真"></iframe>' +
        "</div>" +
      "</section>"
    );
  }

  function renderAnimationBlock(blk) {
    const p = blk.payload || {};
    const url = p.video_url || (p.artifacts && p.artifacts[0] && p.artifacts[0].url) || "";
    const kps = Array.isArray(p.key_points) ? p.key_points : [];
    return (
      bridgeHtml(p) +
      '<section class="block-card">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">Manim 机理动画 · VIDEO</span>' +
          '<a class="action-btn mono" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">新窗口播放</a>' +
        "</div>" +
        '<div class="video-stage">' +
          '<video controls preload="metadata" playsinline src="' + escapeHtml(url) + '">您的浏览器不支持 HTML5 视频播放。</video>' +
        "</div>" +
        (p.description ? '<p class="figure-caption">' + escapeHtml(p.description) + "</p>" : "") +
        (kps.length
          ? '<div class="video-keypoints"><strong class="mono">动画讲解要点</strong><ul>' +
            kps.map((k) => "<li>" + escapeHtml(k) + "</li>").join("") +
            "</ul></div>"
          : "") +
      "</section>"
    );
  }

  function renderFlashCardsBlock(blk, idx) {
    const p = blk.payload || {};
    const cards = Array.isArray(p.cards) ? p.cards : [];
    if (!cards.length) return "";
    return (
      bridgeHtml(p) +
      '<section class="block-card flashcard-deck" data-fc-idx="' + idx + '">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">概念闪卡 · FLASH CARDS</span>' +
          '<span class="mono" style="font-size:12px;color:var(--ink-soft)" data-fc-counter>1 / ' + cards.length + "</span>" +
        "</div>" +
        '<div class="fc-stage" data-fc-stage tabindex="0" role="button" aria-label="点击翻转闪卡">' +
          '<span class="fc-face-tag mono" data-fc-face>正面 · 点击翻转</span>' +
          '<div class="fc-content md-body" data-fc-body></div>' +
          '<div class="fc-hint" data-fc-hint hidden></div>' +
        "</div>" +
        '<div class="fc-controls">' +
          '<div class="fc-nav">' +
            '<button class="action-btn mono" type="button" data-fc-prev>← 上一张</button>' +
            '<button class="action-btn primary mono" type="button" data-fc-flip>翻转卡片</button>' +
            '<button class="action-btn mono" type="button" data-fc-next>下一张 →</button>' +
          "</div>" +
          '<div class="fc-nav">' +
            '<button class="action-btn mono" type="button" data-fc-hint-btn>查看提示</button>' +
          "</div>" +
        "</div>" +
      "</section>"
    );
  }

  function renderQuizBlock(blk, idx) {
    const p = blk.payload || {};
    const qs = Array.isArray(p.questions) ? p.questions : [];
    if (!qs.length) return "";
    const typeLabel = {
      choice: "单选题",
      concept: "判断题",
      fill_in_blank: "填空题",
      short_answer: "简答题",
      written: "综合分析",
      coding: "编程计算"
    };
    const diffLabel = { easy: "基础", medium: "中等", hard: "进阶" };

    const itemsHtml = qs.map((q, qi) => {
      const qt = q.question_type || "choice";
      let inputArea = "";
      if (qt === "choice" && q.options && typeof q.options === "object") {
        inputArea = '<div class="quiz-options">' +
          Object.entries(q.options).map(([k, v]) =>
            '<button class="quiz-opt" type="button" data-q-choice="' + escapeHtml(k) + '">' +
              '<span class="quiz-opt-key mono">' + escapeHtml(k) + ".</span>" +
              '<span class="md-body">' + renderMd(v) + "</span>" +
            "</button>"
          ).join("") +
          "</div>";
      } else if (qt === "concept") {
        inputArea =
          '<div class="quiz-tf-row">' +
            '<button class="quiz-opt" type="button" data-q-choice="true">✓ 正确</button>' +
            '<button class="quiz-opt" type="button" data-q-choice="false">✕ 错误</button>' +
          "</div>";
      } else if (qt === "fill_in_blank") {
        inputArea =
          '<input class="quiz-input" type="text" placeholder="请输入你的答案…" data-q-input>' +
          '<div class="quiz-q-actions"><button class="action-btn primary mono" type="button" data-q-check>提交核对</button></div>';
      } else {
        const cls = qt === "coding" ? "quiz-textarea code-input" : "quiz-textarea";
        const ph = qt === "coding" ? "在此编写 Python 计算思路或代码（可选）…" : "在此写下你的解答要点（可选）…";
        inputArea =
          '<textarea class="' + cls + '" placeholder="' + ph + '" data-q-input></textarea>' +
          '<div class="quiz-q-actions"><button class="action-btn primary mono" type="button" data-q-check>核对参考答案</button></div>';
      }

      return (
        '<div class="quiz-item" data-qi="' + qi + '" data-qtype="' + escapeHtml(qt) + '">' +
          '<div class="quiz-q-head mono">' +
            '<span class="q-badge">Q' + (qi + 1) + "</span>" +
            '<span class="q-badge">' + (typeLabel[qt] || qt) + "</span>" +
            (q.difficulty ? '<span class="q-badge">' + (diffLabel[q.difficulty] || q.difficulty) + "</span>" : "") +
          "</div>" +
          '<div class="quiz-prompt md-body">' + renderMd(q.question || "") + "</div>" +
          inputArea +
          '<div class="quiz-feedback" data-q-fb hidden></div>' +
        "</div>"
      );
    }).join("");

    return (
      bridgeHtml(p) +
      '<section class="block-card quiz-block" data-quiz-idx="' + idx + '">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">随堂互动测验 · QUIZ (' + qs.length + " 题)</span>" +
          '<span class="mono" style="font-size:12px;color:var(--ink-soft)" data-quiz-score>尚未作答</span>' +
        "</div>" +
        itemsHtml +
        '<div class="quiz-footer">' +
          '<span class="mono" style="font-size:12.5px;color:var(--ink-soft)" data-quiz-summary>选择选项或提交填空/解答后可查看详细解析</span>' +
          '<button class="action-btn mono" type="button" data-quiz-reset>重置本组测验</button>' +
        "</div>" +
      "</section>"
    );
  }

  function renderCodeBlock(blk, idx) {
    const p = blk.payload || {};
    const lang = (p.language || "python").toUpperCase();
    return (
      bridgeHtml(p) +
      '<section class="block-card">' +
        '<div class="block-head">' +
          '<span class="block-tag mono">工程计算代码 · ' + escapeHtml(lang) + "</span>" +
          '<button class="action-btn mono" type="button" data-copy-code="' + idx + '">复制代码</button>' +
        "</div>" +
        '<pre class="code-pre"><code data-code-idx="' + idx + '">' + escapeHtml(p.code || "") + "</code></pre>" +
        (p.explanation ? '<div class="code-explain md-body">' + renderMd(p.explanation) + "</div>" : "") +
      "</section>"
    );
  }

  function renderTimelineBlock(blk) {
    const p = blk.payload || {};
    const events = Array.isArray(p.events) ? p.events : [];
    return (
      bridgeHtml(p) +
      '<section class="block-card">' +
        '<div class="block-head"><span class="block-tag mono">工程设计流程 · TIMELINE</span></div>' +
        '<div class="timeline-list">' +
          events.map((ev) =>
            '<div class="timeline-step">' +
              (ev.date ? '<div class="timeline-date mono">' + escapeHtml(ev.date) + "</div>" : "") +
              (ev.title ? '<div class="timeline-title">' + escapeHtml(ev.title) + "</div>" : "") +
              '<div class="md-body">' + renderMd(ev.description || "") + "</div>" +
            "</div>"
          ).join("") +
        "</div>" +
      "</section>"
    );
  }

  function renderConceptGraphBlock(blk, idx) {
    const p = blk.payload || {};
    const codeStr = (p.code && p.code.content) ? String(p.code.content) : "";
    let dirHtml = "";
    if (indexData && indexData.groups) {
      dirHtml = '<div class="overview-grid">' +
        indexData.groups.filter((g) => g.num >= 0).map((g) =>
          '<div class="overview-ch-card">' +
            "<h4>" + escapeHtml(g.title) + "</h4>" +
            "<ul>" +
              g.pages.map((gp) =>
                '<li><a href="#page/' + escapeHtml(gp.id) + '">' + escapeHtml(gp.title) +
                (gp.hasVideo ? " 🎬" : "") + "</a></li>"
              ).join("") +
            "</ul>" +
          "</div>"
        ).join("") +
        "</div>";
    }
    return (
      '<section class="block-card">' +
        '<div class="block-head"><span class="block-tag mono">全书知识脉络图 · CONCEPT GRAPH</span></div>' +
        (codeStr ? '<div class="figure-stage mermaid-host" data-mermaid-idx="' + idx + '"><pre class="mermaid-src">' + escapeHtml(codeStr) + "</pre></div>" : "") +
        dirHtml +
      "</section>"
    );
  }

  function renderBlock(blk, idx) {
    switch (blk.type) {
      case "section": return renderSectionBlock(blk);
      case "text": return renderTextBlock(blk);
      case "callout": return renderCalloutBlock(blk);
      case "figure": return renderFigureBlock(blk, idx);
      case "interactive": return renderInteractiveBlock(blk, idx);
      case "animation": return renderAnimationBlock(blk);
      case "flash_cards": return renderFlashCardsBlock(blk, idx);
      case "quiz": return renderQuizBlock(blk, idx);
      case "code": return renderCodeBlock(blk, idx);
      case "timeline": return renderTimelineBlock(blk);
      case "concept_graph": return renderConceptGraphBlock(blk, idx);
      default:
        return '<section class="block-card"><pre>' + escapeHtml(JSON.stringify(blk.payload, null, 2)) + "</pre></section>";
    }
  }

  /* Hydrate interactive elements after DOM insertion */
  async function hydratePage(page) {
    for (const ch of activeCharts) {
      try { ch.destroy(); } catch (_) {}
    }
    activeCharts = [];

    const container = document.getElementById("page-container");

    // 1. Hydrate interactive iframes
    container.querySelectorAll("iframe[data-iframe-idx]").forEach((iframe) => {
      const idx = Number(iframe.dataset.iframeIdx);
      const blk = page.blocks[idx];
      const html = blk && blk.payload && blk.payload.code && blk.payload.code.content;
      if (html) iframe.srcdoc = html;
    });

    container.querySelectorAll("button[data-toggle-tall]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = btn.dataset.toggleTall;
        const iframe = container.querySelector('iframe[data-iframe-idx="' + idx + '"]');
        if (!iframe) return;
        const tall = iframe.classList.toggle("tall");
        btn.textContent = tall ? "恢复高度" : "加高视图";
      });
    });

    container.querySelectorAll("button[data-fullscreen-interactive]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.fullscreenInteractive);
        const blk = page.blocks[idx];
        const html = blk && blk.payload && blk.payload.code && blk.payload.code.content;
        if (!html) return;
        const f = document.createElement("iframe");
        f.setAttribute("sandbox", "allow-scripts");
        f.srcdoc = html;
        openModal(page.title + " · 全屏交互仿真", f);
      });
    });

    // 2. Hydrate SVG zoom
    container.querySelectorAll("button[data-zoom-svg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = btn.dataset.zoomSvg;
        const stage = container.querySelector('.svg-stage[data-svg-idx="' + idx + '"]');
        if (!stage) return;
        const clone = document.createElement("div");
        clone.innerHTML = stage.innerHTML;
        openModal(page.title + " · 图解放大", clone);
      });
    });

    // 3. Hydrate copy code
    container.querySelectorAll("button[data-copy-code]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = btn.dataset.copyCode;
        const codeEl = container.querySelector('code[data-code-idx="' + idx + '"]');
        if (!codeEl) return;
        try {
          await navigator.clipboard.writeText(codeEl.textContent || "");
          btn.textContent = "✓ 已复制";
          setTimeout(() => { btn.textContent = "复制代码"; }, 1600);
        } catch (_) {
          btn.textContent = "复制失败";
        }
      });
    });

    // 4. Hydrate Chart.js figures
    if (typeof window.Chart !== "undefined") {
      container.querySelectorAll("canvas[data-chart-idx]").forEach((canvas) => {
        const idx = Number(canvas.dataset.chartIdx);
        const blk = page.blocks[idx];
        let raw = (blk && blk.payload && blk.payload.code && blk.payload.code.content) || "";
        raw = raw.trim().replace(/^\x60\x60\x60[a-zA-Z]*\s*/, "").replace(/\s*\x60\x60\x60$/, "");
        try {
          const cfg = JSON.parse(raw);
          cfg.options = cfg.options || {};
          cfg.options.responsive = true;
          cfg.options.maintainAspectRatio = false;
          activeCharts.push(new window.Chart(canvas.getContext("2d"), cfg));
        } catch (err) {
          canvas.parentElement.innerHTML = '<pre style="text-align:left;font-size:12px">' + escapeHtml(raw) + "</pre>";
        }
      });
    }

    // 5. Hydrate Mermaid diagrams
    if (typeof window.mermaid !== "undefined") {
      const hosts = container.querySelectorAll(".mermaid-host");
      for (let i = 0; i < hosts.length; i++) {
        const host = hosts[i];
        const srcEl = host.querySelector(".mermaid-src");
        if (!srcEl) continue;
        const def = srcEl.textContent || "";
        try {
          const uid = "mmd_" + Date.now() + "_" + i;
          const rendered = await window.mermaid.render(uid, def);
          host.innerHTML = rendered.svg;
        } catch (_) {}
      }
    }

    // 6. Hydrate Flash Cards
    container.querySelectorAll(".flashcard-deck").forEach((deckEl) => {
      const idx = Number(deckEl.dataset.fcIdx);
      const cards = (page.blocks[idx] && page.blocks[idx].payload && page.blocks[idx].payload.cards) || [];
      if (!cards.length) return;
      let cur = 0;
      let flipped = false;
      let showHint = false;

      const stage = deckEl.querySelector("[data-fc-stage]");
      const faceTag = deckEl.querySelector("[data-fc-face]");
      const bodyEl = deckEl.querySelector("[data-fc-body]");
      const hintEl = deckEl.querySelector("[data-fc-hint]");
      const counterEl = deckEl.querySelector("[data-fc-counter]");
      const hintBtn = deckEl.querySelector("[data-fc-hint-btn]");

      const paint = () => {
        const c = cards[cur];
        counterEl.textContent = (cur + 1) + " / " + cards.length;
        stage.classList.toggle("flipped", flipped);
        faceTag.textContent = flipped ? "背面答案 · 点击翻回" : "正面问题 · 点击翻转";
        bodyEl.innerHTML = renderMd(flipped ? c.back : c.front);
        if (c.hint) {
          hintBtn.hidden = false;
          hintEl.hidden = !showHint;
          hintEl.innerHTML = "<strong>提示：</strong>" + renderMd(c.hint);
          hintBtn.textContent = showHint ? "隐藏提示" : "查看提示";
        } else {
          hintBtn.hidden = true;
          hintEl.hidden = true;
        }
      };

      const doFlip = () => { flipped = !flipped; paint(); };
      stage.addEventListener("click", doFlip);
      stage.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); doFlip(); }
      });
      deckEl.querySelector("[data-fc-flip]").addEventListener("click", doFlip);
      deckEl.querySelector("[data-fc-prev]").addEventListener("click", () => {
        cur = (cur - 1 + cards.length) % cards.length;
        flipped = false;
        showHint = false;
        paint();
      });
      deckEl.querySelector("[data-fc-next]").addEventListener("click", () => {
        cur = (cur + 1) % cards.length;
        flipped = false;
        showHint = false;
        paint();
      });
      hintBtn.addEventListener("click", () => { showHint = !showHint; paint(); });
      paint();
    });

    // 7. Hydrate Quizzes
    container.querySelectorAll(".quiz-block").forEach((qBlock) => {
      const idx = Number(qBlock.dataset.quizIdx);
      const qs = (page.blocks[idx] && page.blocks[idx].payload && page.blocks[idx].payload.questions) || [];
      const scoreEl = qBlock.querySelector("[data-quiz-score]");
      const summaryEl = qBlock.querySelector("[data-quiz-summary]");
      const results = new Array(qs.length).fill(null);

      const updateScore = () => {
        const answered = results.filter((r) => r !== null).length;
        const correct = results.filter((r) => r === true).length;
        if (answered === 0) {
          scoreEl.textContent = "尚未作答";
          summaryEl.textContent = "选择选项或提交填空/解答后可查看详细解析";
        } else {
          scoreEl.textContent = "已答 " + answered + "/" + qs.length + " · 正确 " + correct;
          summaryEl.textContent = answered === qs.length
            ? "本组测验已完成（正确 " + correct + " / " + qs.length + " 题）"
            : "继续作答剩余题目以完成本组自测";
          state.quizScores[page.id] = { answered, correct, total: qs.length };
          saveState();
        }
      };

      const norm = (s) => String(s || "").trim().toLowerCase().replace(/[\s，。、；;,.（）()]/g, "");

      qBlock.querySelectorAll(".quiz-item").forEach((itemEl) => {
        const qi = Number(itemEl.dataset.qi);
        const q = qs[qi];
        const qt = q.question_type || "choice";
        const fbEl = itemEl.querySelector("[data-q-fb]");

        if (qt === "choice" || qt === "concept") {
          const opts = itemEl.querySelectorAll("[data-q-choice]");
          opts.forEach((btn) => {
            btn.addEventListener("click", () => {
              const picked = btn.dataset.qChoice;
              const expected = String(q.correct_answer ?? "").trim().toLowerCase();
              const isRight = picked.toLowerCase() === expected;
              results[qi] = isRight;
              opts.forEach((o) => {
                o.classList.remove("selected", "correct", "wrong");
                const val = o.dataset.qChoice.toLowerCase();
                if (val === expected) o.classList.add("correct");
                else if (o === btn && !isRight) o.classList.add("wrong");
              });
              fbEl.hidden = false;
              fbEl.className = "quiz-feedback " + (isRight ? "is-ok" : "is-err");
              const ansDisp = qt === "concept" ? (expected === "true" ? "正确" : "错误") : q.correct_answer;
              fbEl.innerHTML =
                "<strong>" + (isRight ? "✓ 回答正确" : "✕ 回答有误，正确答案：" + escapeHtml(ansDisp)) + "</strong>" +
                (q.explanation ? '<div class="md-body" style="margin-top:6px">' + renderMd(q.explanation) + "</div>" : "");
              updateScore();
            });
          });
        } else {
          const checkBtn = itemEl.querySelector("[data-q-check]");
          const inputEl = itemEl.querySelector("[data-q-input]");
          if (checkBtn) {
            checkBtn.addEventListener("click", () => {
              const userVal = inputEl ? inputEl.value : "";
              fbEl.hidden = false;
              if (qt === "fill_in_blank") {
                const isRight = norm(userVal) && norm(userVal) === norm(q.correct_answer);
                results[qi] = Boolean(isRight);
                fbEl.className = "quiz-feedback " + (isRight ? "is-ok" : "is-info");
                fbEl.innerHTML =
                  "<strong>" + (isRight ? "✓ 完全匹配" : "参考答案：") + "</strong>" +
                  '<div class="md-body" style="margin-top:4px">' + renderMd(q.correct_answer || "") + "</div>" +
                  (q.explanation ? '<div class="md-body" style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)"><strong>解析：</strong>' + renderMd(q.explanation) + "</div>" : "");
              } else {
                results[qi] = true;
                fbEl.className = "quiz-feedback is-info";
                fbEl.innerHTML =
                  "<strong>参考解答：</strong>" +
                  '<div class="md-body" style="margin-top:6px">' + renderMd(q.correct_answer || "") + "</div>" +
                  (q.explanation ? '<div class="md-body" style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)"><strong>要点解析：</strong>' + renderMd(q.explanation) + "</div>" : "");
              }
              updateScore();
            });
          }
        }
      });

      qBlock.querySelector("[data-quiz-reset]").addEventListener("click", () => {
        results.fill(null);
        qBlock.querySelectorAll(".quiz-opt").forEach((o) => o.classList.remove("selected", "correct", "wrong"));
        qBlock.querySelectorAll("[data-q-input]").forEach((i) => { i.value = ""; });
        qBlock.querySelectorAll("[data-q-fb]").forEach((f) => { f.hidden = true; f.innerHTML = ""; });
        updateScore();
      });
    });
  }

  /* Page Loading & Routing */
  async function fetchPage(pid) {
    if (pageCache.has(pid)) return pageCache.get(pid);
    const res = await fetch("data/pages/" + encodeURIComponent(pid) + ".json?v=20261220fig");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    pageCache.set(pid, data);
    return data;
  }

  async function loadPage(pid) {
    if (!indexData) return;
    const flat = indexData.pages;
    const pageIdx = flat.findIndex((p) => p.id === pid);
    const safeMeta = pageIdx >= 0 ? flat[pageIdx] : flat[0];
    const safeIdx = pageIdx >= 0 ? pageIdx : 0;

    currentPageId = safeMeta.id;
    openGroups.add(safeMeta.groupId);
    state.lastPage = safeMeta.id;
    saveState();
    renderToc();
    closeMobileSidebar();

    const container = document.getElementById("page-container");
    container.innerHTML = '<div class="loading-card"><div class="spinner"></div><p class="mono">正在加载「' + escapeHtml(safeMeta.title) + '」…</p></div>';

    try {
      const page = await fetchPage(safeMeta.id);
      document.title = page.title + " · 自动上下料与机械手互动课";

      const prevMeta = safeIdx > 0 ? flat[safeIdx - 1] : null;
      const nextMeta = safeIdx < flat.length - 1 ? flat[safeIdx + 1] : null;
      const doneNow = isDone(page.id);

      let statsStrip = "";
      if (page.order === 0 && indexData.book && indexData.book.stats) {
        const s = indexData.book.stats;
        statsStrip =
          '<div class="stats-strip mono">' +
            '<span class="stat-chip"><strong>10</strong>个实验 / <strong>' + indexData.pages.length + '</strong>页</span>' +
            '<span class="stat-chip"><strong>' + s.figures + "</strong>工程图解</span>" +
            '<span class="stat-chip"><strong>' + s.interactives + "</strong>交互仿真</span>" +
            '<span class="stat-chip"><strong>' + s.questions + "</strong>测验题</span>" +
            '<span class="stat-chip"><strong>' + s.flashCards + "</strong>闪卡</span>" +
            '<span class="stat-chip"><strong>' + s.videos + "</strong>Manim动画</span>" +
          "</div>";
      }

      const headerHtml =
        '<header class="page-header">' +
          '<div class="page-header-top">' +
            '<div class="page-kicker mono">' +
              '<span class="pill">' + escapeHtml(page.chapterTitle) + "</span>" +
              "<span>PAGE " + String(page.order + 1).padStart(3, "0") + " / " + flat.length + "</span>" +
            "</div>" +
            '<button id="page-done-btn" class="done-btn mono' + (doneNow ? " is-done" : "") + '" type="button">' +
              (doneNow ? "✓ 已学完本节" : "○ 标记本节已学") +
            "</button>" +
          "</div>" +
          '<h1 class="page-title">' + escapeHtml(page.title) + "</h1>" +
          (page.summary ? '<p class="page-summary">' + escapeHtml(page.summary) + "</p>" : "") +
          (page.objectives && page.objectives.length
            ? '<div class="objectives-box"><strong class="mono">LEARNING OBJECTIVES · 本节学习目标</strong><ul>' +
              page.objectives.map((o) => "<li>" + escapeHtml(o) + "</li>").join("") +
              "</ul></div>"
            : "") +
          statsStrip +
        "</header>";

      const blocksHtml = (page.blocks || []).map((b, i) =>
        '<div class="block-wrap">' + renderBlock(b, i) + "</div>"
      ).join("");

      const navHtml =
        '<nav class="page-nav" aria-label="章节翻页">' +
          (prevMeta
            ? '<a class="page-nav-btn prev" href="#page/' + escapeHtml(prevMeta.id) + '">' +
                '<span class="page-nav-dir mono">← 上一节</span>' +
                '<span class="page-nav-title">' + escapeHtml(prevMeta.title) + "</span>" +
              "</a>"
            : '<span class="page-nav-spacer"></span>') +
          (nextMeta
            ? '<a class="page-nav-btn next" id="next-page-link" href="#page/' + escapeHtml(nextMeta.id) + '">' +
                '<span class="page-nav-dir mono">下一节 →</span>' +
                '<span class="page-nav-title">' + escapeHtml(nextMeta.title) + "</span>" +
              "</a>"
            : '<span class="page-nav-spacer"></span>') +
        "</nav>";

      container.innerHTML = headerHtml + blocksHtml + navHtml;
      window.scrollTo({ top: 0, behavior: "instant" });

      document.getElementById("page-done-btn").addEventListener("click", () => toggleDone(page.id));

      const activeToc = document.querySelector('.toc-item[data-pid="' + page.id + '"]');
      if (activeToc) activeToc.scrollIntoView({ block: "nearest" });

      await hydratePage(page);
    } catch (err) {
      container.innerHTML =
        '<div class="error-card">' +
          "<h2>页面加载失败</h2>" +
          '<p class="mono">' + escapeHtml(err.message) + "</p>" +
        "</div>";
    }
  }

  function parseHash() {
    const h = window.location.hash.replace(/^#/, "");
    if (!h) return null;
    if (h.startsWith("page/")) return h.slice(5);
    if (h.startsWith("pg_")) return h;
    return null;
  }

  /* Mobile sidebar */
  function openMobileSidebar() {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("sidebar-backdrop").hidden = false;
    document.getElementById("menu-toggle").setAttribute("aria-expanded", "true");
  }
  function closeMobileSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebar-backdrop").hidden = true;
    document.getElementById("menu-toggle").setAttribute("aria-expanded", "false");
  }

  /* Init */
  async function init() {
    if (typeof window.mermaid !== "undefined") {
      window.mermaid.initialize({
        startOnLoad: false,
        theme: "neutral",
        securityLevel: "loose",
        fontFamily: '"IBM Plex Sans", "Noto Sans SC Subset", sans-serif'
      });
    }

    document.getElementById("menu-toggle").addEventListener("click", () => {
      const sb = document.getElementById("sidebar");
      if (sb.classList.contains("open")) closeMobileSidebar();
      else openMobileSidebar();
    });
    document.getElementById("sidebar-backdrop").addEventListener("click", closeMobileSidebar);
    document.getElementById("modal-close").addEventListener("click", closeModal);
    document.getElementById("modal-backdrop").addEventListener("click", closeModal);

    const searchInput = document.getElementById("toc-search");
    const searchClear = document.getElementById("toc-search-clear");
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value.trim();
      searchClear.hidden = !searchQuery;
      renderToc();
    });
    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      searchQuery = "";
      searchClear.hidden = true;
      renderToc();
      searchInput.focus();
    });
    document.getElementById("search-focus-btn").addEventListener("click", () => {
      if (window.innerWidth <= 960) openMobileSidebar();
      searchInput.focus();
    });

    document.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        currentFilter = chip.dataset.filter;
        renderToc();
      });
    });

    document.getElementById("toc-tree").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-toggle-group]");
      if (btn) {
        const gid = btn.dataset.toggleGroup;
        if (openGroups.has(gid)) openGroups.delete(gid);
        else openGroups.add(gid);
        renderToc();
      }
    });

    document.getElementById("expand-all-btn").addEventListener("click", () => {
      if (!indexData) return;
      indexData.groups.forEach((g) => openGroups.add(g.id));
      renderToc();
    });
    document.getElementById("collapse-all-btn").addEventListener("click", () => {
      openGroups.clear();
      renderToc();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal();
        closeMobileSidebar();
      } else if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (window.innerWidth <= 960) openMobileSidebar();
        searchInput.focus();
      } else if (e.altKey && e.key === "ArrowLeft" && indexData) {
        const idx = indexData.pages.findIndex((p) => p.id === currentPageId);
        if (idx > 0) window.location.hash = "page/" + indexData.pages[idx - 1].id;
      } else if (e.altKey && e.key === "ArrowRight" && indexData) {
        const idx = indexData.pages.findIndex((p) => p.id === currentPageId);
        if (idx >= 0 && idx < indexData.pages.length - 1) window.location.hash = "page/" + indexData.pages[idx + 1].id;
      }
    });

    window.addEventListener("hashchange", () => {
      const pid = parseHash();
      if (pid && pid !== currentPageId) loadPage(pid);
    });

    try {
      const res = await fetch("data/index.json");
      if (!res.ok) throw new Error("HTTP " + res.status);
      indexData = await res.json();
      updateProgressUI();
      const target = parseHash() || state.lastPage || indexData.pages[0].id;
      await loadPage(target);
    } catch (err) {
      document.getElementById("page-container").innerHTML =
        '<div class="error-card"><h2>无法加载课程索引</h2><p class="mono">' + escapeHtml(err.message) + "</p></div>";
    }
  }

  init();
})();
