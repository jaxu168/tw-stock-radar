/* 台股輪動雷達 — 前端主程式（純靜態、零金鑰、XSS 防護、localStorage 個人資料隔離） */
(function () {
  const LOCAL_KEY = "tw_stock_radar_personal_v1";
  const DEFAULT_LOCAL = {
    theme: "dark",
    twColors: true,
    favorites: ["2330.TW", "2408.TW", "6690.TWO"],
    savedNewsLinks: [],
    notes: {}
  };

  let latest = null;
  let stockCache = {};
  let personal = loadPersonal();
  let activeTab = "radar";
  let activeStage = "全部";
  let activeStockFilter = "all";
  let activeSymbol = "2330.TW";
  let activeRange = 130;
  let activeNewsCat = "all";
  let activeHistMetric = "totalScore";
  let selectedHistThemes = [];

  let mainChart = null;
  let quadChart = null;
  let histChart = null;

  function $(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    const s = String(url || "").trim();
    if (/^https?:\/\//i.test(s)) return s;
    return "#";
  }

  function toast(msg) {
    const c = $("toast-container");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity 0.2s"; }, 2400);
    setTimeout(() => el.remove(), 2700);
  }

  function loadPersonal() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return Object.assign({}, DEFAULT_LOCAL, parsed, {
          favorites: Array.isArray(parsed.favorites) ? parsed.favorites : DEFAULT_LOCAL.favorites,
          savedNewsLinks: Array.isArray(parsed.savedNewsLinks) ? parsed.savedNewsLinks : [],
          notes: parsed.notes && typeof parsed.notes === "object" ? parsed.notes : {}
        });
      }
    } catch {}
    return JSON.parse(JSON.stringify(DEFAULT_LOCAL));
  }

  function savePersonal() {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(personal)); } catch {}
  }

  function slug(sym) {
    return String(sym || "").toUpperCase().replace(/[^A-Z0-9._=-]/g, "_");
  }

  function applyPrefs() {
    document.body.classList.toggle("theme-light", personal.theme === "light");
    document.body.classList.toggle("theme-dark", personal.theme !== "light");
    document.body.classList.toggle("us-colors", !personal.twColors);
    $("btn-theme-toggle").textContent = personal.theme === "light" ? "☾" : "☀";
    $("btn-color-toggle").textContent = personal.twColors ? "紅漲綠跌" : "綠漲紅跌";
    if (mainChart) mainChart.render();
    if (quadChart) quadChart.render();
    if (histChart) histChart.render();
    if (latest && latest.institutionalHistory) {
      window.RadarCharts.renderInstChart($("inst-chart-canvas"), latest.institutionalHistory);
    }
  }

  function stageBadge(stage) {
    if (stage === "悄悄升溫") return "badge-amber";
    if (stage === "主升發燒") return "badge-up";
    if (stage === "高檔分歧") return "badge-cyan";
    return "badge-neutral";
  }

  function verdictBadge(verdict) {
    if (verdict === "偏多" || verdict === "中性偏多") return "badge-up";
    if (verdict === "偏空" || verdict === "中性偏空") return "badge-down";
    return "badge-neutral";
  }

  function scoreColor(score) {
    if (score >= 68) return "var(--up)";
    if (score <= 38) return "var(--down)";
    return "var(--amber)";
  }

  function themeNameById(id) {
    const t = (latest && latest.themes || []).find((x) => x.id === id);
    return t ? t.name : id;
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg || "已複製到剪貼簿，可直接貼給免費版 Gemini / ChatGPT");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast(okMsg || "已複製到剪貼簿");
    }
  }

  /* ---------- AI Prompt Builders ---------- */
  function buildDailyRotationPrompt() {
    if (!latest) return "";
    const benchLines = (latest.benchmarks || [])
      .map((b) => `- ${b.name} (${b.symbol}): ${b.close} (${b.changePct >= 0 ? "+" : ""}${b.changePct}%，近5日 ${b.ret5d >= 0 ? "+" : ""}${b.ret5d}%)`)
      .join("\n");
    const inst = latest.institutional
      ? `外資 ${latest.institutional.foreign} 億 / 投信 ${latest.institutional.trust} 億 / 自營商 ${latest.institutional.dealer} 億 / 合計 ${latest.institutional.total} 億（${latest.institutional.date}）`
      : "暫無當日資料";
    const themeLines = (latest.themes || [])
      .map((t) => `- [${t.stage}] ${t.name}: 綜合${t.totalScore} / 聲量${t.buzzScore}(${t.mentions}則) / 動能${t.momentumScore} / 站上MA20比例${t.pctAboveMa20}% / 近5日${t.avgRet5d >= 0 ? "+" : ""}${t.avgRet5d}%`)
      .join("\n");
    const newsLines = (latest.news || [])
      .slice(0, 12)
      .map((n) => `- [${n.source}] ${n.title}`)
      .join("\n");

    return `請扮演專業的台股研究助理，根據以下「${latest.dataDate}」自動彙整的公開市場數據，協助我分析目前的資金輪動與接下來 1～4 週可能接棒的方向（請務必客觀列出風險與反證條件，不構成保證投資建議）：

【一、大盤 / 美股 / 匯率】
${benchLines}

【二、三大法人買賣超】
${inst}

【三、13 大族群輪動雷達】
${themeLines}

【四、近期焦點新聞標題】
${newsLines}

請幫我輸出：
1. 目前資金主要集中在哪個族群？是否已出現過熱或高檔分歧訊號？
2. 綜合新聞題材加速度與價量動能，哪 2～3 個族群最有機會「剛升溫接棒」？請說明背後的產業邏輯與催化劑。
3. 如果這個判斷錯誤，會先看到哪些「失效／風險警訊」（例如美股、匯率、量能或特定龍頭股轉弱）？
4. 我今天最值得優先打開研究確認的 3～5 檔觀察標的與原因。`;
  }

  function buildStockPrompt(payload) {
    if (!payload || !payload.summary) return "";
    const s = payload.summary;
    const tNames = (payload.themes || []).map(themeNameById).join("、") || "基準指數/其他";
    const reasons = (s.reasons || []).map((r) => `- ${r.text}`).join("\n");
    const inst = s.inst
      ? `外資 ${s.inst.foreignLots} 張 / 投信 ${s.inst.trustLots} 張 / 自營商 ${s.inst.dealerLots} 張 / 合計 ${s.inst.totalLots} 張（${s.inst.date}）`
      : "暫無當日個股法人資料";
    const relNews = (latest.news || [])
      .filter((n) => (payload.themes || []).some((tid) => (n.themes || []).includes(tid)))
      .slice(0, 6)
      .map((n) => `- [${n.source}] ${n.title}`)
      .join("\n") || "- （無直接對應的近期新聞）";

    return `請扮演謹慎客觀的台股技術面與產業研究助理，根據以下「${s.date}」的量化數據，評估「${payload.name} (${payload.symbol})」目前的風險報酬比與操作觀察條件：

【基本與族群】
名稱：${payload.name} (${payload.symbol})
所屬族群：${tNames}
收盤價：${s.close}（單日 ${s.changePct >= 0 ? "+" : ""}${s.changePct}%）
波段漲跌：5日 ${s.ret5d}% / 20日 ${s.ret20d}% / 60日 ${s.ret60d}%
量能比（對20日均量）：${s.volRatio20}x

【技術指標】
均線：MA5=${s.ma5 ?? "--"} / MA20=${s.ma20 ?? "--"}（乖離 ${s.biasMa20}%）/ MA60=${s.ma60 ?? "--"}
RSI(14)：${s.rsi14 ?? "--"}
MACD：DIF=${s.macdDif ?? "--"} / DEA=${s.macdDea ?? "--"} / 柱狀體=${s.macdHist ?? "--"}
KD(9,3,3)：K=${s.k ?? "--"} / D=${s.d ?? "--"}
支撐/壓力：20日 ${s.support20}～${s.resistance20}｜60日 ${s.support60}～${s.resistance60}
量化總評：${s.score}/100（${s.verdict}）
評分依據：
${reasons}

【三大法人籌碼】
${inst}

【近期所屬族群新聞】
${relNews}

請幫我分析：
1. 目前這檔股票比較像「多頭起漲 / 高檔乖離 / 盤整築底 / 弱勢修正」哪個階段？
2. 綜合技術面與籌碼，現階段是否值得納入觀察或分批布局？有哪些加分與扣分點？
3. 若要規劃觀察紀律，關鍵的「轉強確認點」與「停損／趨勢失效價位」應該看哪裡？
4. 主要風險提醒（包含總經、產業題材退燒或量價背離風險）。`;
  }

  /* ---------- Tab Switching ---------- */
  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    document.querySelectorAll(".tab-view").forEach((v) => v.classList.toggle("active", v.id === "view-" + tab));
    if (tab === "radar") {
      renderRadar();
      requestAnimationFrame(() => {
        quadChart && quadChart.render();
        window.RadarCharts.renderInstChart($("inst-chart-canvas"), latest.institutionalHistory);
      });
    } else if (tab === "stock") {
      renderStockList();
      loadAndRenderStock(activeSymbol);
    } else if (tab === "news") {
      renderNews();
    } else if (tab === "history") {
      renderHistoryView();
    }
  }

  function openStock(sym) {
    activeSymbol = sym;
    switchTab("stock");
  }

  /* ---------- 1. 今日雷達 ---------- */
  function renderRadar() {
    if (!latest) return;
    // KPI
    $("benchmark-kpis").innerHTML = (latest.benchmarks || [])
      .map((b) => {
        const cls = b.changePct > 0 ? "is-up" : b.changePct < 0 ? "is-down" : "is-flat";
        const sign = b.changePct > 0 ? "+" : "";
        return `
        <div class="kpi-card" data-open-stock="${esc(b.symbol)}">
          <div class="kpi-top">
            <span class="kpi-name">${esc(b.name)}</span>
            <span class="kpi-sym">${esc(b.symbol)}</span>
          </div>
          <div class="kpi-price ${cls}">${window.RadarCharts.fmtPrice(b.close, b.isFx)}</div>
          <div class="kpi-chg ${cls}">${sign}${b.changePct.toFixed(2)}%（5日 ${b.ret5d >= 0 ? "+" : ""}${b.ret5d}%）</div>
        </div>`;
      })
      .join("");

    // 悄悄升溫 Top 3
    const rising = (latest.themes || []).filter((t) => t.stage === "悄悄升溫").slice(0, 3);
    const topFallback = rising.length ? rising : (latest.themes || []).slice(0, 3);
    $("rising-top3").innerHTML = topFallback
      .map(
        (t) => `
      <div class="hot-card" data-open-theme="${esc(t.id)}">
        <div class="hot-head">
          <span class="hot-name">${esc(t.name)}</span>
          <span class="badge ${stageBadge(t.stage)}">${esc(t.stage)}</span>
        </div>
        <div class="hot-score" style="color:${scoreColor(t.totalScore)}">${t.totalScore}</div>
        <div class="hot-meta">
          <span>聲量 ${t.mentions} 則（加速度 ${t.accelRatio}x）</span>
          <span>站上月線 ${t.pctAboveMa20}% · 5日 ${t.avgRet5d >= 0 ? "+" : ""}${t.avgRet5d}%</span>
        </div>
      </div>`
      )
      .join("");

    // 三大法人
    const inst = latest.institutional;
    if (inst) {
      $("inst-latest-meta").textContent = `${inst.date}｜單位：億元`;
      const fmtI = (v) => `<span class="${v > 0 ? "is-up" : v < 0 ? "is-down" : "is-flat"}">${v > 0 ? "+" : ""}${v.toFixed(1)}</span>`;
      $("inst-summary").innerHTML = `
        <div class="inst-box"><div class="inst-label">外資</div><div class="inst-val">${fmtI(inst.foreign)}</div></div>
        <div class="inst-box"><div class="inst-label">投信</div><div class="inst-val">${fmtI(inst.trust)}</div></div>
        <div class="inst-box"><div class="inst-label">自營商</div><div class="inst-val">${fmtI(inst.dealer)}</div></div>
        <div class="inst-box"><div class="inst-label">合計</div><div class="inst-val">${fmtI(inst.total)}</div></div>`;
    } else {
      $("inst-summary").innerHTML = `<div class="empty-hint" style="grid-column:span 4;">暫無當日三大法人資料</div>`;
    }
    window.RadarCharts.renderInstChart($("inst-chart-canvas"), latest.institutionalHistory || []);

    // 四象限散點圖
    if (!quadChart) {
      quadChart = new window.RadarCharts.QuadrantScatterChart(
        $("quad-chart-canvas"),
        $("quad-tooltip"),
        (theme) => openThemeModal(theme)
      );
    }
    quadChart.setData(latest.themes || []);

    // 技術強弱 Top 10
    const top10 = [...(latest.stocks || [])].sort((a, b) => b.score - a.score).slice(0, 10);
    $("top-stocks-list").innerHTML = top10
      .map((s, i) => {
        const cls = s.changePct > 0 ? "is-up" : s.changePct < 0 ? "is-down" : "is-flat";
        return `
        <div class="rank-item" data-open-stock="${esc(s.symbol)}">
          <div class="rank-no">${i + 1}</div>
          <div>
            <div class="rank-name">${esc(s.name)}</div>
            <div class="rank-sym">${esc(s.symbol)} · ${esc(s.verdict)}</div>
          </div>
          <div class="rank-price ${cls}">${window.RadarCharts.fmtPrice(s.close, false)}<br><small>${s.changePct >= 0 ? "+" : ""}${s.changePct}%</small></div>
          <div class="rank-score" style="color:${scoreColor(s.score)};background:var(--surface)">${s.score}</div>
        </div>`;
      })
      .join("");

    renderThemeCards();
  }

  function renderThemeCards() {
    const list = (latest.themes || []).filter((t) => activeStage === "全部" || t.stage === activeStage);
    $("theme-cards-grid").innerHTML = list.length
      ? list
          .map((t) => {
            const deltaTxt = t.deltaScore > 0 ? `▲ +${t.deltaScore}` : t.deltaScore < 0 ? `▼ ${t.deltaScore}` : "—";
            return `
          <article class="theme-card" data-open-theme="${esc(t.id)}">
            <div class="theme-head">
              <div>
                <div class="theme-name">${esc(t.name)}</div>
                <div class="theme-desc">${esc(t.description)}</div>
              </div>
              <div style="text-align:right">
                <span class="badge ${stageBadge(t.stage)}">${esc(t.stage)}</span>
                <div style="font-size:18px;font-weight:800;color:${scoreColor(t.totalScore)};margin-top:2px;font-variant-numeric:tabular-nums">${t.totalScore} <small style="font-size:11px;color:var(--text-dim)">${deltaTxt}</small></div>
              </div>
            </div>
            <div class="theme-bars">
              <div class="bar-row"><span>聲量 (${t.mentions})</span><div class="bar-track"><div class="bar-fill" style="width:${t.buzzScore}%;background:var(--amber)"></div></div><span class="num">${t.buzzScore}</span></div>
              <div class="bar-row"><span>動能</span><div class="bar-track"><div class="bar-fill" style="width:${t.momentumScore}%;background:var(--up)"></div></div><span class="num">${t.momentumScore}</span></div>
              <div class="bar-row"><span>情緒</span><div class="bar-track"><div class="bar-fill" style="width:${t.sentimentScore}%;background:var(--cyan)"></div></div><span class="num">${t.sentimentScore}</span></div>
            </div>
            <div class="theme-reps">
              ${(t.stocks || []).map((st) => `<span class="rep-chip ${st.changePct >= 0 ? "is-up" : "is-down"}">${esc(st.name)} ${st.changePct >= 0 ? "+" : ""}${st.changePct}%</span>`).join("")}
            </div>
          </article>`;
          })
          .join("")
      : `<div class="empty-hint" style="grid-column:1/-1">目前沒有符合「${esc(activeStage)}」的族群。</div>`;
  }

  function openThemeModal(theme) {
    $("tm-title").textContent = `${theme.name}（${theme.stage} · 綜合 ${theme.totalScore} 分）`;
    $("tm-desc").textContent = `${theme.description}｜站上月線比例 ${theme.pctAboveMa20}% · 近5日平均 ${theme.avgRet5d >= 0 ? "+" : ""}${theme.avgRet5d}%`;
    const stockRows = (theme.stocks || [])
      .map(
        (s) => `
      <tr>
        <td><a href="#" data-modal-open-stock="${esc(s.symbol)}">${esc(s.name)} <small>(${esc(s.symbol)})</small></a></td>
        <td class="num">${window.RadarCharts.fmtPrice(s.close, false)}</td>
        <td class="num ${s.changePct >= 0 ? "is-up" : "is-down"}">${s.changePct >= 0 ? "+" : ""}${s.changePct}%</td>
        <td class="num">${s.ret5d >= 0 ? "+" : ""}${s.ret5d}%</td>
        <td class="num">${s.volRatio20}x</td>
        <td class="num"><strong>${s.score}</strong> (${esc(s.verdict)})</td>
      </tr>`
      )
      .join("");
    const newsHtml = (theme.topNews || []).length
      ? theme.topNews
          .map(
            (n) => `<div class="mini-news-item"><a class="mini-news-title" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">${esc(n.title)} ↗</a><div class="mini-news-meta"><span>${esc(n.source)}</span></div></div>`
          )
          .join("")
      : `<div class="empty-hint">近期尚無對應新聞</div>`;
    $("tm-body").innerHTML = `
      <div class="table-wrap" style="margin-bottom:14px;">
        <table class="data-table">
          <thead><tr><th>代表股</th><th class="num">收盤</th><th class="num">漲跌</th><th class="num">5日</th><th class="num">量比</th><th class="num">技術總評</th></tr></thead>
          <tbody>${stockRows}</tbody>
        </table>
      </div>
      <h4 style="margin:0 0 8px;">近期關聯新聞</h4>
      <div class="mini-news-list">${newsHtml}</div>`;
    $("theme-modal").classList.remove("hidden");
  }

  /* ---------- 2. 個股分析 ---------- */
  function renderStockList() {
    if (!latest) return;
    const q = ($("stock-search").value || "").trim().toLowerCase();
    const benches = (latest.benchmarks || []).map((b) => ({
      symbol: b.symbol, name: b.name, close: b.close, changePct: b.changePct, score: b.score, verdict: b.verdict, isBench: true, isFx: b.isFx
    }));
    const list = activeStockFilter === "bench"
      ? benches
      : activeStockFilter === "fav"
      ? [...benches, ...(latest.stocks || [])].filter((s) => personal.favorites.includes(s.symbol))
      : [...(latest.stocks || []), ...benches];

    const filtered = list.filter((s) => !q || s.name.toLowerCase().includes(q) || s.symbol.toLowerCase().includes(q));
    $("stock-list").innerHTML = filtered.length
      ? filtered
          .map((s) => {
            const isFav = personal.favorites.includes(s.symbol);
            const cls = s.changePct > 0 ? "is-up" : s.changePct < 0 ? "is-down" : "is-flat";
            return `
          <div class="stock-row ${s.symbol === activeSymbol ? "active" : ""}" data-select-stock="${esc(s.symbol)}">
            <div>
              <div class="stock-row-name">${isFav ? `<span style="color:var(--amber)">★</span>` : ""}${esc(s.name)}</div>
              <div class="stock-row-sym">${esc(s.symbol)} · 評分 ${s.score}</div>
            </div>
            <div class="stock-row-right">
              <div class="stock-row-price ${cls}">${window.RadarCharts.fmtPrice(s.close, s.isFx)}</div>
              <div class="stock-row-sub ${cls}">${s.changePct >= 0 ? "+" : ""}${s.changePct}%</div>
            </div>
          </div>`;
          })
          .join("")
      : `<div class="empty-hint">找不到符合的標的</div>`;
  }

  async function loadAndRenderStock(sym) {
    activeSymbol = sym;
    renderStockList();
    let payload = stockCache[sym];
    if (!payload) {
      try {
        const resp = await fetch(`data/stocks/${slug(sym)}.json`, { cache: "no-store" });
        if (!resp.ok) throw new Error("fetch fail");
        payload = await resp.json();
        stockCache[sym] = payload;
      } catch {
        toast(`讀取 ${sym} 歷史檔案失敗`);
        return;
      }
    }
    const s = payload.summary;
    const isFav = personal.favorites.includes(sym);
    $("btn-toggle-fav").textContent = isFav ? "★" : "☆";
    $("st-name").textContent = payload.name;
    $("st-symbol").textContent = payload.symbol;
    const vb = $("st-verdict");
    vb.className = "badge " + verdictBadge(s.verdict);
    vb.textContent = s.verdict;

    const cls = s.changePct > 0 ? "is-up" : s.changePct < 0 ? "is-down" : "is-flat";
    const sign = s.changePct > 0 ? "+" : "";
    $("st-close").className = "big-price " + cls;
    $("st-close").textContent = window.RadarCharts.fmtPrice(s.close, payload.isFx);
    $("st-change").className = "price-delta " + cls;
    $("st-change").textContent = `${sign}${window.RadarCharts.fmtPrice(s.change, payload.isFx)} (${sign}${s.changePct}%)`;
    $("st-date").textContent = `資料日：${s.date}`;

    $("st-score").textContent = s.score;
    $("st-score").style.color = scoreColor(s.score);
    $("st-score-ring").style.borderColor = scoreColor(s.score);

    if (!mainChart) {
      mainChart = new window.RadarCharts.RadarStockChart($("stock-chart-canvas"), $("stock-chart-tooltip"));
    }
    mainChart.setData(payload, activeRange, {
      ctype: document.querySelector("#st-ctype-group .active").dataset.ctype,
      osc: document.querySelector("#st-osc-group .active").dataset.osc,
      ma5: $("chk-ma5").checked,
      ma20: $("chk-ma20").checked,
      ma60: $("chk-ma60").checked,
      bb: $("chk-bb").checked,
      isFx: Boolean(payload.isFx)
    });

    $("st-metrics-grid").innerHTML = `
      <div class="metric-box"><div class="metric-label">5 / 20 / 60 日報酬</div><div class="metric-val">${s.ret5d}% / ${s.ret20d}% / ${s.ret60d}%</div></div>
      <div class="metric-box"><div class="metric-label">月線乖離率</div><div class="metric-val ${s.biasMa20 >= 0 ? "is-up" : "is-down"}">${s.biasMa20 >= 0 ? "+" : ""}${s.biasMa20}%</div></div>
      <div class="metric-box"><div class="metric-label">RSI(14)</div><div class="metric-val">${s.rsi14 ?? "--"}</div></div>
      <div class="metric-box"><div class="metric-label">KD (K / D)</div><div class="metric-val">${s.k ?? "--"} / ${s.d ?? "--"}</div></div>
      <div class="metric-box"><div class="metric-label">20日 支撐 / 壓力</div><div class="metric-val">${window.RadarCharts.fmtPrice(s.support20, payload.isFx)} / ${window.RadarCharts.fmtPrice(s.resistance20, payload.isFx)}</div></div>
      <div class="metric-box"><div class="metric-label">量能比（對20日均量）</div><div class="metric-val">${payload.isFx ? "—" : s.volRatio20 + "x"}</div></div>`;

    $("st-reasons-list").innerHTML = (s.reasons || []).length
      ? s.reasons.map((r) => `<li class="reason-item"><span class="reason-dot ${esc(r.type)}"></span><span>${esc(r.text)}</span></li>`).join("")
      : `<li class="reason-item"><span class="reason-dot neu"></span><span>指標呈中性排列</span></li>`;

    if (s.inst) {
      const f = (v) => `<span class="${v > 0 ? "is-up" : v < 0 ? "is-down" : "is-flat"}">${v > 0 ? "+" : ""}${v.toLocaleString()}</span>`;
      $("st-inst-box").innerHTML = `
        <div class="inst-box"><div class="inst-label">外資 (張)</div><div class="inst-val">${f(s.inst.foreignLots)}</div></div>
        <div class="inst-box"><div class="inst-label">投信 (張)</div><div class="inst-val">${f(s.inst.trustLots)}</div></div>
        <div class="inst-box"><div class="inst-label">自營 (張)</div><div class="inst-val">${f(s.inst.dealerLots)}</div></div>
        <div class="inst-box"><div class="inst-label">合計 (張)</div><div class="inst-val">${f(s.inst.totalLots)}</div></div>`;
    } else {
      $("st-inst-box").innerHTML = `<div class="empty-hint" style="grid-column:span 4;padding:10px;">此標的暫無當日證交所三大法人資料</div>`;
    }

    $("st-personal-note").value = personal.notes[sym] || "";

    const relNews = (latest.news || []).filter((n) => (payload.themes || []).some((tid) => (n.themes || []).includes(tid))).slice(0, 6);
    $("st-related-news").innerHTML = relNews.length
      ? relNews
          .map(
            (n) => `<div class="mini-news-item"><a class="mini-news-title" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">${esc(n.title)} ↗</a><div class="mini-news-meta"><span>${esc(n.source)}</span><span>${esc(n.pubDate)}</span></div></div>`
          )
          .join("")
      : `<div class="empty-hint">所屬族群近期尚無匹配新聞</div>`;
  }

  /* ---------- 3. 新聞彙整 ---------- */
  function renderNewsFilters() {
    const sel = $("news-theme-filter");
    sel.innerHTML = `<option value="all">所有族群</option>` + (latest.themes || []).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  }

  function renderNews() {
    if (!latest) return;
    const thFilter = $("news-theme-filter").value;
    const sentFilter = $("news-sent-filter").value;
    const q = ($("news-search").value || "").trim().toLowerCase();

    const filtered = (latest.news || []).filter((n) => {
      if (activeNewsCat === "saved" && !personal.savedNewsLinks.includes(n.link)) return false;
      if (activeNewsCat !== "all" && activeNewsCat !== "saved" && n.category !== activeNewsCat) return false;
      if (thFilter !== "all" && !(n.themes || []).includes(thFilter)) return false;
      if (sentFilter !== "all" && n.sentiment !== sentFilter) return false;
      if (q && !(n.title + " " + n.summary + " " + n.source).toLowerCase().includes(q)) return false;
      return true;
    });

    $("news-count").textContent = `共顯示 ${filtered.length} 則新聞`;
    const sentLabel = { pos: ["偏正向", "badge-up"], neg: ["偏負向", "badge-down"], neu: ["中性", "badge-neutral"] };
    $("news-grid").innerHTML = filtered.length
      ? filtered
          .map((n) => {
            const [sl, sc] = sentLabel[n.sentiment] || sentLabel.neu;
            const isSaved = personal.savedNewsLinks.includes(n.link);
            return `
          <article class="news-card">
            <div class="news-card-head">
              <div style="display:flex;gap:5px;flex-wrap:wrap">
                <span class="badge badge-primary">${esc(n.source)}</span>
                <span class="badge ${sc}">${sl}</span>
              </div>
              <span class="card-meta" style="font-size:11px">${esc(n.pubDate)}</span>
            </div>
            <a class="news-card-title" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">${esc(n.title)} ↗</a>
            <p class="news-card-sum">${esc(n.summary)}</p>
            <div class="news-card-foot">
              <div style="display:flex;gap:4px;flex-wrap:wrap">
                ${(n.themes || []).map((tid) => `<span class="badge badge-amber">${esc(themeNameById(tid).split(" ")[0])}</span>`).join("")}
              </div>
              <button class="btn btn-secondary btn-xs" data-toggle-save-news="${esc(n.link)}">${isSaved ? "★ 已收藏" : "☆ 收藏"}</button>
            </div>
          </article>`;
          })
          .join("")
      : `<div class="empty-hint" style="grid-column:1/-1">找不到符合條件的新聞</div>`;
  }

  /* ---------- 4. 熱度歷史 ---------- */
  function renderHistoryView() {
    if (!latest) return;
    const hist = latest.historyIndex || [];
    if (!selectedHistThemes.length) {
      selectedHistThemes = (latest.themes || []).slice(0, 5).map((t) => t.id);
    }

    $("hist-theme-toggles").innerHTML = (latest.themes || [])
      .map((t, i) => {
        const active = selectedHistThemes.includes(t.id);
        const col = window.RadarCharts.SERIES_COLORS[selectedHistThemes.indexOf(t.id) % window.RadarCharts.SERIES_COLORS.length];
        return `<button class="hist-chip ${active ? "active" : ""}" data-toggle-hist="${esc(t.id)}"><span class="hist-swatch" style="background:${active ? col : "var(--border-light)"}"></span>${esc(t.name)}</button>`;
      })
      .join("");

    if (!histChart) {
      histChart = new window.RadarCharts.ThemeHistoryChart($("hist-chart-canvas"), $("hist-tooltip"));
    }
    histChart.setData(hist, selectedHistThemes, activeHistMetric);

    const recentSnaps = hist.slice(-7);
    $("hist-table-head").innerHTML = `<tr><th>族群</th>${recentSnaps.map((s) => `<th class="num">${esc(s.date.slice(5))}</th>`).join("")}<th class="num">目前階段</th></tr>`;
    $("hist-table-body").innerHTML = (latest.themes || [])
      .map((t) => {
        const cells = recentSnaps
          .map((snap) => {
            const pt = (snap.themes || []).find((x) => x.id === t.id);
            return `<td class="num">${pt ? pt[activeHistMetric] : "—"}</td>`;
          })
          .join("");
        return `<tr><td><strong>${esc(t.name)}</strong></td>${cells}<td class="num"><span class="badge ${stageBadge(t.stage)}">${esc(t.stage)}</span></td></tr>`;
      })
      .join("");
  }

  /* ---------- Events ---------- */
  function bindEvents() {
    document.querySelectorAll(".nav-tab, .brand").forEach((el) => {
      el.addEventListener("click", () => switchTab(el.dataset.tab));
    });
    $("btn-jump-history").addEventListener("click", () => switchTab("history"));
    $("btn-theme-toggle").addEventListener("click", () => {
      personal.theme = personal.theme === "dark" ? "light" : "dark";
      savePersonal();
      applyPrefs();
    });
    $("btn-color-toggle").addEventListener("click", () => {
      personal.twColors = !personal.twColors;
      savePersonal();
      applyPrefs();
    });
    $("btn-copy-daily-prompt").addEventListener("click", () => copyText(buildDailyRotationPrompt(), "已複製「每日輪動推演 Prompt」！"));
    $("btn-copy-stock-prompt").addEventListener("click", () => {
      const p = stockCache[activeSymbol];
      if (p) copyText(buildStockPrompt(p), `已複製「${p.name}」深度評估 Prompt！`);
    });

    $("stage-filters").addEventListener("click", (e) => {
      const b = e.target.closest(".pill");
      if (!b) return;
      activeStage = b.dataset.stage;
      $("stage-filters").querySelectorAll(".pill").forEach((x) => x.classList.toggle("active", x === b));
      renderThemeCards();
    });

    document.body.addEventListener("click", (e) => {
      const openSt = e.target.closest("[data-open-stock]");
      if (openSt) { openStock(openSt.dataset.openStock); return; }

      const modalOpenSt = e.target.closest("[data-modal-open-stock]");
      if (modalOpenSt) {
        e.preventDefault();
        $("theme-modal").classList.add("hidden");
        openStock(modalOpenSt.dataset.modalOpenStock);
        return;
      }

      const selSt = e.target.closest("[data-select-stock]");
      if (selSt) { loadAndRenderStock(selSt.dataset.selectStock); return; }

      const openTh = e.target.closest("[data-open-theme]");
      if (openTh) {
        const th = (latest.themes || []).find((x) => x.id === openTh.dataset.openTheme);
        if (th) openThemeModal(th);
        return;
      }

      const saveNews = e.target.closest("[data-toggle-save-news]");
      if (saveNews) {
        const link = saveNews.dataset.toggleSaveNews;
        if (personal.savedNewsLinks.includes(link)) {
          personal.savedNewsLinks = personal.savedNewsLinks.filter((x) => x !== link);
        } else {
          personal.savedNewsLinks.push(link);
        }
        savePersonal();
        renderNews();
        return;
      }

      const histToggle = e.target.closest("[data-toggle-hist]");
      if (histToggle) {
        const tid = histToggle.dataset.toggleHist;
        if (selectedHistThemes.includes(tid)) selectedHistThemes = selectedHistThemes.filter((x) => x !== tid);
        else selectedHistThemes.push(tid);
        renderHistoryView();
      }
    });

    // Stock filters & chart controls
    $("stock-search").addEventListener("input", renderStockList);
    document.querySelectorAll("[data-stock-filter]").forEach((b) => {
      b.addEventListener("click", () => {
        activeStockFilter = b.dataset.stockFilter;
        document.querySelectorAll("[data-stock-filter]").forEach((x) => x.classList.toggle("active", x === b));
        renderStockList();
      });
    });

    $("btn-toggle-fav").addEventListener("click", () => {
      if (personal.favorites.includes(activeSymbol)) {
        personal.favorites = personal.favorites.filter((x) => x !== activeSymbol);
        toast("已從個人自選移除");
      } else {
        personal.favorites.push(activeSymbol);
        toast("已加入個人自選（僅存於本機瀏覽器）");
      }
      savePersonal();
      $("btn-toggle-fav").textContent = personal.favorites.includes(activeSymbol) ? "★" : "☆";
      renderStockList();
    });

    $("btn-save-note").addEventListener("click", () => {
      personal.notes[activeSymbol] = $("st-personal-note").value;
      savePersonal();
      toast("已儲存私人筆記（僅存於本機瀏覽器）");
    });

    $("st-range-group").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      activeRange = parseInt(b.dataset.range, 10);
      $("st-range-group").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      mainChart && mainChart.setVisible(activeRange);
    });
    $("st-ctype-group").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      $("st-ctype-group").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      mainChart && mainChart.setOptions({ ctype: b.dataset.ctype });
    });
    $("st-osc-group").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      $("st-osc-group").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      mainChart && mainChart.setOptions({ osc: b.dataset.osc });
    });
    ["chk-ma5", "chk-ma20", "chk-ma60", "chk-bb"].forEach((id) => {
      $(id).addEventListener("change", () => {
        mainChart && mainChart.setOptions({
          ma5: $("chk-ma5").checked, ma20: $("chk-ma20").checked, ma60: $("chk-ma60").checked, bb: $("chk-bb").checked
        });
      });
    });

    // News filters
    $("news-cat-filters").addEventListener("click", (e) => {
      const b = e.target.closest(".pill");
      if (!b) return;
      activeNewsCat = b.dataset.ncat;
      $("news-cat-filters").querySelectorAll(".pill").forEach((x) => x.classList.toggle("active", x === b));
      renderNews();
    });
    $("news-theme-filter").addEventListener("change", renderNews);
    $("news-sent-filter").addEventListener("change", renderNews);
    $("news-search").addEventListener("input", renderNews);

    // History metric
    $("hist-metric-group").addEventListener("click", (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b) return;
      activeHistMetric = b.dataset.hmetric;
      $("hist-metric-group").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      renderHistoryView();
    });

    // Export / Import personal data
    $("btn-export-local").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(personal, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "tw-stock-radar-personal.json";
      a.click();
      URL.revokeObjectURL(a.href);
      toast("已匯出個人自選與筆記");
    });
    $("import-local-input").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        try {
          personal = Object.assign({}, DEFAULT_LOCAL, JSON.parse(String(r.result || "{}")));
          savePersonal();
          applyPrefs();
          renderStockList();
          renderNews();
          toast("已匯入個人資料");
        } catch { toast("JSON 格式錯誤"); }
      };
      r.readAsText(f, "utf-8");
      e.target.value = "";
    });

    // Modal
    $("tm-close").addEventListener("click", () => $("theme-modal").classList.add("hidden"));
    $("theme-modal").addEventListener("click", (e) => {
      if (e.target === $("theme-modal")) $("theme-modal").classList.add("hidden");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") $("theme-modal").classList.add("hidden");
    });
  }

  async function init() {
    applyPrefs();
    bindEvents();
    try {
      const resp = await fetch("data/latest.json", { cache: "no-store" });
      if (!resp.ok) throw new Error("latest.json missing");
      latest = await resp.json();
      $("data-updated-at").textContent = `資料更新：${(latest.updatedAt || latest.dataDate || "").slice(0, 16).replace("T", " ")}`;
      $("demo-banner").classList.toggle("hidden", !latest.isDemo);
      renderNewsFilters();
      renderRadar();
    } catch {
      $("data-updated-at").textContent = "尚無資料（請用 HTTP 伺服器或 GitHub Pages 開啟）";
      $("benchmark-kpis").innerHTML = `<div class="empty-hint" style="grid-column:1/-1">無法讀取 <code>data/latest.json</code>。請先上傳 GitHub Pages，或使用 VS Code Live Server 開啟 <code>docs/index.html</code>。</div>`;
    }
  }

  init();
})();
