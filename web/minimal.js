(() => {
  var __defProp = Object.defineProperty;
  var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

  // me-flat:E:/Desktop/worker/memory-eternal/src/web/react-global.js
  var R = typeof window !== "undefined" && window.__ME_React || {};
  var react_global_default = R;
  var Fragment = R.Fragment;
  var useCallback = /* @__PURE__ */ __name((...a) => R.useCallback(...a), "useCallback");
  var useEffect = /* @__PURE__ */ __name((...a) => R.useEffect(...a), "useEffect");
  var useMemo = /* @__PURE__ */ __name((...a) => R.useMemo(...a), "useMemo");
  var useRef = /* @__PURE__ */ __name((...a) => R.useRef(...a), "useRef");
  var useState = /* @__PURE__ */ __name((...a) => R.useState(...a), "useState");

  // me-flat:E:/Desktop/worker/memory-eternal/src/web/jsx-runtime-global.js
  var R2 = typeof window !== "undefined" && window.__ME_React || {};
  var Fragment2 = R2.Fragment;
  var el = /* @__PURE__ */ __name((type, props, key) => R2.createElement(type, key === void 0 ? props : { ...props, key }), "el");
  var jsx = /* @__PURE__ */ __name((type, props, key) => el(type, props, key), "jsx");
  var jsxs = /* @__PURE__ */ __name((type, props, key) => el(type, props, key), "jsxs");

  // src/client/ui-switch.jsx
  var LABELS = {
    zh: { classic: "\u7ECF\u5178\u7248", minimal: "\u6781\u7B80\u7248" },
    en: { classic: "Classic", minimal: "Minimal" }
  };
  function UiModeSwitch({ mode = "classic", onSwitch = null, lang = "zh", hint = "", compact = false }) {
    const L = LABELS[lang] || LABELS.zh;
    const modes = ["classic", "minimal"];
    return /* @__PURE__ */ jsx(
      "div",
      {
        className: "me-uimode",
        role: "group",
        "aria-label": hint || "classic / minimal",
        title: hint || "",
        style: {
          display: "inline-flex",
          alignItems: "center",
          gap: 2,
          padding: 2,
          flex: "none",
          borderRadius: 9,
          border: "1px solid rgba(140,148,160,.38)",
          background: "rgba(127,127,127,.10)"
        },
        children: modes.map((m) => {
          const on = mode === m;
          return /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              "aria-pressed": on,
              title: hint || "",
              "data-ui-mode": m,
              onClick: () => {
                if (!on && typeof onSwitch === "function") onSwitch(m);
              },
              style: {
                border: 0,
                cursor: on ? "default" : "pointer",
                borderRadius: 7,
                padding: compact ? "3px 8px" : "4px 11px",
                fontSize: 12,
                lineHeight: 1.45,
                fontWeight: on ? 700 : 500,
                whiteSpace: "nowrap",
                transition: "background .14s ease, color .14s ease",
                background: on ? "#ff7a45" : "transparent",
                color: on ? "#fff" : "inherit"
              },
              children: L[m]
            },
            m
          );
        })
      }
    );
  }
  __name(UiModeSwitch, "UiModeSwitch");

  // src/client/lang-switch.js
  var LABELS2 = {
    zh: { zh: "\u4E2D\u6587", en: "English", hint: "\u754C\u9762\u8BED\u8A00" },
    en: { zh: "\u4E2D\u6587", en: "English", hint: "UI language" }
  };
  function LangSwitch({ lang = "zh", onSwitch = null, hint = "", compact = false }) {
    const L = LABELS2[lang] || LABELS2.zh;
    const langs = ["zh", "en"];
    return react_global_default.createElement(
      "div",
      {
        className: "me-langswitch",
        // data-i18n="off"：控件自己**不许被渲染层补丁翻译**。
        // 否则英文模式下「中文」会被字典反查成 Chinese，用户就找不到切回中文的按钮了
        // （实测踩到：反查表里正好有 中文 → Chinese）。
        "data-i18n": "off",
        role: "group",
        "aria-label": hint || L.hint,
        title: hint || L.hint,
        style: {
          display: "inline-flex",
          alignItems: "center",
          gap: 2,
          padding: 2,
          flex: "none",
          borderRadius: 9,
          border: "1px solid rgba(140,148,160,.38)",
          background: "rgba(127,127,127,.10)"
        }
      },
      langs.map((l) => {
        const on = lang === l;
        return react_global_default.createElement(
          "button",
          {
            key: l,
            type: "button",
            "aria-pressed": on,
            lang: l === "zh" ? "zh-CN" : "en",
            "data-ui-lang": l,
            title: hint || L.hint,
            onClick: /* @__PURE__ */ __name(() => {
              if (!on && typeof onSwitch === "function") onSwitch(l);
            }, "onClick"),
            style: {
              border: 0,
              cursor: on ? "default" : "pointer",
              borderRadius: 7,
              padding: compact ? "3px 8px" : "4px 11px",
              fontSize: 12,
              lineHeight: 1.45,
              fontWeight: on ? 700 : 500,
              whiteSpace: "nowrap",
              transition: "background .14s ease, color .14s ease",
              background: on ? "#3b82f6" : "transparent",
              color: on ? "#fff" : "inherit"
            }
          },
          L[l]
        );
      })
    );
  }
  __name(LangSwitch, "LangSwitch");

  // src/client/source-view.js
  var SOURCE_KEYS = [
    "hostId",
    "bot",
    "botName",
    "platform",
    "agent",
    "person",
    "nick",
    "session",
    "scope",
    "visibility",
    "group",
    "replyTo",
    "memtype"
  ];
  var TYPE_KEY_PREFIXES = ["knowledge-type:", "skill-type:"];
  function tagToField(tag) {
    const s = String(tag || "");
    const i = s.indexOf(":");
    if (i <= 0) return null;
    const key = s.slice(0, i).toLowerCase();
    const rest = s.slice(i + 1);
    if (!rest) return null;
    if (key === "host_id") return ["hostId", rest];
    if (key === "host") {
      if (rest.toLowerCase().startsWith("bot:")) return ["bot", rest.slice(4)];
      return ["bot", rest];
    }
    if (key === "bot") return ["bot", rest];
    if (key === "bot_name" || key === "botname") return ["botName", rest];
    if (key === "platform") return ["platform", rest];
    if (key === "agent") return ["agent", rest];
    if (key === "person") return ["person", rest];
    if (key === "from") return ["nick", rest];
    if (key === "session") return ["session", rest];
    if (key === "scope") return ["scope", rest.toLowerCase()];
    if (key === "visibility") return ["visibility", rest.toLowerCase()];
    if (key === "group") return ["group", rest];
    if (key === "reply_to" || key === "replyto") return ["replyTo", rest];
    if (key === "memtype") return ["memtype", rest.toLowerCase()];
    return null;
  }
  __name(tagToField, "tagToField");
  function isSourceTag(tag) {
    return !!tagToField(tag);
  }
  __name(isSourceTag, "isSourceTag");
  function parseSource(card) {
    const out = {};
    const src = card && card.source && typeof card.source === "object" ? card.source : null;
    if (src) {
      for (const k of SOURCE_KEYS) {
        const v = src[k];
        if (v === void 0 || v === null || v === "") continue;
        out[k] = String(v);
      }
      if (!out.bot && src.host) out.bot = String(src.host);
    }
    const tags = Array.isArray(card && card.tags) ? card.tags : [];
    for (const tag of tags) {
      const hit = tagToField(tag);
      if (!hit) continue;
      const [k, v] = hit;
      if (!out[k]) out[k] = v;
    }
    if (!out.memtype && card && card.kind === "core") out.memtype = "core";
    if (!out.scope && out.visibility) out.scope = out.visibility === "private" ? "private" : "group";
    if (!out.visibility && out.scope) out.visibility = out.scope === "private" ? "private" : "public";
    return out;
  }
  __name(parseSource, "parseSource");
  function userTags(card) {
    const tags = Array.isArray(card && card.tags) ? card.tags : [];
    return tags.filter((x) => {
      const s = String(x || "");
      if (!s) return false;
      if (isSourceTag(s)) return false;
      return !TYPE_KEY_PREFIXES.some((p) => s.toLowerCase().startsWith(p.toLowerCase()));
    });
  }
  __name(userTags, "userTags");
  function maskId(id) {
    const s = String(id || "");
    if (s.length <= 6) return s;
    if (s.length <= 10) return s.slice(0, 3) + "\u2026" + s.slice(-2);
    return s.slice(0, 4) + "\u2026" + s.slice(-3);
  }
  __name(maskId, "maskId");
  function sceneLabel(src, zh = true) {
    const scope = String(src && src.scope || "").toLowerCase();
    const vis = String(src && src.visibility || "").toLowerCase();
    const isPrivate = scope === "private" || vis === "private";
    if (!scope && !vis) return { tone: "", text: "" };
    if (isPrivate) return { tone: "private", text: zh ? "\u79C1\u804A" : "private" };
    return { tone: "group", text: zh ? "\u7FA4\u804A" : "group" };
  }
  __name(sceneLabel, "sceneLabel");
  function lastSeg(v) {
    const s = String(v || "");
    if (!s) return "";
    const parts = s.split(":").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : s;
  }
  __name(lastSeg, "lastSeg");
  function cardSourceLines(card, { zh = true } = {}) {
    const src = parseSource(card);
    const tone = sceneLabel(src, zh).tone;
    const scopeLabel = sceneLabel(src, zh).text;
    const person = String(src.nick || src.person || "");
    const bot = String(src.botName || "");
    const agentQq = String(src.agent || "").replace(/^qq:/i, "").trim();
    const refLabel = tone === "group" ? zh ? "\u7FA4" : "group" : zh ? "\u4F1A\u8BDD" : "session";
    const refValue = tone === "group" ? String(src.group || "") || lastSeg(src.session) : lastSeg(src.session) || String(src.person || "");
    const line1 = [scopeLabel, person, bot].filter(Boolean);
    const line2 = [];
    if (agentQq) line2.push((zh ? "QQ " : "QQ ") + agentQq);
    if (refValue) line2.push(refLabel + " " + refValue);
    return {
      has: line1.length > 0 || line2.length > 0,
      tone,
      scopeLabel,
      person,
      bot,
      line1,
      line2,
      line1Text: line1.join(" \xB7 "),
      line2Text: line2.join(" \xB7 ")
    };
  }
  __name(cardSourceLines, "cardSourceLines");
  var EMPTY_FILTERS = { bot: "", person: "", session: "", scene: "", memtype: "" };
  function hasFilters(f = EMPTY_FILTERS) {
    return !!(f && (f.bot || f.person || f.session || f.scene || f.memtype));
  }
  __name(hasFilters, "hasFilters");
  function cardMatches(card, f = EMPTY_FILTERS) {
    if (!hasFilters(f)) return true;
    const src = parseSource(card);
    if (f.bot && String(src.bot || "") !== String(f.bot)) return false;
    if (f.person && String(src.person || "") !== String(f.person)) return false;
    if (f.session && String(src.session || "") !== String(f.session)) return false;
    if (f.memtype && String(src.memtype || "") !== String(f.memtype)) return false;
    if (f.scene) {
      const isPrivate = String(src.scope || "") === "private" || String(src.visibility || "") === "private";
      if (f.scene === "group" && isPrivate) return false;
      if (f.scene === "private" && !isPrivate) return false;
    }
    return true;
  }
  __name(cardMatches, "cardMatches");
  function filterCards(cards, f = EMPTY_FILTERS) {
    if (!hasFilters(f)) return cards;
    return (Array.isArray(cards) ? cards : []).filter((c) => cardMatches(c, f));
  }
  __name(filterCards, "filterCards");
  function filterToQuery(f = EMPTY_FILTERS) {
    const q = {};
    if (f.bot) q.bot = f.bot;
    if (f.person) q.person = f.person;
    if (f.session) q.session = f.session;
    if (f.memtype) q.memtype = f.memtype;
    return q;
  }
  __name(filterToQuery, "filterToQuery");
  function collectFacets(cards) {
    const acc = { bot: /* @__PURE__ */ new Map(), person: /* @__PURE__ */ new Map(), session: /* @__PURE__ */ new Map(), memtype: /* @__PURE__ */ new Map() };
    for (const c of Array.isArray(cards) ? cards : []) {
      const s = parseSource(c);
      for (const k of Object.keys(acc)) {
        const v = s[k];
        if (!v) continue;
        acc[k].set(v, (acc[k].get(v) || 0) + 1);
      }
    }
    const out = {};
    for (const [k, m] of Object.entries(acc)) {
      out[k] = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n }));
    }
    return out;
  }
  __name(collectFacets, "collectFacets");

  // src/client/flow-view.jsx
  var KIND_COLORS = {
    core: "#ff7a45",
    skill: "#8ba4f7",
    project: "#60a5fa",
    knowledge: "#34d399",
    content: "#fbbf24",
    prompt: "#c084fc",
    business: "#f472b6",
    tool: "#22b8cf",
    mistake: "#fb7185",
    other: "#8ca0b3"
  };
  var KIND_EMOJI = { core: "\u2B50", skill: "\u{1F9E9}", project: "\u{1F4C1}", knowledge: "\u{1F4DA}", content: "\u{1F4DD}", prompt: "\u{1F4AC}", business: "\u{1F4BC}", tool: "\u{1F527}", mistake: "\u26A0\uFE0F", other: "\u{1F4CE}" };
  var KIND_ORDER = ["core", "project", "knowledge", "skill", "content", "prompt", "business", "tool", "mistake", "other"];
  var LABEL_KEY = { core: "kCore", project: "kProject", knowledge: "kKnowledge", skill: "kSkill", content: "kContent", prompt: "kPrompt", business: "kBusiness", tool: "kTool", mistake: "kMistake", other: "kOther" };
  var BOT_PALETTE = ["#60a5fa", "#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#22b8cf", "#fb7185", "#c084fc"];
  var botColor = /* @__PURE__ */ __name((id) => {
    const s = String(id || "");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
    return BOT_PALETTE[h % BOT_PALETTE.length];
  }, "botColor");
  var SCENE_ORDER = ["group", "private", "unknown"];
  var SCENE_COLORS = { group: "#60a5fa", private: "#fbbf24", unknown: "#8ca0b3" };
  var SCENE_EMOJI = { group: "\u{1F465}", private: "\u{1F512}", unknown: "\u2753" };
  var PER_COLUMN = 60;
  var DIM_KEY = "me-mx-flow-group";
  var DIMENSIONS = ["kind", "scene", "bot"];
  var FLOW_CSS = `
.mxf{ flex:1; min-height:0; display:flex; flex-direction:column; padding:6px 12px 12px; }
/* \u9876\u90E8\uFF1A\u6E90\u8282\u70B9 + \u5206\u6D41\u6C34\u7BA1\u8D70\u7EBF */
.mxf-top{ flex:none; position:relative; display:flex; align-items:center; gap:10px; height:52px; padding:0 2px; }
.mxf-src{ position:relative; z-index:2; flex:none; display:inline-flex; align-items:center; gap:6px;
  padding:5px 12px; border-radius:999px; border:1px solid var(--mx-line); background:var(--mx-panel);
  font-size:12px; font-weight:650; color:var(--mx-text); white-space:nowrap; }
.mxf-src i{ width:8px; height:8px; border-radius:50%; background:var(--mx-accent); flex:none; }
.mxf-svg{ position:absolute; left:0; right:0; top:0; height:52px; width:100%; overflow:visible; pointer-events:none; }
.mxf-svg path{ fill:none; stroke-width:1.2; }
.mxf-svg .bus{ stroke:var(--mx-line); stroke-width:1.4; }
.mxf-svg .dot{ stroke:none; }
/* \u5206\u5217\u7EF4\u5EA6\u5207\u6362\uFF08\u7C7B\u578B / \u573A\u666F / \u673A\u5668\u4EBA\uFF09 */
.mxf-dims{ position:relative; z-index:2; flex:none; display:inline-flex; gap:2px; padding:2px;
  border-radius:9px; border:1px solid var(--mx-line); background:var(--mx-panel-2); }
.mxf-dim{ border:0; background:transparent; color:var(--mx-dim); font:inherit; font-size:11.5px; font-weight:600;
  padding:3px 9px; border-radius:7px; cursor:pointer; white-space:nowrap; }
.mxf-dim:hover{ color:var(--mx-text); }
.mxf-dim.on{ background:var(--mx-panel); color:var(--mx-text); box-shadow:0 1px 3px rgba(0,0,0,.25); }
.mxf-hint{ position:relative; z-index:2; margin-left:auto; font-size:10.5px; color:var(--mx-faint); white-space:nowrap; }
/* \u5217\u533A\uFF1A\u6A2A\u5411\u53EF\u6EDA\uFF08\u5217\u591A\u65F6\uFF09\uFF0C\u6BCF\u5217\u72EC\u7ACB\u7EB5\u5411\u6EDA\u52A8 */
.mxf-cols{ flex:1; min-height:0; display:grid; grid-auto-flow:column; grid-auto-columns:minmax(164px, 1fr);
  gap:10px; overflow-x:auto; overflow-y:hidden; padding-bottom:2px; }
.mxf-col{ display:flex; flex-direction:column; min-width:0; min-height:0;
  border:1px solid var(--mx-line); border-radius:11px; background:var(--mx-panel); overflow:hidden; }
.mxf-head{ flex:none; display:flex; align-items:center; gap:6px; padding:7px 9px; border-bottom:1px solid var(--mx-line-soft);
  background:linear-gradient(180deg, var(--mx-panel-2), var(--mx-panel)); min-width:0; }
.mxf-head .ico{ flex:none; font-size:13px; line-height:1; }
.mxf-head .nm{ flex:1; min-width:0; font-size:12px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mxf-head .n{ flex:none; font-size:10.5px; color:var(--mx-dim); font-variant-numeric:tabular-nums;
  padding:0 6px; border-radius:999px; background:rgba(127,127,127,.14); }
.mxf-head .jump{ flex:none; border:0; background:transparent; color:var(--mx-faint); cursor:pointer; font-size:12px;
  padding:1px 3px; border-radius:5px; }
.mxf-head .jump:hover{ color:var(--mx-accent); background:var(--mx-accent-soft); }
.mxf-list{ flex:1; min-height:0; overflow-y:auto; padding:6px; display:flex; flex-direction:column; gap:5px; }
/* \u5FC5\u987B flex:0 0 auto\uFF1A\u6EDA\u52A8\u5BB9\u5668\uFF08overflow:auto\uFF09\u91CC flex \u5217\u7684\u81EA\u52A8\u6700\u5C0F\u5C3A\u5BF8\u662F 0\uFF0C
   \u9ED8\u8BA4 flex-shrink:1 \u4F1A\u628A\u51E0\u5341\u5F20\u5361\u538B\u6210\u5341\u51E0\u50CF\u7D20\u3001\u6807\u9898\u5168\u88AB\u88C1\u6389\uFF08\u8E29\u8FC7\u4E24\u6B21\uFF0C\u522B\u518D\u5220\uFF09\u3002 */
.mxf-list > *{ flex:0 0 auto; }
.mxf-card{ position:relative; display:block; width:100%; text-align:left; cursor:pointer;
  /* \u5C4F\u5916\u5361\u7247\u4E0D\u53C2\u4E0E\u5E03\u5C40/\u7ED8\u5236\uFF1A\u5206\u6D41\u5217\u6700\u591A 60 \u5F20 \xD7 7 \u5217\uFF0C\u5927\u5E93\u4E0A\u6EDA\u52A8\u66F4\u7A33\uFF08\u540C\u6781\u7B80\u7248\u5361\u7247\u5217\u8868\u7684\u505A\u6CD5\uFF09 */
  content-visibility:auto; contain-intrinsic-size:auto 47px;
  padding:6px 8px 6px 10px; border-radius:8px; border:1px solid var(--mx-line-soft);
  background:var(--mx-panel-2); color:inherit; font:inherit; overflow:hidden; }
.mxf-card::before{ content:''; position:absolute; left:0; top:0; bottom:0; width:2px; background:var(--c, var(--mx-accent)); opacity:.85; }
.mxf-card:hover{ border-color:var(--mx-accent); background:var(--mx-panel); }
.mxf-card:focus-visible{ outline:2px solid var(--mx-accent); outline-offset:1px; }
.mxf-card .t{ font-size:12px; font-weight:600; line-height:1.35; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.mxf-card .m{ margin-top:2px; font-size:10px; color:var(--mx-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mxf-card .badge{ display:inline-block; margin-left:4px; padding:0 5px; border-radius:999px; border:1px solid currentColor; font-size:9.5px; }
.mxf-card .badge.pending{ color:#fbbf24; }
.mxf-card .badge.rejected{ color:#fb7185; }
.mxf-more{ flex:none; margin:2px 6px 6px; border:1px dashed var(--mx-line); border-radius:8px; background:transparent;
  color:var(--mx-dim); font:inherit; font-size:10.5px; padding:4px 6px; cursor:pointer; }
.mxf-more:hover{ color:var(--mx-accent); border-color:var(--mx-accent); }
.mxf-empty{ padding:14px 8px; text-align:center; color:var(--mx-faint); font-size:11px; }
.mxf-none{ margin:30px auto; max-width:420px; text-align:center; color:var(--mx-dim);
  border:1px dashed var(--mx-line); border-radius:12px; padding:24px 18px; font-size:12px; line-height:1.6; }
`;
  function fmtTime(iso) {
    const t = new Date(iso || 0).getTime();
    if (!t) return "";
    const d = new Date(t);
    const now = /* @__PURE__ */ new Date();
    const pad = /* @__PURE__ */ __name((n) => String(n).padStart(2, "0"), "pad");
    const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return hm;
    return (d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "-") + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + hm;
  }
  __name(fmtTime, "fmtTime");
  function agentOf(card) {
    const s = String(card && card.submittedBy || "");
    const l = s.toLowerCase();
    if (!s || s === "agent" || s === "unknown" || s.startsWith("session:")) return "deepseek-harness";
    if (l.startsWith("claude-code")) return "claude";
    return s.split(":")[0] || "deepseek-harness";
  }
  __name(agentOf, "agentOf");
  var byRecent = /* @__PURE__ */ __name((a, b) => new Date(b.updated || 0).getTime() - new Date(a.updated || 0).getTime(), "byRecent");
  function buildColumns(cards, dim, zh, t) {
    const list = Array.isArray(cards) ? cards : [];
    if (dim === "scene") {
      const buckets = { group: [], private: [], unknown: [] };
      for (const c of list) {
        const sc = sceneLabel(parseSource(c), zh);
        const key = sc.tone === "private" ? "private" : sc.tone === "group" ? "group" : "unknown";
        buckets[key].push(c);
      }
      return SCENE_ORDER.filter((k) => buckets[k].length).map((k) => ({
        key: k,
        dim,
        name: k === "unknown" ? zh ? "\u672A\u6807\u6CE8" : "unlabeled" : k === "group" ? zh ? "\u7FA4\u804A" : "group" : zh ? "\u79C1\u804A" : "private",
        emoji: SCENE_EMOJI[k],
        color: SCENE_COLORS[k],
        total: buckets[k].length,
        shown: buckets[k].slice().sort(byRecent).slice(0, PER_COLUMN)
      }));
    }
    if (dim === "bot") {
      const map = /* @__PURE__ */ new Map();
      for (const c of list) {
        const bot = String(parseSource(c).bot || "");
        const key = bot || "unknown";
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(c);
      }
      const keys = [...map.keys()].sort((a, b) => {
        if (a === "unknown") return 1;
        if (b === "unknown") return -1;
        return a.localeCompare(b);
      });
      return keys.map((k) => ({
        key: k,
        dim,
        name: k === "unknown" ? zh ? "\u672A\u6807\u6CE8" : "unlabeled" : maskId(k),
        title: k === "unknown" ? "" : k,
        emoji: k === "unknown" ? "\u2753" : "\u{1F916}",
        color: k === "unknown" ? "#8ca0b3" : botColor(k),
        total: map.get(k).length,
        shown: map.get(k).slice().sort(byRecent).slice(0, PER_COLUMN)
      }));
    }
    const by = /* @__PURE__ */ new Map();
    for (const c of list) {
      const k = KIND_ORDER.includes(c && c.kind) ? c.kind : "other";
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(c);
    }
    return KIND_ORDER.filter((k) => by.has(k)).map((k) => ({
      key: k,
      dim: "kind",
      name: t(LABEL_KEY[k] || "kOther") || k,
      emoji: KIND_EMOJI[k] || "\u{1F4CE}",
      color: KIND_COLORS[k] || KIND_COLORS.other,
      total: by.get(k).length,
      shown: by.get(k).slice().sort(byRecent).slice(0, PER_COLUMN)
    }));
  }
  __name(buildColumns, "buildColumns");
  function FlowView({ cards = [], t, onOpen, onPick, lang = "zh" }) {
    const zh = lang !== "en";
    const [dim, setDim] = useState(() => {
      try {
        const v = localStorage.getItem(DIM_KEY);
        return DIMENSIONS.includes(v) ? v : "kind";
      } catch {
        return "kind";
      }
    });
    const changeDim = /* @__PURE__ */ __name((next) => {
      setDim(next);
      try {
        localStorage.setItem(DIM_KEY, next);
      } catch {
      }
    }, "changeDim");
    const cols = useMemo(() => buildColumns(cards, dim, zh, t), [cards, dim, zh, t]);
    const total = Array.isArray(cards) ? cards.length : 0;
    const n = cols.length;
    const svg = n > 0 ? (() => {
      const y0 = 26;
      const cx = /* @__PURE__ */ __name((i) => (i + 0.5) / n * 100, "cx");
      return {
        bus: `M${Math.max(4, cx(0) - 3)},${y0} H${Math.min(96, cx(n - 1) + 3)}`,
        stems: cols.map((c, i) => ({ d: `M${cx(i)},${y0} V46`, color: c.color, x: cx(i) }))
      };
    })() : null;
    return /* @__PURE__ */ jsxs("div", { className: "mxf", children: [
      /* @__PURE__ */ jsx("style", { children: FLOW_CSS }),
      /* @__PURE__ */ jsxs("div", { className: "mxf-top", children: [
        /* @__PURE__ */ jsxs("span", { className: "mxf-src", children: [
          /* @__PURE__ */ jsx("i", {}),
          zh ? "\u5168\u90E8" : "All",
          " ",
          total
        ] }),
        /* @__PURE__ */ jsx("div", { className: "mxf-dims", role: "tablist", "aria-label": zh ? "\u5206\u5217\u7EF4\u5EA6" : "Group by", children: [
          ["kind", zh ? "\u7C7B\u578B" : "Type"],
          ["scene", zh ? "\u573A\u666F" : "Scene"],
          ["bot", zh ? "\u673A\u5668\u4EBA" : "Bot"]
        ].map(([k, label]) => /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": dim === k,
            className: "mxf-dim" + (dim === k ? " on" : ""),
            onClick: () => changeDim(k),
            children: label
          },
          k
        )) }),
        svg && /* @__PURE__ */ jsxs("svg", { className: "mxf-svg", viewBox: "0 0 100 52", preserveAspectRatio: "none", "aria-hidden": "true", children: [
          /* @__PURE__ */ jsx("path", { className: "bus", d: svg.bus, vectorEffect: "non-scaling-stroke" }),
          svg.stems.map((s, i) => /* @__PURE__ */ jsxs("g", { children: [
            /* @__PURE__ */ jsx("path", { d: s.d, stroke: s.color, vectorEffect: "non-scaling-stroke", opacity: "0.85" }),
            /* @__PURE__ */ jsx("circle", { className: "dot", cx: s.x, cy: "46", r: "0.9", fill: s.color, vectorEffect: "non-scaling-stroke" })
          ] }, i))
        ] }),
        /* @__PURE__ */ jsx("span", { className: "mxf-hint", children: zh ? "\u6BCF\u5217\u72EC\u7ACB\u6EDA\u52A8 \xB7 \u5217\u5934 \u2192 \u56DE\u5230\u5217\u8868" : "Each column scrolls \xB7 \u2192 opens it in the list" })
      ] }),
      n === 0 ? /* @__PURE__ */ jsx("div", { className: "mxf-none", children: zh ? "\u5F53\u524D\u7B5B\u9009\u4E0B\u6CA1\u6709\u5361\u7247\u3002\u6E05\u7A7A\u641C\u7D22 / \u7C7B\u578B / \u6765\u6E90\u7B5B\u9009\u540E\u518D\u770B\u3002" : "No cards under the current filters. Clear search / type / source filters." }) : /* @__PURE__ */ jsx("div", { className: "mxf-cols", children: cols.map((col) => {
        const rest = col.total - col.shown.length;
        return /* @__PURE__ */ jsxs("section", { className: "mxf-col", "aria-label": col.name, children: [
          /* @__PURE__ */ jsxs("div", { className: "mxf-head", children: [
            /* @__PURE__ */ jsx("span", { className: "ico", "aria-hidden": "true", children: col.emoji }),
            /* @__PURE__ */ jsx("span", { className: "nm", title: col.title || col.name, children: col.name }),
            /* @__PURE__ */ jsx("span", { className: "n", children: col.total }),
            onPick && /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "jump",
                title: zh ? "\u5728\u5361\u7247\u89C6\u56FE\u91CC\u770B\u8FD9\u4E00\u5217" : "Open this column in the list view",
                onClick: () => onPick(col.dim, col.key),
                children: "\u2192"
              }
            )
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "mxf-list", children: [
            col.shown.map((card) => {
              const status = card.status || "approved";
              return /* @__PURE__ */ jsxs(
                "div",
                {
                  className: "mxf-card",
                  style: { "--c": col.color },
                  role: "button",
                  tabIndex: 0,
                  onClick: () => onOpen && onOpen(card),
                  onKeyDown: (e) => {
                    if (e && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      onOpen && onOpen(card);
                    }
                  },
                  children: [
                    /* @__PURE__ */ jsx("div", { className: "t", children: card.title || "(untitled)" }),
                    /* @__PURE__ */ jsxs("div", { className: "m", children: [
                      fmtTime(card.updated),
                      " \xB7 ",
                      agentOf(card),
                      status === "pending" && /* @__PURE__ */ jsx("span", { className: "badge pending", children: zh ? "\u5F85\u5BA1" : "pending" }),
                      status === "rejected" && /* @__PURE__ */ jsx("span", { className: "badge rejected", children: zh ? "\u9A73\u56DE" : "rejected" })
                    ] })
                  ]
                },
                card.path
              );
            }),
            col.shown.length === 0 && /* @__PURE__ */ jsx("div", { className: "mxf-empty", children: "\u2014" })
          ] }),
          rest > 0 && /* @__PURE__ */ jsx("button", { type: "button", className: "mxf-more", onClick: () => onPick && onPick(col.dim, col.key), children: zh ? `\u8FD8\u6709 ${rest} \u5F20 \u2192` : `${rest} more \u2192` })
        ] }, col.dim + ":" + col.key);
      }) })
    ] });
  }
  __name(FlowView, "FlowView");

  // src/client/minimal.tsx
  var API = "/memory-eternal/api";
  var PAGE_LIMIT = 150;
  var MORE_HINT = 600;
  var MX_TEXT = {
    zh: {
      brand: "\u8BB0\u5FC6\u5E93",
      modeHint: "\u5207\u6362\u754C\u9762\u6A21\u5F0F\uFF1A\u7ECF\u5178\u7248 = \u5168\u90E8\u6A21\u5757\uFF0C\u6781\u7B80\u7248 = \u53EA\u7559\u641C\u7D22 / \u5217\u8868 / \u8BE6\u60C5 / \u56FE\u8C31\uFF08\u4E0D\u5237\u65B0\u3001\u4E0D\u52A8\u6570\u636E\uFF09",
      langHint: "\u5207\u6362\u754C\u9762\u8BED\u8A00\uFF1A\u4E2D\u6587 / English\uFF08\u4E0D\u5237\u65B0\u3001\u4E0D\u52A8\u6570\u636E\uFF0C\u9009\u62E9\u4F1A\u88AB\u8BB0\u4F4F\uFF09",
      search: "\u641C\u7D22\u8BB0\u5FC6\u2026",
      viewCards: "\u5361\u7247",
      viewGraph: "\u56FE\u8C31",
      viewFlow: "\u5206\u6D41",
      all: "\u5168\u90E8",
      more: "\u66F4\u591A",
      fewer: "\u6536\u8D77",
      loading: "\u52A0\u8F7D\u4E2D\u2026",
      loadingMore: "\u52A0\u8F7D\u66F4\u591A",
      emptyTitle: "\u8FD9\u91CC\u8FD8\u6CA1\u6709\u8BB0\u5FC6\u5361",
      emptyHint: "\u548C\u667A\u80FD\u4F53\u804A\u4E00\u6B21\uFF0C\u5B83\u4F1A\u81EA\u52A8\u6C89\u6DC0\uFF1B\u4E5F\u53EF\u4EE5\u5728\u7ECF\u5178\u7248\u91CC\u5BFC\u5165\u6216\u65B0\u5EFA\u3002",
      noMatchTitle: "\u6CA1\u6709\u5339\u914D\u7684\u5361\u7247",
      noMatchHint: "\u6362\u4E2A\u5173\u952E\u8BCD\uFF0C\u6216\u70B9\u300C\u5168\u90E8\u300D\u6E05\u7A7A\u7B5B\u9009\u3002",
      clear: "\u6E05\u7A7A\u7B5B\u9009",
      retry: "\u91CD\u8BD5",
      errorPrefix: "\u52A0\u8F7D\u5931\u8D25",
      del: "\u5220\u9664",
      delConfirm: "\u5220\u9664\u8FD9\u5F20\u5361\u7247\uFF1F\uFF08\u8FDB\u56DE\u6536\u7AD9\uFF0C30 \u5929\u5185\u53EF\u6062\u590D\uFF09",
      delOk: "\u5DF2\u5220\u9664",
      delFail: "\u5220\u9664\u5931\u8D25",
      archive: "\u5F52\u6863",
      archiveConfirm: "\u5F52\u6863\u8FD9\u5F20\u5361\u7247\uFF1F\uFF08\u4E0D\u518D\u51FA\u73B0\u5728\u5217\u8868\u4E0E\u68C0\u7D22\u91CC\uFF0C\u6570\u636E\u4FDD\u7559\uFF09",
      archiveOk: "\u5DF2\u5F52\u6863",
      archiveFail: "\u5F52\u6863\u5931\u8D25",
      close: "\u5173\u95ED",
      open: "\u67E5\u770B",
      source: "\u6765\u6E90",
      agent: "\u7F72\u540D",
      updated: "\u66F4\u65B0",
      tags: "\u6807\u7B7E",
      cardsUnit: "\u5F20",
      pending: "\u5F85\u5BA1",
      rejected: "\u5DF2\u9A73\u56DE",
      local: "\u672C\u5730",
      cloud: "\u4E91\u7AEF",
      copyPath: "\u590D\u5236\u8DEF\u5F84",
      copied: "\u8DEF\u5F84\u5DF2\u590D\u5236",
      kAll: "\u5168\u90E8",
      kCore: "\u6838\u5FC3",
      kProject: "\u9879\u76EE",
      kKnowledge: "\u77E5\u8BC6",
      kSkill: "\u6280\u80FD",
      kContent: "\u5185\u5BB9",
      kPrompt: "\u63D0\u793A\u8BCD",
      kBusiness: "\u4E1A\u52A1",
      kTool: "\u5DE5\u5177",
      kMistake: "\u6559\u8BAD",
      kOther: "\u5176\u4ED6",
      // ---- 来源字段与筛选（Chatbot 接口需求 §3 / §5）----
      source: "\u6765\u6E90",
      sourcePanel: "\u6765\u6E90\u7B5B\u9009",
      noSource: "\u5F53\u524D\u5E93\u6CA1\u6709\u6765\u6E90\u6807\u7B7E\uFF1A\u5361\u7247\u91CC\u8FD8\u6CA1\u5199 bot / person / session\u3002",
      localFilter: "\u540E\u7AEF\u672A\u652F\u6301\u670D\u52A1\u7AEF\u6765\u6E90\u8FC7\u6EE4\uFF0C\u672C\u6B21\u5DF2\u5728\u5DF2\u52A0\u8F7D\u7ED3\u679C\u91CC\u672C\u5730\u8FC7\u6EE4\u3002",
      retag: "\u56DE\u586B\u6765\u6E90",
      retagUnsupported: "\u5F53\u524D\u540E\u7AEF\u4E0D\u652F\u6301\u56DE\u586B\u63A5\u53E3\uFF08\u9700\u8981 wip/source-governance \u5206\u652F\uFF09",
      retagPreviewing: "\u56DE\u586B\u9884\u89C8\u2026",
      retagEmpty: "\u6CA1\u6709\u9700\u8981\u56DE\u586B\u7684\u5361\u7247",
      clearSrc: "\u6E05\u9664\u6765\u6E90\u7B5B\u9009",
      fBot: "\u673A\u5668\u4EBA",
      fPerson: "\u53D1\u9001\u8005",
      fSession: "\u4F1A\u8BDD",
      fScene: "\u573A\u666F",
      fMemtype: "\u7C7B\u578B",
      sceneGroup: "\u7FA4\u804A",
      scenePrivate: "\u79C1\u804A",
      srcHostId: "\u90E8\u7F72\u5B9E\u4F8B",
      srcBot: "\u673A\u5668\u4EBA",
      srcPlatform: "\u5E73\u53F0",
      srcAgent: "\u673A\u5668\u4EBA\u8D26\u53F7",
      srcPerson: "\u53D1\u9001\u8005",
      srcNick: "\u6635\u79F0",
      srcSession: "\u4F1A\u8BDD",
      srcScope: "\u573A\u666F",
      srcVisibility: "\u53EF\u89C1\u6027",
      srcGroup: "\u7FA4\u53F7",
      srcReply: "\u56DE\u590D\u5BF9\u8C61",
      srcMemtype: "\u8BB0\u5FC6\u7C7B\u578B",
      srcCore: "\u6838\u5FC3\u8BB0\u5FC6"
    },
    en: {
      brand: "Memory",
      modeHint: "Switch UI: Classic = all modules, Minimal = search / list / detail / graph only (no reload, no data change)",
      langHint: "Switch the UI language: Chinese / English (no reload, data untouched, the choice is remembered)",
      search: "Search memories\u2026",
      viewCards: "Cards",
      viewGraph: "Graph",
      viewFlow: "Flow",
      all: "All",
      more: "More",
      fewer: "Less",
      loading: "Loading\u2026",
      loadingMore: "Load more",
      emptyTitle: "No memory cards yet",
      emptyHint: "Chat with an agent once \u2014 it captures automatically. Import or create cards in Classic.",
      noMatchTitle: "No matching cards",
      noMatchHint: "Try another keyword, or click \u201CAll\u201D to clear filters.",
      clear: "Clear filters",
      retry: "Retry",
      errorPrefix: "Failed to load",
      del: "Delete",
      delConfirm: "Delete this card? (goes to recycle bin, restorable for 30 days)",
      delOk: "Deleted",
      delFail: "Delete failed",
      archive: "Archive",
      archiveConfirm: "Archive this card? (hidden from list and search, data kept)",
      archiveOk: "Archived",
      archiveFail: "Archive failed",
      close: "Close",
      open: "Open",
      source: "Source",
      agent: "By",
      updated: "Updated",
      tags: "Tags",
      cardsUnit: "cards",
      pending: "Pending",
      rejected: "Rejected",
      local: "Local",
      cloud: "Cloud",
      copyPath: "Copy path",
      copied: "Path copied",
      kAll: "All",
      kCore: "Core",
      kProject: "Project",
      kKnowledge: "Knowledge",
      kSkill: "Skill",
      kContent: "Content",
      kPrompt: "Prompt",
      kBusiness: "Business",
      kTool: "Tool",
      kMistake: "Lesson",
      kOther: "Other",
      // ---- source fields & filters ----
      source: "Source",
      sourcePanel: "Filter by source",
      noSource: "No source tags in this vault yet (no bot / person / session written to cards).",
      localFilter: "This backend does not filter by source server-side; filtering applied to the loaded page.",
      retag: "Backfill source",
      retagUnsupported: "Backend has no retag endpoint (needs the wip/source-governance branch)",
      retagPreviewing: "Previewing\u2026",
      retagEmpty: "Nothing to backfill",
      clearSrc: "Clear source filters",
      fBot: "Bot",
      fPerson: "Person",
      fSession: "Session",
      fScene: "Scene",
      fMemtype: "Type",
      sceneGroup: "group",
      scenePrivate: "private",
      srcHostId: "Host",
      srcBot: "Bot",
      srcPlatform: "Platform",
      srcAgent: "Agent account",
      srcPerson: "Person",
      srcNick: "Nick",
      srcSession: "Session",
      srcScope: "Scope",
      srcVisibility: "Visibility",
      srcGroup: "Group",
      srcReply: "Reply to",
      srcMemtype: "Memory type",
      srcCore: "Core memory"
    }
  };
  try {
    if (typeof window !== "undefined" && typeof window.__ME_i18nAddDict === "function") {
      window.__ME_i18nAddDict(MX_TEXT.zh, MX_TEXT.en);
    }
  } catch {
  }
  var KIND_IDS = ["core", "project", "knowledge", "skill", "content", "prompt", "business", "tool", "mistake"];
  var KIND_PRIMARY = ["core", "project", "knowledge", "skill", "content"];
  var KIND_EMOJI2 = { core: "\u2B50", skill: "\u{1F9E9}", project: "\u{1F4C1}", knowledge: "\u{1F4DA}", content: "\u{1F4DD}", prompt: "\u{1F4AC}", business: "\u{1F4BC}", tool: "\u{1F527}", mistake: "\u26A0\uFE0F", other: "\u{1F4CE}" };
  var T_LABEL_KEY = { core: "kCore", project: "kProject", knowledge: "kKnowledge", skill: "kSkill", content: "kContent", prompt: "kPrompt", business: "kBusiness", tool: "kTool", mistake: "kMistake", other: "kOther" };
  var MX_CSS = `
.mx-root{
  --mx-bg:#14171c; --mx-panel:#1b1f26; --mx-panel-2:#20252e; --mx-line:#2b323c; --mx-line-soft:#242a33;
  --mx-text:#e8ebf0; --mx-dim:#98a1ad; --mx-faint:#6f7885; --mx-accent:#ff7a45; --mx-accent-soft:rgba(255,122,69,.14);
  position:relative; height:100%; width:100%; display:flex; flex-direction:column; overflow:hidden;
  background:var(--mx-bg); color:var(--mx-text);
  font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif; font-size:13px; line-height:1.5;
  -webkit-font-smoothing:antialiased;
}
@media (prefers-color-scheme: light){
  .mx-root{ --mx-bg:#f6f7f9; --mx-panel:#ffffff; --mx-panel-2:#f3f4f6; --mx-line:#e2e5ea; --mx-line-soft:#eceef2;
    --mx-text:#1f2430; --mx-dim:#6b7280; --mx-faint:#9aa1ad; --mx-accent:#e36a36; --mx-accent-soft:rgba(227,106,54,.12); }
}
.mx-root *{ box-sizing:border-box; }
.mx-top{ flex:none; display:flex; align-items:center; gap:10px; padding:9px 12px; border-bottom:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-brand{ display:flex; align-items:center; gap:7px; flex:none; }
.mx-logo{ width:22px; height:22px; border-radius:6px; display:block; }
.mx-brandname{ font-weight:700; font-size:14px; letter-spacing:.01em; white-space:nowrap; }
.mx-search{ flex:1 1 180px; min-width:120px; display:flex; align-items:center; position:relative; }
.mx-search input{ width:100%; height:32px; padding:0 10px 0 30px; border-radius:9px; border:1px solid var(--mx-line);
  background:var(--mx-panel-2); color:var(--mx-text); font:inherit; font-size:12.5px; outline:none; transition:border-color .14s, box-shadow .14s; }
.mx-search input::placeholder{ color:var(--mx-faint); }
.mx-search input:focus{ border-color:var(--mx-accent); box-shadow:0 0 0 3px var(--mx-accent-soft); }
.mx-search .ico{ position:absolute; left:9px; width:13px; height:13px; color:var(--mx-faint); pointer-events:none; }
.mx-sys{ flex:none; display:inline-flex; align-items:center; gap:6px; font-size:11px; color:var(--mx-dim);
  padding:3px 9px; border-radius:999px; border:1px solid var(--mx-line); white-space:nowrap; }
.mx-sys i{ width:7px; height:7px; border-radius:50%; background:var(--mx-accent); flex:none; }
.mx-bar{ flex:none; display:flex; align-items:center; gap:6px; padding:7px 12px; border-bottom:1px solid var(--mx-line-soft); overflow-x:auto; scrollbar-width:none; }
.mx-bar::-webkit-scrollbar{ display:none; }
/* \u89C6\u56FE\u5207\u6362\uFF08\u5361\u7247 / \u5206\u6D41 / \u56FE\u8C31\uFF09\uFF1A\u8FD9\u4E09\u4E2A\u662F\u6781\u7B80\u7248\u7684\u4E3B\u5BFC\u822A\uFF0C\u5FC5\u987B**\u4E00\u773C\u770B\u89C1**\u3002
   \u4E4B\u524D\u505A\u6210\u4E86\u548C\u7B5B\u9009\u82AF\u7247\u540C\u7EA7\u7684\u5C0F\u80F6\u56CA\uFF0C\u5B9E\u6D4B\u5F88\u96BE\u53D1\u73B0 \u2014\u2014 \u73B0\u5728\u63D0\u5230\u300C\u4E3B\u6309\u94AE\u300D\u91CF\u7EA7\uFF1A
   \u66F4\u5927\u3001\u5E26\u56FE\u6807\u3001\u9009\u4E2D\u9879\u7528\u54C1\u724C\u6A59\u6E10\u53D8 + \u6295\u5F71\uFF08\u4E0E\u7ECF\u5178\u7248\u4E3B\u6309\u94AE\u540C\u4E00\u5957\u89C6\u89C9\u8BED\u8A00\uFF09\u3002 */
.mx-seg{ display:inline-flex; gap:3px; padding:3px; border-radius:11px; flex:none;
  background:var(--mx-panel-2); border:1px solid var(--mx-line); box-shadow:inset 0 1px 0 rgba(255,255,255,.03); }
.mx-segbtn{ display:inline-flex; align-items:center; gap:6px; border:0; background:transparent; color:var(--mx-dim);
  font:inherit; font-size:13px; font-weight:650; padding:6px 14px; border-radius:8px; cursor:pointer; white-space:nowrap;
  transition:background .15s, color .15s, box-shadow .15s, transform .12s; }
.mx-segbtn .ico{ font-size:14px; line-height:1; }
.mx-segbtn:hover{ color:var(--mx-text); background:rgba(127,127,127,.12); }
/* \u9009\u4E2D\u6001\u8DDF --mx-accent \u8D70\uFF1A\u5BBF\u4E3B\u7528 ?accent= \u6362\u4E3B\u8272\u65F6\uFF0C\u9875\u7B7E\u3001\u6765\u6E90\u7B5B\u9009\u3001\u8BE6\u60C5\u5F3A\u8C03\u4F1A\u4E00\u8D77\u53D8
   \uFF08\u5426\u5219\u300CAutoKill \u7D2B\u300D\u91CC\u8DF3\u51FA\u4E00\u4E2A\u6A59\u8272\u9AD8\u4EAE\u6309\u94AE\uFF0C\u4E00\u770B\u5C31\u662F\u62FC\u7684\uFF09
   \u6CE8\u610F\uFF1ACSS \u6CE8\u91CA\u91CC**\u4E0D\u80FD\u51FA\u73B0\u53CD\u5F15\u53F7**\uFF0C\u4F1A\u622A\u65AD MX_CSS \u6A21\u677F\u5B57\u7B26\u4E32\uFF08\u5DF2\u8E29\u4E09\u6B21\uFF09\u3002 */
.mx-segbtn.on{ background:var(--mx-accent); color:#fff;
  text-shadow:0 1px 1px rgba(0,0,0,.18); box-shadow:0 4px 14px var(--mx-accent-soft), inset 0 1px 0 rgba(255,255,255,.18); }
.mx-segbtn:active{ transform:translateY(1px); }
.mx-segbtn:focus-visible{ outline:2px solid var(--mx-accent); outline-offset:1px; }
.mx-div{ width:1px; height:18px; background:var(--mx-line); flex:none; margin:0 2px; }
.mx-chip{ flex:none; border:1px solid var(--mx-line); background:transparent; color:var(--mx-dim); font:inherit; font-size:12px;
  padding:3px 10px; border-radius:999px; cursor:pointer; white-space:nowrap; transition:all .13s; }
.mx-chip:hover{ color:var(--mx-text); border-color:var(--mx-faint); }
.mx-chip.on{ background:var(--mx-accent-soft); border-color:var(--mx-accent); color:var(--mx-text); font-weight:650; }
.mx-chip-n{ margin-left:5px; opacity:.6; font-variant-numeric:tabular-nums; }
.mx-count{ margin-left:auto; flex:none; font-size:11px; color:var(--mx-faint); font-variant-numeric:tabular-nums; white-space:nowrap; padding-left:8px; }
.mx-main{ flex:1; min-height:0; display:flex; flex-direction:column; }
/* \u5361\u7247\u533A\uFF1A**1:1 \u7528\u7ECF\u5178\u7248**\uFF08\u4E1A\u4E3B 2026-12-01 \u51B3\u5B9A\uFF09\u3002
   \u8FD9\u91CC\u53EA\u8D1F\u8D23\u300C\u4E00\u4E2A\u80FD\u6EDA\u7684\u5BB9\u5668 + \u5E03\u5C40\u53C2\u6570\u300D\uFF0C\u5361\u7247/\u7F51\u683C\u7EC4\u4EF6\u5168\u90E8\u6765\u81EA\u7ECF\u5178\u7248\uFF1B
   \u4E0B\u9762\u8FD9\u7EC4\u8986\u76D6\u6309\u300Cmemory-eternal-card-layout.md\u300D\u7684\u89C4\u8303**\u53EA\u5728\u6781\u7B80\u7248\u751F\u6548**
   \uFF08\u5168\u90E8\u6302\u5728 .mx-cards \u4F5C\u7528\u57DF\u4E0B\uFF0C\u7ECF\u5178\u7248\u4E0D\u53D7\u5F71\u54CD\uFF09\u3002 */
.mx-cards{ flex:1; min-height:0; overflow:auto; padding:8px 16px 40px; overscroll-behavior:contain; }
/* \u4E3B\u5185\u5BB9\u6536\u53E3\uFF08\u89C4\u8303 \xA73\uFF09\uFF1A4K \u4E0B\u4E0D\u65E0\u9650\u62C9\u6EE1 */
.mx-root .mx-cards > *{ max-width:1500px; margin-left:auto; margin-right:auto; }
/* \u7F51\u683C\uFF1A\u6700\u5C0F 360px\u3001\u95F4\u8DDD 16\u3001\u22651500 \u56FA\u5B9A 3 \u5217\uFF08\u89C4\u8303 \xA72/\xA73\uFF1B1600 \u5BBD\u4E0D\u518D\u6324 4 \u5217\uFF09 */
.mx-root .mx-cards .mc-grid{ margin:6px 0 0; gap:16px; align-items:start;
  grid-template-columns:repeat(auto-fill, minmax(360px, 1fr)); }
@media (min-width:1500px){ .mx-root .mx-cards .mc-grid{ grid-template-columns:repeat(3, minmax(0,1fr)); } }
@media (max-width:480px){ .mx-root .mx-cards .mc-grid{ grid-template-columns:minmax(0,1fr); gap:12px; } }
/* \u5361\u7247\u672C\u4F53\uFF08\u89C4\u8303 \xA74/\xA75\uFF09\uFF1Apadding 16/18\u3001\u5706\u89D2 14\u3001\u6700\u5C0F\u9AD8 190\u3001\u6807\u9898 2 \u884C\u3001\u6458\u8981 3 \u884C */
.mx-root .mx-cards .mx-cardwrap .mc-cardrow{ padding:16px 18px; border-radius:14px; min-height:190px; gap:8px; }
.mx-root .mx-cards .mc-v5-card-title{ font-size:13.5px; line-height:1.55; font-weight:600;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.mx-root .mx-cards .mc-v5-card-lead{ font-size:11px; line-height:1.6; display:-webkit-box;
  -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
/* \u89C4\u8303 \xA78\uFF1A\u5361\u7247\u4E0A\u6700\u591A\u4E24\u4E09\u4E2A\u5173\u952E\u6807\u7B7E\uFF0C\u5176\u4F59\u8FDB\u8BE6\u60C5\uFF1B\u4E0D\u8981\u300C+9\u300D\u8FD9\u79CD\u89D2\u6807 */
.mx-root .mx-cards .mc-tag.more{ display:none; }
/* \u5361\u7247\u5916\u58F3 = **\u771F\u6B63\u7684\u4E00\u5F20\u5361**\uFF08\u89C4\u8303 \xA74/\xA76\uFF09\uFF1A\u8FB9\u6846/\u5E95\u8272/\u5706\u89D2/\u5185\u8FB9\u8DDD/\u6700\u5C0F\u9AD8\u90FD\u5728\u8FD9\u91CC\uFF0C
   \u7ECF\u5178\u7248 CardRow \u5728\u5185\u90E8\u53D8\u6210\u300C\u65E0\u8FB9\u6846\u7684\u5185\u5BB9\u533A\u300D\uFF0C\u6765\u6E90\u4E24\u884C\u7528 margin-top:auto \u8D34\u5230\u5E95\u90E8\u3002
   \u8FD9\u6837\u6765\u6E90\u5C5E\u4E8E\u5361\u7247\u672C\u8EAB\uFF0C\u800C\u4E0D\u662F\u6D6E\u5728\u5361\u7247\u5916\u9762\u7684\u6CE8\u811A\u3002 */
.mx-cardwrap{ display:flex; flex-direction:column; min-width:0; box-sizing:border-box;
  padding:16px 18px; border:1px solid var(--mx-line); border-radius:14px; min-height:190px;
  background:var(--mx-panel); transition:border-color .13s, box-shadow .13s, transform .13s;
  /* \u5C4F\u5916\u5361\u7247\u4E0D\u53C2\u4E0E\u5E03\u5C40\u4E0E\u7ED8\u5236\uFF1A1 \u4E07+ \u5F20\u5E93\u300C\u52A0\u8F7D\u66F4\u591A\u300D\u540E\u6EDA\u52A8\u4ECD\u7136\u987A\u6ED1\u7684\u5173\u952E
     \uFF08\u7EAF CSS \u865A\u62DF\u5316\uFF0C\u4E0D\u9700\u8981 JS \u7B97\u884C\u9AD8\uFF09\u3002contain-intrinsic-size \u7ED9\u4E00\u4E2A\u5360\u4F4D\u9AD8\u5EA6\uFF0C\u907F\u514D\u6EDA\u52A8\u6761\u8DF3\u52A8\u3002 */
  content-visibility:auto; contain-intrinsic-size:auto 190px; }
/* \u52A0\u8F7D\u66F4\u591A\uFF1A\u5E95\u90E8\u6309\u94AE + \u8BA1\u6570 + \u5230\u91CF\u540E\u7684\u7B5B\u9009\u63D0\u793A */
.mx-more{ display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:8px 12px; padding:14px 0 6px; }
.mx-more-n{ font-size:11px; opacity:.6; font-variant-numeric:tabular-nums; }
.mx-more-hint{ flex-basis:100%; text-align:center; font-size:11px; color:#fbbf24; opacity:.9; }
.mx-cardwrap:hover{ border-color:var(--mx-accent); box-shadow:0 10px 30px rgba(0,0,0,.28); }
.mx-root .mx-cards .mx-cardwrap .mc-cardrow{ padding:0; border:0; border-radius:0; background:transparent;
  min-height:0; box-shadow:none; gap:8px; flex:1; }
.mx-root .mx-cards .mx-cardwrap .mc-cardrow:hover{ border:0; box-shadow:none; transform:none; }
.mx-src{ display:flex; flex-direction:column; gap:4px; margin-top:auto; padding:8px 0 0;
  font-size:11px; line-height:1.5; color:var(--mx-dim); min-width:0; }
.mx-src-l1{ display:flex; align-items:center; gap:5px; min-width:0; }
.mx-src-l1 > *, .mx-src-l2 > *{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-src-l1 b{ font-weight:600; color:var(--mx-text); }
.mx-src-scope{ flex:0 0 auto; padding:0 6px; border-radius:4px; font-size:9px; line-height:1.6;
  background:rgba(90,169,255,.12); color:#9fd0ff; }
.mx-src-scope.group{ background:rgba(57,217,138,.10); color:#8fe3b8; }
.mx-src-sep{ flex:0 0 auto; opacity:.45; }
.mx-src-l2{ display:flex; align-items:center; gap:5px; min-width:0; font-size:10.5px; opacity:.9; }
/* \u6765\u6E90\u7B5B\u9009\u9762\u677F\uFF1A\u5C55\u5F00\u5728\u7B5B\u9009\u6761\u4E0B\u9762\uFF08\u4E0D\u662F\u6D6E\u5C42 \u2014\u2014 \u7A84\u5C4F\u4E0D\u88AB\u88C1\u3001\u4E0D\u906E\u6321\u5361\u7247\uFF09 */
.mx-srcbar{ flex:none; display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px;
  padding:8px 12px; border-bottom:1px solid var(--mx-line-soft); background:var(--mx-panel); }
.mx-srcbar .grp{ display:flex; align-items:center; gap:4px; flex-wrap:wrap; min-width:0; }
.mx-srcbar .lbl{ font-size:10.5px; color:var(--mx-faint); white-space:nowrap; }
.mx-src-note{ flex-basis:100%; font-size:10.5px; color:#fbbf24; opacity:.9; line-height:1.5; }
/* \u8BE6\u60C5\u91CC\u7684\u6765\u6E90\u5757\uFF1A\u4E24\u5217\u81EA\u9002\u5E94\uFF0C\u957F\u503C\u7701\u7565\u53F7\uFF08hover \u6709 title\uFF09 */
.mx-md-src{ margin:0 0 12px; padding:8px 10px; border:1px solid var(--mx-line); border-radius:8px;
  background:var(--mx-panel-2); display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:4px 14px; font-size:11px; }
.mx-md-src-row{ display:flex; gap:6px; min-width:0; }
.mx-md-src-row span{ flex:none; color:var(--mx-faint); }
.mx-md-src-row b{ font-weight:600; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-empty{ margin:34px auto; max-width:420px; text-align:center; color:var(--mx-dim); border:1px dashed var(--mx-line); border-radius:12px; padding:26px 18px; }
.mx-empty b{ display:block; font-size:14px; color:var(--mx-text); margin-bottom:6px; }
.mx-empty p{ margin:0 0 12px; font-size:12px; line-height:1.6; }
.mx-btn{ border:1px solid var(--mx-line); background:var(--mx-panel-2); color:var(--mx-text); font:inherit; font-size:12px;
  padding:6px 12px; border-radius:8px; cursor:pointer; transition:all .13s; }
.mx-btn:hover{ border-color:var(--mx-accent); color:var(--mx-accent); }
.mx-btn.danger{ border-color:rgba(251,113,133,.5); color:#fb7185; }
.mx-btn.danger:hover{ background:rgba(251,113,133,.12); }
.mx-btn.ghost{ background:transparent; border-color:transparent; color:var(--mx-dim); }
/* ---- \u5361\u7247\u5185\u90E8\u6392\u7248\u6253\u78E8\uFF08\u53EA\u4F5C\u7528\u4E8E\u6781\u7B80\u7248\uFF09----
   \u76EE\u6807\uFF1A\u6807\u9898\u50CF\u300C\u4E00\u6761\u8981\u8BFB\u7684\u5185\u5BB9\u300D\uFF0C\u5DE5\u5177\u6309\u94AE\u9000\u5230\u80CC\u666F\uFF0C\u6765\u6E90\u4E0E\u6807\u7B7E\u4E0D\u62A2\u620F\u3002
   \u5168\u90E8\u6302\u5728 .mx-root .mx-cards \u4E0B\uFF0C\u7ECF\u5178\u7248\u4E00\u4E2A\u5B57\u90FD\u4E0D\u53D8\u3002 */
.mx-root .mx-cards .mc-v5-card-top{ gap:6px; }
.mx-root .mx-cards .mc-v5-card-tile{ width:22px; height:22px; border-radius:7px; font-size:12px; }
.mx-root .mx-cards .mc-v5-card-kind-name{ font-size:10.5px; letter-spacing:.02em; opacity:.85; }
.mx-root .mx-cards .mc-v5-card-time{ font-size:10.5px; opacity:.66; font-variant-numeric:tabular-nums; }
.mx-root .mx-cards .mc-v5-core,
.mx-root .mx-cards .mc-v5-pin{ font-size:10px; padding:1px 7px; border-radius:999px; opacity:.55; transition:opacity .13s, color .13s; }
.mx-root .mx-cards .mx-cardwrap:hover .mc-v5-core,
.mx-root .mx-cards .mx-cardwrap:hover .mc-v5-pin{ opacity:1; }
.mx-root .mx-cards .mc-v5-card-title{ font-size:14px; font-weight:650; line-height:1.5; letter-spacing:-.01em; margin:2px 0 0; }
.mx-root .mx-cards .mc-v5-card-insight{ margin-top:1px; }
.mx-root .mx-cards .mc-v5-insight-k{ font-size:9.5px; padding:0 5px; border-radius:4px; opacity:.72; }
.mx-root .mx-cards .mc-v5-card-lead{ font-size:11.5px; line-height:1.62; color:var(--mx-dim); }
.mx-root .mx-cards .mc-v5-card-tags{ gap:4px; margin-top:auto; padding-top:6px; }
.mx-root .mx-cards .mc-tag{ font-size:10px; padding:1px 7px; border-radius:999px; border-color:transparent;
  background:rgba(127,127,127,.13); color:var(--mx-dim); }
.mx-root .mx-cards .mc-tag-type{ background:var(--mx-accent-soft); color:var(--mx-text); }
.mx-root .mx-cards .mc-v5-card-foot{ font-size:10px; opacity:.66; }
.mx-root .mx-cards .mc-v5-conn b{ font-variant-numeric:tabular-nums; }
.mx-root .mx-cards .mc-card-del{ opacity:.3; }
.mx-root .mx-cards .mx-cardwrap:hover .mc-card-del{ opacity:.85; }

/* ---- \u8BE6\u60C5\uFF1A\u53F3\u4FA7\u62BD\u5C49\uFF08\u7A84\u5C4F\u5168\u5C4F\uFF09 ---- */
.mx-sheet-mask{ position:fixed; inset:0; z-index:80; background:rgba(6,8,12,.55); display:flex; justify-content:flex-end; animation:mx-fade .16s ease; }
.mx-sheet{ width:min(760px,100%); height:100%; display:flex; flex-direction:column; background:var(--mx-bg);
  border-left:1px solid var(--mx-line); box-shadow:-18px 0 50px rgba(0,0,0,.35); animation:mx-slide .18s ease; }
.mx-sheet-head{ flex:none; display:flex; align-items:flex-start; gap:10px; padding:12px 16px; border-bottom:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-sheet-head .t{ flex:1; min-width:0; }
.mx-sheet-title{ font-size:15px; font-weight:700; line-height:1.4; overflow-wrap:anywhere; }
.mx-sheet-sub{ margin-top:3px; font-size:11px; color:var(--mx-faint); line-height:1.6; overflow-wrap:anywhere; }
.mx-x{ flex:none; border:0; background:transparent; color:var(--mx-dim); font-size:19px; line-height:1; cursor:pointer; padding:2px 6px; border-radius:6px; }
.mx-x:hover{ color:var(--mx-text); background:var(--mx-panel-2); }
.mx-sheet-body{ flex:1; min-height:0; overflow:auto; padding:16px 18px 28px; }
.mx-sheet-foot{ flex:none; display:flex; align-items:center; gap:8px; padding:10px 16px; border-top:1px solid var(--mx-line); background:var(--mx-panel); }
.mx-sheet-foot .path{ flex:1; min-width:0; font-size:11px; color:var(--mx-faint); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mx-sheet-foot .path b{ color:var(--mx-dim); font-weight:600; }
/* ---- \u8BE6\u60C5\u6B63\u6587\uFF08\u6781\u7B80\u7248\u81EA\u5DF1\u7684 Markdown \u6392\u7248\uFF0C\u4E0D\u590D\u7528\u7ECF\u5178\u7248 .md-doc\uFF09 ---- */
.mx-md{ font-size:13px; line-height:1.72; color:var(--mx-text); overflow-wrap:anywhere; }
.mx-md p.md-p{ margin:0 0 10px; }
.mx-md .md-h{ display:flex; align-items:center; gap:6px; margin:16px 0 7px; font-weight:700; font-size:13.5px; }
.mx-md .md-h-h1{ font-size:15px; }
.mx-md .md-ico{ flex:none; }
.mx-md ul.md-ul, .mx-md ol.md-ol{ margin:0 0 10px; padding-left:20px; }
.mx-md li{ margin:2px 0; }
.mx-md pre.md-pre{ margin:0 0 10px; padding:10px 12px; border-radius:8px; background:var(--mx-panel-2); border:1px solid var(--mx-line);
  overflow:auto; font-family:ui-monospace,Consolas,Menlo,monospace; font-size:11.5px; line-height:1.6; }
.mx-md .md-callout{ display:flex; gap:7px; margin:0 0 10px; padding:8px 11px; border-radius:8px; font-size:12.5px;
  background:var(--mx-panel-2); border:1px solid var(--mx-line); border-left-width:3px; }
.mx-md .md-c-ok{ border-left-color:#34d399; } .mx-md .md-c-warn{ border-left-color:#fbbf24; }
.mx-md .md-c-bad{ border-left-color:#fb7185; } .mx-md .md-c-info{ border-left-color:#60a5fa; }
.mx-md .md-c-plan{ border-left-color:#a78bfa; } .mx-md .md-c-idea{ border-left-color:#f472b6; }
.mx-md hr.md-hr{ border:0; border-top:1px solid var(--mx-line); margin:14px 0; }
.mx-md a{ color:var(--mx-accent); }
.mx-md code{ padding:1px 4px; border-radius:4px; background:var(--mx-panel-2); font-family:ui-monospace,Consolas,Menlo,monospace; font-size:11.5px; }
.mx-md mark.mc-hl{ background:#fde68a; color:#3b2f00; border-radius:3px; padding:0 2px; }
.mx-graphwrap{ flex:1; min-height:0; display:flex; flex-direction:column; padding:8px 12px 12px; }
.mx-graphwrap .me-graph{ flex:1; min-height:0; }
.mx-flowwrap{ flex:1; min-height:0; display:flex; flex-direction:column; }
.mx-toast{ position:fixed; left:50%; transform:translateX(-50%); top:16px; z-index:120; max-width:88vw;
  padding:8px 16px; border-radius:10px; font-size:12.5px; font-weight:600; color:#fff; background:rgba(20,22,26,.96);
  border-left:3px solid #34d399; box-shadow:0 12px 34px rgba(0,0,0,.42); animation:mx-fade .18s ease; }
.mx-toast.bad{ border-left-color:#fb7185; }
@keyframes mx-fade{ from{ opacity:0 } to{ opacity:1 } }
@keyframes mx-slide{ from{ transform:translateX(22px); opacity:.4 } to{ transform:none; opacity:1 } }
@media (max-width:640px){
  .mx-top{ flex-wrap:wrap; row-gap:8px; }
  .mx-search{ order:3; flex-basis:100%; }
  .mx-sys{ display:none; }
  .mx-sheet{ border-left:0; }
  .mx-sheet-body{ padding:14px 14px 24px; }
}
@media (prefers-reduced-motion: reduce){
  .mx-sheet, .mx-sheet-mask, .mx-toast{ animation:none; transition:none; }
}
`;
  function fmtTime2(iso) {
    const t = new Date(iso || 0).getTime();
    if (!t) return "";
    const d = new Date(t);
    const now = /* @__PURE__ */ new Date();
    const pad = /* @__PURE__ */ __name((n) => String(n).padStart(2, "0"), "pad");
    const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return hm;
    const sameYear = d.getFullYear() === now.getFullYear();
    return (sameYear ? "" : d.getFullYear() + "-") + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + hm;
  }
  __name(fmtTime2, "fmtTime");
  function activeSrcCount(f) {
    return Object.values(f || {}).filter(Boolean).length;
  }
  __name(activeSrcCount, "activeSrcCount");
  function MinimalLibrary({ lang = "zh", inModal = false, uiMode = "minimal", onSwitchUiMode = null, onSwitchLang = null, kit: kit2 = null }) {
    const T = MX_TEXT[lang] || MX_TEXT.zh;
    const {
      CardRow,
      GraphView,
      CardsSkeleton,
      CSS: CLASSIC_CSS,
      ZH,
      EN,
      getApiTarget,
      stripRepeatedTitle,
      brandIcon,
      renderMd,
      splitFrontmatter,
      uiState,
      patchUiState,
      putShellCache,
      readShellCache
    } = kit2 || {};
    if (!CardRow || !GraphView || !CLASSIC_CSS || !renderMd || !splitFrontmatter || !uiState || !patchUiState) {
      return /* @__PURE__ */ jsxs("div", { style: { padding: "48px 20px", textAlign: "center", font: "13px/1.7 system-ui, Segoe UI, sans-serif", color: "#9aa7b4" }, children: [
        /* @__PURE__ */ jsx("b", { style: { color: "#e6edf3", display: "block", marginBottom: 6 }, children: "\u6781\u7B80\u7248\u4E0E\u5F53\u524D\u9875\u9762\u7248\u672C\u4E0D\u5339\u914D" }),
        /* @__PURE__ */ jsx("span", { children: "\u8BF7\u5237\u65B0\u9875\u9762\uFF1B\u4ECD\u7136\u5982\u6B64\u8BF4\u660E\u5B89\u88C5\u5305\u91CC\u7684 web/app.js \u4E0E web/minimal.js \u4E0D\u662F\u540C\u4E00\u6B21\u6784\u5EFA\u3002" })
      ] });
    }
    const embed = useMemo(() => {
      try {
        const sp = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
        const title = String(sp.get("title") || "").trim().slice(0, 40);
        const accentRaw = String(sp.get("accent") || "").trim();
        const accent = /^#[0-9a-f]{6}$/i.test(accentRaw) ? accentRaw : "";
        const hide = String(sp.get("hide") || "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => x === "cards" || x === "flow" || x === "graph");
        return { title, accent, hide };
      } catch {
        return { title: "", accent: "", hide: [] };
      }
    }, []);
    const t = useCallback((k) => {
      const mine = MX_TEXT[lang] || MX_TEXT.zh;
      if (mine && mine[k]) return mine[k];
      const dict = lang === "en" ? EN : ZH;
      return dict && dict[k] || ZH && ZH[k] || k;
    }, [lang]);
    const boot = useRef(null);
    if (boot.current === null) {
      boot.current = { cache: readShellCache(), state: { ...uiState } };
    }
    const cache = boot.current.cache;
    const [cloudOn, setCloudOn] = useState(() => !!getApiTarget());
    useEffect(() => {
      const sync = /* @__PURE__ */ __name(() => setCloudOn(!!getApiTarget()), "sync");
      sync();
      try {
        window.addEventListener("me-cloud-resynced", sync);
      } catch {
      }
      return () => {
        try {
          window.removeEventListener("me-cloud-resynced", sync);
        } catch {
        }
      };
    }, []);
    const deep = useMemo(() => {
      try {
        const sp = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
        return { tab: sp.get("tab") || "", q: String(sp.get("q") || "").slice(0, 200) };
      } catch {
        return { tab: "", q: "" };
      }
    }, []);
    const [overview, setOverview] = useState(cache ? cache.overview : null);
    const [rawCards, setRawCards] = useState(cache ? cache.cards : []);
    const [srcFilters, setSrcFilters] = useState(EMPTY_FILTERS);
    const [srcOpen, setSrcOpen] = useState(false);
    const [srcServed, setSrcServed] = useState(true);
    const cards = useMemo(() => filterCards(rawCards, srcFilters), [rawCards, srcFilters]);
    const facets = useMemo(() => collectFacets(rawCards), [rawCards]);
    const [total, setTotal] = useState(cache ? cache.total : 0);
    const [loading, setLoading] = useState(!(cache && cache.cards && cache.cards.length));
    const [error, setError] = useState("");
    const canView = /* @__PURE__ */ __name((v) => !embed.hide.includes(v), "canView");
    const [view, setView] = useState(() => {
      if ((deep.tab === "graph" || deep.tab === "flow") && canView(deep.tab)) return deep.tab;
      if (canView("cards")) return "cards";
      return canView("flow") ? "flow" : "graph";
    });
    const [visited, setVisited] = useState(() => /* @__PURE__ */ new Set([view]));
    const [query, setQuery] = useState(() => deep.q || boot.current.state.query || "");
    const [kind, setKind] = useState(() => boot.current.state.kind || "all");
    const [tag, setTag] = useState(() => boot.current.state.tag || "");
    const [allKinds, setAllKinds] = useState(false);
    const [pinned, setPinned] = useState(() => {
      try {
        return new Set(JSON.parse(localStorage.getItem("me-pinned-v5") || "[]"));
      } catch {
        return /* @__PURE__ */ new Set();
      }
    });
    const togglePin = useCallback((path) => {
      setPinned((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        try {
          localStorage.setItem("me-pinned-v5", JSON.stringify([...next]));
        } catch {
        }
        return next;
      });
    }, []);
    const [sheet, setSheet] = useState(() => boot.current.state.cardPath ? { path: boot.current.state.cardPath, title: "", kind: "knowledge", status: "approved", loading: true, text: "", error: "" } : null);
    const [toast, setToast] = useState(null);
    const connMap = useMemo(() => {
      const HOT_TAG = 60;
      const sets = cards.map((c) => ({ path: c.path, set: new Set(userTags(c)) }));
      const buckets = /* @__PURE__ */ new Map();
      for (const x of sets) {
        for (const t2 of x.set) {
          let arr = buckets.get(t2);
          if (!arr) {
            arr = [];
            buckets.set(t2, arr);
          }
          arr.push(x.path);
        }
      }
      const m = {};
      for (const x of sets) {
        let n = 0;
        const seen = /* @__PURE__ */ new Set();
        for (const t2 of x.set) {
          const arr = buckets.get(t2);
          if (!arr || arr.length > HOT_TAG) continue;
          for (const p of arr) {
            if (p !== x.path && !seen.has(p)) {
              seen.add(p);
              n++;
            }
          }
        }
        m[x.path] = n;
      }
      return m;
    }, [cards]);
    const seqRef = useRef(0);
    const searchTimer = useRef(null);
    const toastTimer = useRef(null);
    const notify = useCallback((ok, msg) => {
      setToast({ ok, msg });
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 2200);
    }, []);
    const load = useCallback(async (opts = {}) => {
      const seq = ++seqRef.current;
      const q = opts.query !== void 0 ? opts.query : query;
      const k = opts.kind !== void 0 ? opts.kind : kind;
      const tg = opts.tag !== void 0 ? opts.tag : tag;
      const sf = opts.srcFilters !== void 0 ? opts.srcFilters : srcFilters;
      const quiet = !!opts.quiet;
      if (!quiet) {
        setLoading(true);
        setError("");
      }
      try {
        const qs = new URLSearchParams();
        if (k && k !== "all") qs.set("kind", k);
        if (String(q).trim()) qs.set("q", String(q).trim());
        if (tg) qs.set("tag", tg);
        const extra = filterToQuery(sf);
        for (const key of Object.keys(extra)) qs.set(key, extra[key]);
        qs.set("status", "all");
        qs.set("limit", String(PAGE_LIMIT));
        const [listRes, ovRes] = await Promise.all([
          fetch(`${API}/cards?${qs.toString()}`).then((r) => r.json()).catch(() => null),
          fetch(`${API}/overview`).then((r) => r.json()).catch(() => null)
        ]);
        if (seq !== seqRef.current) return;
        if (listRes && listRes.ok) {
          setRawCards(Array.isArray(listRes.cards) ? listRes.cards : []);
          setSrcServed(listRes.serverFiltered === true);
          setTotal(Number(listRes.total) || 0);
          setError("");
        } else if (!quiet) {
          setError(listRes && listRes.error || "HTTP");
        }
        if (ovRes && ovRes.ok) setOverview(ovRes);
      } catch (e) {
        if (seq === seqRef.current && !quiet) setError(String(e && e.message || e));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    }, [query, kind, tag, srcFilters]);
    const [loadingMore, setLoadingMore] = useState(false);
    const loadMore = useCallback(async () => {
      if (loadingMore) return;
      if (rawCards.length >= total) return;
      const mySeq = seqRef.current;
      setLoadingMore(true);
      try {
        const qs = new URLSearchParams();
        if (kind && kind !== "all") qs.set("kind", kind);
        if (String(query).trim()) qs.set("q", String(query).trim());
        if (tag) qs.set("tag", tag);
        const extra = filterToQuery(srcFilters);
        for (const key of Object.keys(extra)) qs.set(key, extra[key]);
        qs.set("status", "all");
        qs.set("limit", String(PAGE_LIMIT));
        qs.set("offset", String(rawCards.length));
        const r = await fetch(`${API}/cards?${qs.toString()}`).then((x) => x.json()).catch(() => null);
        if (mySeq !== seqRef.current) return;
        if (r && r.ok) {
          const more = Array.isArray(r.cards) ? r.cards : [];
          setRawCards((prev) => {
            const seen = new Set(prev.map((c) => c.path));
            return prev.concat(more.filter((c) => !seen.has(c.path)));
          });
          if (typeof r.total === "number") setTotal(r.total);
        }
      } finally {
        setLoadingMore(false);
      }
    }, [loadingMore, rawCards.length, total, kind, query, tag, srcFilters]);
    const applySrc = /* @__PURE__ */ __name((next) => {
      setSrcFilters(next);
      load({ srcFilters: next });
    }, "applySrc");
    const toggleSrc = /* @__PURE__ */ __name((key, value) => {
      const cur = srcFilters[key];
      applySrc({ ...srcFilters, [key]: cur === value ? "" : value });
    }, "toggleSrc");
    const [retagBusy, setRetagBusy] = useState(false);
    const runRetag = /* @__PURE__ */ __name(async () => {
      if (retagBusy) return;
      setRetagBusy(true);
      try {
        const post = /* @__PURE__ */ __name((body) => fetch(`${API}/cards/retag`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        }).then((x) => x.json()).catch(() => null), "post");
        const preview = await post({ dryRun: true });
        if (!preview || preview.ok !== true) {
          const detail = String(preview && preview.error || "");
          notify(false, /未知接口|unknown|not found|404/i.test(detail) || !detail ? T.retagUnsupported : detail);
          return;
        }
        const changed = Number(preview.changed ?? preview.matched ?? 0);
        if (!changed) {
          notify(true, T.retagEmpty);
          return;
        }
        const ask = lang !== "zh" ? `Backfill source tags on ${changed} card(s)?` : `\u5C06\u56DE\u586B ${changed} \u5F20\u5361\u7684\u6765\u6E90\u6807\u7B7E\uFF0C\u7EE7\u7EED\uFF1F`;
        if (typeof window !== "undefined" && !window.confirm(ask)) return;
        const done = await post({ dryRun: false });
        if (done && done.ok !== false) {
          const n = Number(done.changed ?? done.done ?? changed);
          notify(true, lang === "zh" ? "\u5DF2\u56DE\u586B " + n + " \u5F20" : "Backfilled " + n + " card(s)");
          load({ quiet: true });
        } else {
          notify(false, done && done.error || T.retagUnsupported);
        }
      } finally {
        setRetagBusy(false);
      }
    }, "runRetag");
    useEffect(() => {
      load({ quiet: !!(cache && cache.cards && cache.cards.length) });
      return () => {
        if (searchTimer.current) clearTimeout(searchTimer.current);
        if (toastTimer.current) clearTimeout(toastTimer.current);
      };
    }, []);
    useEffect(() => {
      putShellCache({ overview, cards: rawCards, total });
    }, [overview, rawCards, total]);
    useEffect(() => {
      patchUiState({ cardPath: sheet ? sheet.path : null });
    }, [sheet]);
    const onSearch = /* @__PURE__ */ __name((value) => {
      setQuery(value);
      patchUiState({ query: value });
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(() => load({ query: value }), 180);
    }, "onSearch");
    const pickKind = /* @__PURE__ */ __name((k) => {
      const next = k || "all";
      setKind(next);
      patchUiState({ kind: next, tag: "" });
      if (next !== kind) setTag("");
      load({ kind: next, tag: "" });
    }, "pickKind");
    const clearFilters = /* @__PURE__ */ __name(() => {
      setKind("all");
      setTag("");
      setQuery("");
      setSrcFilters(EMPTY_FILTERS);
      patchUiState({ kind: "all", tag: "", query: "" });
      load({ kind: "all", tag: "", query: "", srcFilters: EMPTY_FILTERS });
    }, "clearFilters");
    const pickTag = /* @__PURE__ */ __name((raw) => {
      const next = String(raw || "");
      const active = tag === next ? "" : next;
      setTag(active);
      patchUiState({ tag: active });
      if (active && active.indexOf("\u77E5\u8BC6\u7C7B\u578B:") === 0 && kind !== "all") {
        setKind("all");
        patchUiState({ kind: "all" });
        load({ kind: "all", tag: active });
        return;
      }
      load({ tag: active });
    }, "pickTag");
    const changeKind = /* @__PURE__ */ __name(async (path, nextKind) => {
      if (!path || !nextKind) return;
      try {
        const r = await fetch(`${API}/card-kind`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, kind: nextKind })
        }).then((x) => x.json()).catch(() => null);
        if (r && r.ok) {
          setRawCards((prev) => prev.map((c) => c.path === path ? { ...c, kind: r.kind || nextKind } : c));
          notify(true, nextKind === "core" ? "\u5DF2\u8BBE\u4E3A\u6838\u5FC3\u8BB0\u5FC6" : "\u5DF2\u53D6\u6D88\u6838\u5FC3\u8BB0\u5FC6");
          load({ quiet: true });
        } else notify(false, r && r.error || "\u8BBE\u7F6E\u5931\u8D25");
      } catch (e) {
        notify(false, e && e.message || "\u8BBE\u7F6E\u5931\u8D25");
      }
    }, "changeKind");
    const goView = /* @__PURE__ */ __name((v) => {
      setView(v);
      setVisited((s) => s.has(v) ? s : new Set(s).add(v));
      patchUiState({ view: v });
    }, "goView");
    const openColumnInList = /* @__PURE__ */ __name((dim, key) => {
      if (dim === "scene") {
        const scene = key === "group" || key === "private" ? key : "";
        applySrc({ ...srcFilters, scene });
        goView("cards");
        return;
      }
      if (dim === "bot") {
        const bot = key && key !== "unknown" ? key : "";
        applySrc({ ...srcFilters, bot });
        goView("cards");
        return;
      }
      pickKind(key);
      goView("cards");
    }, "openColumnInList");
    const openCard = useCallback(async (card) => {
      const path = card && (card.path || card.id);
      if (!path) return;
      const status = card.status || "approved";
      setSheet({ ...card || {}, path, title: card.title || "", kind: card.kind || "knowledge", status, loading: true, text: "", error: "" });
      try {
        const qs = "?path=" + encodeURIComponent(path) + (status !== "approved" ? "&status=" + encodeURIComponent(status) : "");
        const r = await fetch(`${API}/card${qs}`).then((x) => x.json()).catch(() => null);
        setSheet((s) => {
          if (!s || s.path !== path) return s;
          if (r && r.ok) return { ...s, loading: false, text: String(r.text || ""), status: r.status || s.status };
          return { ...s, loading: false, error: r && r.error || "HTTP" };
        });
      } catch (e) {
        setSheet((s) => s && s.path === path ? { ...s, loading: false, error: String(e && e.message || e) } : s);
      }
    }, []);
    useEffect(() => {
      if (boot.current.state.cardPath && !sheet) openCard({ path: boot.current.state.cardPath });
    }, []);
    const dropOne = /* @__PURE__ */ __name((path) => {
      setRawCards((prev) => prev.filter((c) => c.path !== path));
      setTotal((n) => Math.max(0, n - 1));
    }, "dropOne");
    const doDelete = /* @__PURE__ */ __name(async (path) => {
      if (!path) return;
      try {
        const r = await fetch(`${API}/delete?path=${encodeURIComponent(path)}`).then((x) => x.json()).catch(() => null);
        if (r && r.ok) {
          dropOne(path);
          setSheet((s) => s && s.path === path ? null : s);
          notify(true, T.delOk);
          load({ quiet: true });
        } else notify(false, r && r.error || T.delFail);
      } catch (e) {
        notify(false, e && e.message || T.delFail);
      }
    }, "doDelete");
    const deleteCard = /* @__PURE__ */ __name((path) => {
      doDelete(path);
    }, "deleteCard");
    const removeCard = /* @__PURE__ */ __name(async (path) => {
      if (!path) return;
      if (typeof window !== "undefined" && !window.confirm(T.delConfirm)) return;
      await doDelete(path);
    }, "removeCard");
    const archiveCard = /* @__PURE__ */ __name(async (path) => {
      if (!path) return;
      if (typeof window !== "undefined" && !window.confirm(T.archiveConfirm)) return;
      try {
        const r = await fetch(`${API}/cards/bulk`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "archive", paths: [path], dryRun: false })
        }).then((x) => x.json()).catch(() => null);
        if (r && r.ok && !(Array.isArray(r.failed) && r.failed.length)) {
          dropOne(path);
          setSheet((s) => s && s.path === path ? null : s);
          notify(true, T.archiveOk);
          load({ quiet: true });
        } else {
          const why = r && Array.isArray(r.failed) && r.failed[0] ? r.failed[0].reason : r && r.error;
          notify(false, why || T.archiveFail);
        }
      } catch (e) {
        notify(false, e && e.message || T.archiveFail);
      }
    }, "archiveCard");
    useEffect(() => {
      if (!sheet) return void 0;
      const onKey = /* @__PURE__ */ __name((e) => {
        if (e && e.key === "Escape") setSheet(null);
      }, "onKey");
      try {
        window.addEventListener("keydown", onKey);
      } catch {
      }
      return () => {
        try {
          window.removeEventListener("keydown", onKey);
        } catch {
        }
      };
    }, [sheet]);
    const sheetBody = useMemo(() => {
      if (!sheet || !sheet.text) return { html: "", meta: [] };
      const { meta, body } = splitFrontmatter(sheet.text);
      const clean = stripRepeatedTitle(body || "", sheet.title || "");
      return { html: renderMd(clean), meta };
    }, [sheet]);
    const sheetSrcRows = useMemo(() => {
      if (!sheet) return [];
      const src = parseSource(sheet);
      const labelOf = {
        hostId: T.srcHostId,
        bot: T.srcBot,
        platform: T.srcPlatform,
        agent: T.srcAgent,
        person: T.srcPerson,
        nick: T.srcNick,
        session: T.srcSession,
        scope: T.srcScope,
        visibility: T.srcVisibility,
        group: T.srcGroup,
        replyTo: T.srcReply,
        memtype: T.srcMemtype
      };
      return Object.keys(labelOf).filter((k) => src[k]).map((k) => [labelOf[k], String(src[k])]);
    }, [sheet, T]);
    const kinds = allKinds ? KIND_IDS : KIND_PRIMARY;
    const byKind = overview && overview.byKind || {};
    const knownTotal = Number(overview && overview.total);
    const version = overview && (overview.pkgVersion || overview.version) || "";
    const hasNarrowing = !!(String(query || "").trim() || tag || kind && kind !== "all");
    return /* @__PURE__ */ jsxs(
      "div",
      {
        className: "mx-root memory-eternal-root me-v5",
        "data-skin": "default",
        "data-ui-mode": "minimal",
        style: embed.accent ? { "--mx-accent": embed.accent, "--mx-accent-soft": embed.accent + "26" } : void 0,
        children: [
          /* @__PURE__ */ jsx("style", { children: CLASSIC_CSS }),
          /* @__PURE__ */ jsx("style", { children: MX_CSS }),
          /* @__PURE__ */ jsxs("header", { className: "mx-top", children: [
            /* @__PURE__ */ jsxs("span", { className: "mx-brand", children: [
              /* @__PURE__ */ jsx("img", { className: "mx-logo", src: brandIcon, alt: "" }),
              /* @__PURE__ */ jsx("span", { className: "mx-brandname", children: embed.title || T.brand })
            ] }),
            /* @__PURE__ */ jsx(UiModeSwitch, { mode: uiMode, onSwitch: onSwitchUiMode, lang, hint: T.modeHint }),
            onSwitchLang ? /* @__PURE__ */ jsx(LangSwitch, { lang, onSwitch: onSwitchLang, hint: T.langHint, compact: true }) : null,
            /* @__PURE__ */ jsxs("label", { className: "mx-search", children: [
              /* @__PURE__ */ jsxs("svg", { className: "ico", viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: "1.7", "aria-hidden": "true", children: [
                /* @__PURE__ */ jsx("circle", { cx: "7", cy: "7", r: "4.4" }),
                /* @__PURE__ */ jsx("path", { d: "M10.4 10.4 14 14", strokeLinecap: "round" })
              ] }),
              /* @__PURE__ */ jsx(
                "input",
                {
                  type: "text",
                  value: query,
                  onChange: (e) => onSearch(e.target.value),
                  placeholder: T.search,
                  "aria-label": T.search,
                  spellCheck: "false"
                }
              )
            ] }),
            /* @__PURE__ */ jsxs("span", { className: "mx-sys", title: cloudOn ? T.cloud : T.local, children: [
              /* @__PURE__ */ jsx("i", {}),
              cloudOn ? T.cloud : T.local,
              version ? " \xB7 v" + String(version).replace(/^v/, "") : ""
            ] })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "mx-bar", children: [
            /* @__PURE__ */ jsx("div", { className: "mx-seg", role: "tablist", "aria-label": embed.title || T.brand, children: [
              ["cards", "\u{1F5C2}\uFE0F", T.viewCards],
              ["flow", "\u{1F500}", T.viewFlow],
              ["graph", "\u{1F578}\uFE0F", T.viewGraph]
            ].filter(([k]) => canView(k)).map(([k, ico, label]) => /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                role: "tab",
                "data-view": k,
                "aria-selected": view === k,
                className: "mx-segbtn" + (view === k ? " on" : ""),
                onClick: () => goView(k),
                children: [
                  /* @__PURE__ */ jsx("span", { className: "ico", "aria-hidden": "true", children: ico }),
                  label
                ]
              },
              k
            )) }),
            view === "cards" && /* @__PURE__ */ jsxs(Fragment2, { children: [
              /* @__PURE__ */ jsx("span", { className: "mx-div" }),
              /* @__PURE__ */ jsxs("button", { type: "button", className: "mx-chip" + (kind === "all" ? " on" : ""), onClick: () => pickKind("all"), children: [
                T.kAll,
                /* @__PURE__ */ jsx("span", { className: "mx-chip-n", children: Number.isFinite(knownTotal) ? knownTotal : total })
              ] }),
              kinds.map((k) => /* @__PURE__ */ jsxs("button", { type: "button", className: "mx-chip" + (kind === k ? " on" : ""), onClick: () => pickKind(k), children: [
                T[T_LABEL_KEY[k]] || k,
                /* @__PURE__ */ jsx("span", { className: "mx-chip-n", children: byKind[k] ?? 0 })
              ] }, k)),
              /* @__PURE__ */ jsx("button", { type: "button", className: "mx-chip", onClick: () => setAllKinds((v) => !v), children: allKinds ? T.fewer : T.more }),
              /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "mx-chip" + (hasFilters(srcFilters) ? " on" : ""),
                  onClick: () => setSrcOpen((v) => !v),
                  "aria-expanded": srcOpen,
                  title: T.sourcePanel,
                  children: [
                    T.source,
                    hasFilters(srcFilters) ? " \xB7 " + activeSrcCount(srcFilters) : ""
                  ]
                }
              ),
              tag && /* @__PURE__ */ jsxs("button", { type: "button", className: "mx-chip on", onClick: () => {
                setTag("");
                patchUiState({ tag: "" });
                load({ tag: "" });
              }, children: [
                tag,
                " \u2715"
              ] }),
              /* @__PURE__ */ jsxs("span", { className: "mx-count", children: [
                cards.length,
                Math.max(knownTotal || 0, total || 0, cards.length) ? " / " + Math.max(knownTotal || 0, total || 0, cards.length) : "",
                " ",
                T.cardsUnit
              ] })
            ] })
          ] }),
          view === "cards" && srcOpen && /* @__PURE__ */ jsxs("div", { className: "mx-srcbar", children: [
            [
              ["bot", T.fBot, facets.bot || []],
              ["person", T.fPerson, facets.person || []],
              ["session", T.fSession, facets.session || []],
              ["memtype", T.fMemtype, facets.memtype || []]
            ].map(([key, label, list]) => /* @__PURE__ */ jsxs("div", { className: "grp", children: [
              /* @__PURE__ */ jsx("span", { className: "lbl", children: label }),
              list.length === 0 ? /* @__PURE__ */ jsx("span", { className: "lbl", children: "\u2014" }) : list.slice(0, 8).map((x) => /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "mx-chip" + (srcFilters[key] === x.value ? " on" : ""),
                  title: x.value,
                  onClick: () => toggleSrc(key, x.value),
                  children: [
                    maskId(x.value),
                    /* @__PURE__ */ jsx("span", { className: "mx-chip-n", children: x.n })
                  ]
                },
                x.value
              ))
            ] }, key)),
            /* @__PURE__ */ jsxs("div", { className: "grp", children: [
              /* @__PURE__ */ jsx("span", { className: "lbl", children: T.fScene }),
              [["group", T.sceneGroup], ["private", T.scenePrivate]].map(([v, label]) => /* @__PURE__ */ jsx("button", { type: "button", className: "mx-chip" + (srcFilters.scene === v ? " on" : ""), onClick: () => toggleSrc("scene", v), children: label }, v))
            ] }),
            hasFilters(srcFilters) && /* @__PURE__ */ jsxs("button", { type: "button", className: "mx-chip", onClick: () => applySrc({ ...EMPTY_FILTERS }), children: [
              T.clearSrc,
              " \u2715"
            ] }),
            /* @__PURE__ */ jsx("span", { style: { flex: 1 } }),
            /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn ghost", style: { padding: "3px 8px", fontSize: 11 }, onClick: runRetag, children: retagBusy ? T.retagPreviewing : T.retag }),
            !facets.bot.length && !facets.person.length && !facets.session.length && /* @__PURE__ */ jsx("span", { className: "mx-src-note", children: T.noSource }),
            hasFilters(srcFilters) && !srcServed && /* @__PURE__ */ jsx("span", { className: "mx-src-note", children: T.localFilter })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "mx-main", children: [
            /* @__PURE__ */ jsx("div", { className: "mx-cards", style: { display: view === "cards" ? "block" : "none" }, children: loading && !cards.length ? /* @__PURE__ */ jsx(CardsSkeleton, { n: 8 }) : error && !cards.length ? /* @__PURE__ */ jsxs("div", { className: "mx-empty", children: [
              /* @__PURE__ */ jsxs("b", { children: [
                "\u26A0 ",
                T.errorPrefix
              ] }),
              /* @__PURE__ */ jsx("p", { children: error }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn", onClick: () => load(), children: T.retry })
            ] }) : !cards.length ? /* @__PURE__ */ jsxs("div", { className: "mx-empty", children: [
              /* @__PURE__ */ jsx("b", { children: hasNarrowing ? T.noMatchTitle : T.emptyTitle }),
              /* @__PURE__ */ jsx("p", { children: hasNarrowing ? T.noMatchHint : T.emptyHint }),
              hasNarrowing && /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn", onClick: clearFilters, children: T.clear })
            ] }) : /* @__PURE__ */ jsxs(Fragment2, { children: [
              /* @__PURE__ */ jsx("div", { className: "mc-grid", children: cards.map((card) => {
                const srcLine = cardSourceLines(card, { zh: lang === "zh" });
                const cardView = { ...card, tags: userTags(card) };
                return /* @__PURE__ */ jsxs("div", { className: "mx-cardwrap", children: [
                  /* @__PURE__ */ jsx(
                    CardRow,
                    {
                      card: cardView,
                      t,
                      query: query.trim(),
                      onOpen: openCard,
                      onDelete: deleteCard,
                      onTagClick: pickTag,
                      pinned: pinned.has(card.path),
                      onPin: togglePin,
                      onCore: changeKind,
                      links: connMap[card.path] || 0
                    }
                  ),
                  srcLine.has && /* @__PURE__ */ jsxs("div", { className: "mx-src", title: [srcLine.line1Text, srcLine.line2Text].filter(Boolean).join(" / "), children: [
                    /* @__PURE__ */ jsxs("div", { className: "mx-src-l1", children: [
                      srcLine.scopeLabel && /* @__PURE__ */ jsxs("span", { className: "mx-src-scope " + srcLine.tone, children: [
                        /* @__PURE__ */ jsx("span", { "aria-hidden": "true", children: srcLine.tone === "private" ? "\u{1F4AC}" : "\u{1F465}" }),
                        " ",
                        srcLine.scopeLabel
                      ] }),
                      srcLine.person && /* @__PURE__ */ jsxs(Fragment2, { children: [
                        /* @__PURE__ */ jsx("span", { className: "mx-src-sep", children: "\xB7" }),
                        /* @__PURE__ */ jsx("b", { children: srcLine.person })
                      ] }),
                      srcLine.bot && /* @__PURE__ */ jsxs(Fragment2, { children: [
                        /* @__PURE__ */ jsx("span", { className: "mx-src-sep", children: "\xB7" }),
                        /* @__PURE__ */ jsx("span", { children: srcLine.bot })
                      ] })
                    ] }),
                    srcLine.line2.length > 0 && /* @__PURE__ */ jsx("div", { className: "mx-src-l2", children: srcLine.line2.map((seg, i) => /* @__PURE__ */ jsxs("span", { style: { display: "inline-flex", alignItems: "center", gap: 5 }, children: [
                      i > 0 && /* @__PURE__ */ jsx("span", { className: "mx-src-sep", children: "\xB7" }),
                      /* @__PURE__ */ jsx("span", { children: seg })
                    ] }, seg)) })
                  ] })
                ] }, card.path);
              }) }),
              cards.length < total && /* @__PURE__ */ jsxs("div", { className: "mx-more", children: [
                cards.length < MORE_HINT ? /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn", onClick: loadMore, disabled: loadingMore, children: loadingMore ? lang === "zh" ? "\u52A0\u8F7D\u4E2D\u2026" : "Loading\u2026" : lang === "zh" ? "\u52A0\u8F7D\u66F4\u591A\uFF08\u8FD8\u6709 " + Math.max(0, total - cards.length) + " \u5F20\uFF09" : "Load more (" + Math.max(0, total - cards.length) + " left)" }) : /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn ghost", onClick: () => load(), children: lang === "zh" ? "\u56DE\u5230\u7B2C\u4E00\u9875\uFF08" + PAGE_LIMIT + " \u5F20\uFF09" : "Back to first page (" + PAGE_LIMIT + ")" }),
                /* @__PURE__ */ jsxs("span", { className: "mx-more-n", children: [
                  cards.length,
                  " / ",
                  total
                ] }),
                cards.length >= MORE_HINT && /* @__PURE__ */ jsx("span", { className: "mx-more-hint", children: lang === "zh" ? "\u5DF2\u5230\u6D4F\u89C8\u4E0A\u9650\uFF0C\u7EE7\u7EED\u8BF7\u7528\u641C\u7D22 / \u7C7B\u578B / \u6765\u6E90\u7B5B\u9009\uFF08\u8FD9\u6837\u4E0D\u4F1A\u8D8A\u6EDA\u8D8A\u5361\uFF09" : "Browsing cap reached \u2014 narrow with search / type / source filters" })
              ] })
            ] }) }),
            /* @__PURE__ */ jsx("div", { className: "mx-flowwrap", style: { display: view === "flow" ? "flex" : "none" }, children: visited.has("flow") && /* @__PURE__ */ jsx(FlowView, { cards, t, lang, onOpen: openCard, onPick: openColumnInList }) }),
            /* @__PURE__ */ jsx("div", { className: "mx-graphwrap", style: { display: view === "graph" ? "flex" : "none" }, children: visited.has("graph") && /* @__PURE__ */ jsx(
              GraphView,
              {
                t,
                onOpen: openCard,
                all: false,
                onAllChange: () => {
                },
                onMutate: () => load({ quiet: true }),
                active: view === "graph",
                visible: view === "graph",
                skin: "default",
                maxNodes: 300
              }
            ) })
          ] }),
          sheet && /* @__PURE__ */ jsx("div", { className: "mx-sheet-mask", onClick: () => setSheet(null), children: /* @__PURE__ */ jsxs("div", { className: "mx-sheet", role: "dialog", "aria-modal": "true", "aria-label": sheet.title || T.open, onClick: (e) => e.stopPropagation(), children: [
            /* @__PURE__ */ jsxs("div", { className: "mx-sheet-head", children: [
              /* @__PURE__ */ jsxs("div", { className: "t", children: [
                /* @__PURE__ */ jsx("div", { className: "mx-sheet-title", children: sheet.title || (sheet.loading ? T.loading : "(untitled)") }),
                /* @__PURE__ */ jsxs("div", { className: "mx-sheet-sub", children: [
                  KIND_EMOJI2[sheet.kind] || "\u{1F4CE}",
                  " ",
                  T[T_LABEL_KEY[sheet.kind] || "kOther"] || sheet.kind,
                  sheet.kind === "core" ? " \xB7 \u2B50 " + T.srcCore : "",
                  sheet.status && sheet.status !== "approved" ? " \xB7 " + (sheet.status === "pending" ? T.pending : T.rejected) : "",
                  sheet.updated ? " \xB7 " + fmtTime2(sheet.updated) : "",
                  sheetBody.meta && sheetBody.meta.length ? " \xB7 " + sheetBody.meta.length + " meta" : ""
                ] })
              ] }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "mx-x", onClick: () => setSheet(null), title: T.close, "aria-label": T.close, children: "\xD7" })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "mx-sheet-body", children: [
              sheetSrcRows.length > 0 && /* @__PURE__ */ jsx("div", { className: "mx-md-src", "aria-label": T.source, children: sheetSrcRows.map(([label, value]) => /* @__PURE__ */ jsxs("div", { className: "mx-md-src-row", children: [
                /* @__PURE__ */ jsx("span", { children: label }),
                /* @__PURE__ */ jsx("b", { title: value, children: value })
              ] }, label)) }),
              sheet.loading ? /* @__PURE__ */ jsx("div", { className: "mx-md", children: /* @__PURE__ */ jsx("p", { className: "md-p", style: { opacity: 0.6 }, children: T.loading }) }) : sheet.error ? /* @__PURE__ */ jsxs("div", { className: "mx-empty", children: [
                /* @__PURE__ */ jsxs("b", { children: [
                  "\u26A0 ",
                  T.errorPrefix
                ] }),
                /* @__PURE__ */ jsx("p", { children: sheet.error }),
                /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn", onClick: () => openCard({ path: sheet.path, title: sheet.title, kind: sheet.kind, status: sheet.status }), children: T.retry })
              ] }) : /* @__PURE__ */ jsx("div", { className: "mx-md", dangerouslySetInnerHTML: { __html: sheetBody.html || '<p class="md-p">\u2014</p>' } })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "mx-sheet-foot", children: [
              /* @__PURE__ */ jsxs("span", { className: "path", title: sheet.path, children: [
                /* @__PURE__ */ jsx("b", { children: T.source }),
                " ",
                sheet.path
              ] }),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "mx-btn ghost",
                  onClick: async () => {
                    try {
                      await navigator.clipboard.writeText(String(sheet.path || ""));
                      notify(true, T.copied);
                    } catch {
                    }
                  },
                  children: T.copyPath
                }
              ),
              /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn", onClick: () => archiveCard(sheet.path), children: T.archive }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "mx-btn danger", onClick: () => removeCard(sheet.path), children: T.del })
            ] })
          ] }) }),
          toast && /* @__PURE__ */ jsxs("div", { className: "mx-toast" + (toast.ok ? "" : " bad"), children: [
            toast.ok ? "\u2713 " : "\u26A0 ",
            toast.msg
          ] })
        ]
      }
    );
  }
  __name(MinimalLibrary, "MinimalLibrary");

  // src/web/minimal-chunk.jsx
  var kit = typeof window !== "undefined" ? window.__ME_ClassicKit || null : null;
  if (!kit) {
    window.__MX_MINIMAL_ERR = "no-kit";
    console.warn("[memory-eternal] minimal chunk \u7F3A\u5C11 __ME_ClassicKit\uFF1A\u8BF7\u7528\u540C\u7248\u672C app.js \u52A0\u8F7D");
  } else {
    let MinimalWithKit = function(props) {
      return /* @__PURE__ */ jsx(MinimalLibrary, { ...props, kit });
    };
    __name(MinimalWithKit, "MinimalWithKit");
    window.__MX_Minimal = MinimalWithKit;
  }
})();
