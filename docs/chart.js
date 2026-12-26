/* 台股輪動雷達 — 高解析度 Canvas 圖表引擎（零外部依賴） */
(function () {
  function pal() {
    const cs = getComputedStyle(document.body);
    return {
      bg: cs.getPropertyValue("--surface").trim() || "#111827",
      bg2: cs.getPropertyValue("--surface-2").trim() || "#192234",
      grid: cs.getPropertyValue("--border").trim() || "#25324a",
      text: cs.getPropertyValue("--text-muted").trim() || "#94a3b8",
      textStrong: cs.getPropertyValue("--text").trim() || "#e8eef7",
      dim: cs.getPropertyValue("--text-dim").trim() || "#64748b",
      primary: cs.getPropertyValue("--primary").trim() || "#3b82f6",
      up: cs.getPropertyValue("--up").trim() || "#ef4444",
      down: cs.getPropertyValue("--down").trim() || "#10b981",
      amber: cs.getPropertyValue("--amber").trim() || "#f59e0b",
      violet: cs.getPropertyValue("--violet").trim() || "#a78bfa",
      cyan: cs.getPropertyValue("--cyan").trim() || "#06b6d4",
      ma5: cs.getPropertyValue("--ma5").trim() || "#f59e0b",
      ma20: cs.getPropertyValue("--ma20").trim() || "#38bdf8",
      ma60: cs.getPropertyValue("--ma60").trim() || "#c084fc"
    };
  }

  function fmtPrice(v, isFx) {
    if (v === null || v === undefined || isNaN(v)) return "--";
    if (isFx) return Number(v).toFixed(3);
    if (Math.abs(v) >= 1000) return Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return Number(v).toFixed(2);
  }

  function fmtVol(v) {
    if (!v || v <= 0) return "—";
    if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(v);
  }

  function setupCanvas(canvas) {
    const parent = canvas.parentElement;
    if (!parent) return null;
    const w = Math.max(180, parent.clientWidth);
    const h = Math.max(100, parent.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function observeResize(canvas, fn) {
    if (window.ResizeObserver && canvas.parentElement) {
      new ResizeObserver(fn).observe(canvas.parentElement);
    } else {
      window.addEventListener("resize", fn);
    }
  }

  /* 1. 主技術分析圖（K線/折線 + MA + 布林 + 成交量 + RSI/MACD/KD 副圖） */
  class RadarStockChart {
    constructor(canvas, tooltip) {
      this.canvas = canvas;
      this.tooltip = tooltip;
      this.data = null;
      this.visible = 130;
      this.opts = { ctype: "candle", osc: "rsi", ma5: true, ma20: true, ma60: true, bb: false, isFx: false };
      this.hover = -1;
      this.layout = null;

      canvas.addEventListener("mousemove", (e) => this._onMove(e));
      canvas.addEventListener("mouseleave", () => {
        this.hover = -1;
        this.tooltip && this.tooltip.classList.add("hidden");
        this.render();
      });
      observeResize(canvas, () => this.render());
    }

    setData(stockPayload, visible, opts) {
      this.data = stockPayload;
      this.visible = visible || 130;
      this.opts = Object.assign({}, this.opts, opts || {});
      this.hover = -1;
      this.tooltip && this.tooltip.classList.add("hidden");
      this.render();
    }

    setOptions(opts) {
      this.opts = Object.assign({}, this.opts, opts || {});
      this.render();
    }

    setVisible(n) {
      this.visible = n;
      this.hover = -1;
      this.render();
    }

    _onMove(e) {
      if (!this.layout || !this.data) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const { padL, plotW, step, count } = this.layout;
      if (x < padL || x > padL + plotW) {
        this.hover = -1;
        this.tooltip && this.tooltip.classList.add("hidden");
        this.render();
        return;
      }
      const idx = Math.max(0, Math.min(count - 1, Math.floor((x - padL) / step)));
      this.hover = idx;
      this.render();
      this._showTip(idx, x, rect.width);
    }

    _showTip(idx, mx, cw) {
      if (!this.tooltip || !this.data) return;
      const off = this.layout.offset;
      const fi = off + idx;
      const b = this.data.bars[fi];
      const s = this.data.series;
      const prev = fi > 0 ? this.data.bars[fi - 1] : b;
      const diff = b.close - prev.close;
      const pct = prev.close ? (diff / prev.close) * 100 : 0;
      const cls = diff > 0 ? "is-up" : diff < 0 ? "is-down" : "is-flat";
      const sign = diff > 0 ? "+" : "";
      const fx = this.opts.isFx;
      const rows = [
        `<div style="font-weight:700;margin-bottom:2px;">${b.date}</div>`,
        `開 ${fmtPrice(b.open, fx)} / 高 ${fmtPrice(b.high, fx)}`,
        `低 ${fmtPrice(b.low, fx)} / 收 <strong class="${cls}">${fmtPrice(b.close, fx)}</strong>`,
        `漲跌 <strong class="${cls}">${sign}${fmtPrice(diff, fx)} (${sign}${pct.toFixed(2)}%)</strong>`
      ];
      if (!fx) rows.push(`量 ${fmtVol(b.volume)}`);
      if (this.opts.ma5 && s.ma5[fi] != null) rows.push(`<span style="color:var(--ma5)">MA5 ${fmtPrice(s.ma5[fi], fx)}</span>`);
      if (this.opts.ma20 && s.ma20[fi] != null) rows.push(`<span style="color:var(--ma20)">MA20 ${fmtPrice(s.ma20[fi], fx)}</span>`);
      if (this.opts.ma60 && s.ma60[fi] != null) rows.push(`<span style="color:var(--ma60)">MA60 ${fmtPrice(s.ma60[fi], fx)}</span>`);
      if (this.opts.osc === "rsi" && s.rsi14[fi] != null) rows.push(`RSI(14) <strong>${s.rsi14[fi]}</strong>`);
      if (this.opts.osc === "macd" && s.macdDif[fi] != null) rows.push(`DIF ${s.macdDif[fi]} / DEA ${s.macdDea[fi] ?? "--"}`);
      if (this.opts.osc === "kd" && s.k[fi] != null) rows.push(`K ${s.k[fi]} / D ${s.d[fi] ?? "--"}`);
      this.tooltip.innerHTML = rows.join("<br>");
      this.tooltip.classList.remove("hidden");
      this.tooltip.style.left = mx > cw * 0.55 ? "12px" : "auto";
      this.tooltip.style.right = mx > cw * 0.55 ? "auto" : "92px";
      this.tooltip.style.top = "10px";
    }

    render() {
      const setup = setupCanvas(this.canvas);
      if (!setup) return;
      const { ctx, w, h } = setup;
      const p = pal();

      if (!this.data || !this.data.bars || !this.data.bars.length) {
        ctx.fillStyle = p.text;
        ctx.font = "13px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("尚無走勢資料", w / 2, h / 2);
        return;
      }

      const full = this.data.bars;
      const ser = this.data.series;
      const count = Math.min(full.length, this.visible);
      const offset = full.length - count;
      const bars = full.slice(offset);
      const fx = this.opts.isFx;

      const padL = 10, padR = 82, padT = 14, padB = 24;
      const plotW = w - padL - padR;
      const availH = h - padT - padB;
      const showVol = !fx;
      const priceH = availH * (showVol ? 0.56 : 0.72);
      const volTop = padT + priceH + (showVol ? 10 : 0);
      const volH = showVol ? availH * 0.14 : 0;
      const oscTop = (showVol ? volTop + volH : padT + priceH) + 16;
      const oscH = h - padB - oscTop;

      const step = plotW / Math.max(1, count);
      const xOf = (i) => padL + (i + 0.5) * step;

      let minP = Infinity, maxP = -Infinity, maxV = 0;
      for (let i = 0; i < count; i++) {
        const fi = offset + i;
        minP = Math.min(minP, bars[i].low);
        maxP = Math.max(maxP, bars[i].high);
        if (bars[i].volume > maxV) maxV = bars[i].volume;
        const checks = [];
        if (this.opts.ma5) checks.push(ser.ma5[fi]);
        if (this.opts.ma20) checks.push(ser.ma20[fi]);
        if (this.opts.ma60) checks.push(ser.ma60[fi]);
        if (this.opts.bb) { checks.push(ser.bbUpper[fi], ser.bbLower[fi]); }
        checks.forEach((v) => { if (v != null) { minP = Math.min(minP, v); maxP = Math.max(maxP, v); } });
      }
      const span = Math.max(maxP - minP, minP * 0.01 || 1);
      minP -= span * 0.06;
      maxP += span * 0.06;
      const yOf = (val) => padT + ((maxP - val) / (maxP - minP)) * priceH;

      this.layout = { padL, plotW, step, count, offset };

      const lastClose = bars[bars.length - 1].close;
      const lastY = yOf(lastClose);

      // 價格格線
      ctx.font = "11px ui-monospace, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (let g = 0; g <= 4; g++) {
        const y = padT + (priceH * g) / 4;
        const v = maxP - ((maxP - minP) * g) / 4;
        ctx.strokeStyle = p.grid;
        ctx.setLineDash(g === 4 ? [] : [3, 4]);
        ctx.beginPath();
        ctx.moveTo(padL, Math.round(y) + 0.5);
        ctx.lineTo(padL + plotW, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        if (Math.abs(y - lastY) >= 15) {
          ctx.fillStyle = p.text;
          ctx.fillText(fmtPrice(v, fx), padL + plotW + 6, y);
        }
      }

      // 布林通道填充
      if (this.opts.bb) {
        ctx.save();
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < count; i++) {
          const u = ser.bbUpper[offset + i];
          if (u == null) continue;
          if (!started) { ctx.moveTo(xOf(i), yOf(u)); started = true; }
          else ctx.lineTo(xOf(i), yOf(u));
        }
        for (let i = count - 1; i >= 0; i--) {
          const l = ser.bbLower[offset + i];
          if (l == null) continue;
          ctx.lineTo(xOf(i), yOf(l));
        }
        ctx.closePath();
        ctx.fillStyle = "rgba(100, 116, 139, 0.14)";
        ctx.fill();
        ctx.restore();
        const drawLine = (arr, col, dash) => {
          ctx.save();
          ctx.strokeStyle = col;
          ctx.lineWidth = 1;
          ctx.setLineDash(dash);
          ctx.beginPath();
          let st = false;
          for (let i = 0; i < count; i++) {
            const v = arr[offset + i];
            if (v == null) { st = false; continue; }
            if (!st) { ctx.moveTo(xOf(i), yOf(v)); st = true; } else ctx.lineTo(xOf(i), yOf(v));
          }
          ctx.stroke();
          ctx.restore();
        };
        drawLine(ser.bbUpper, p.dim, [3, 3]);
        drawLine(ser.bbLower, p.dim, [3, 3]);
      }

      // K線或折線
      if (this.opts.ctype === "line") {
        ctx.beginPath();
        bars.forEach((b, i) => (i === 0 ? ctx.moveTo(xOf(i), yOf(b.close)) : ctx.lineTo(xOf(i), yOf(b.close))));
        ctx.strokeStyle = p.primary;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        const cw = Math.max(1.8, Math.min(10, step * 0.66));
        for (let i = 0; i < count; i++) {
          const b = bars[i];
          const x = xOf(i);
          const col = b.close >= b.open ? p.up : p.down;
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, yOf(b.high));
          ctx.lineTo(Math.round(x) + 0.5, yOf(b.low));
          ctx.stroke();
          const top = Math.min(yOf(b.open), yOf(b.close));
          const bh = Math.max(1.5, Math.abs(yOf(b.close) - yOf(b.open)));
          ctx.fillStyle = col;
          ctx.fillRect(x - cw / 2, top, cw, bh);
        }
      }

      // 均線
      const drawMA = (arr, col) => {
        ctx.beginPath();
        let st = false;
        for (let i = 0; i < count; i++) {
          const v = arr[offset + i];
          if (v == null) { st = false; continue; }
          if (!st) { ctx.moveTo(xOf(i), yOf(v)); st = true; } else ctx.lineTo(xOf(i), yOf(v));
        }
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.35;
        ctx.stroke();
      };
      if (this.opts.ma5) drawMA(ser.ma5, p.ma5);
      if (this.opts.ma20) drawMA(ser.ma20, p.ma20);
      if (this.opts.ma60) drawMA(ser.ma60, p.ma60);

      // 現價標籤
      const prevBar = bars.length > 1 ? bars[bars.length - 2] : bars[bars.length - 1];
      const lastCol = lastClose >= prevBar.close ? p.up : p.down;
      ctx.save();
      ctx.strokeStyle = lastCol;
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(lastY) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(lastY) + 0.5);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = lastCol;
      ctx.fillRect(padL + plotW + 2, lastY - 9, padR - 6, 18);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 11px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(fmtPrice(lastClose, fx), padL + plotW + 2 + (padR - 6) / 2, lastY);

      // 成交量
      if (showVol && maxV > 0) {
        const vw = Math.max(1.5, Math.min(9, step * 0.64));
        for (let i = 0; i < count; i++) {
          const b = bars[i];
          const bh = (b.volume / maxV) * volH;
          ctx.fillStyle = b.close >= b.open ? p.up : p.down;
          ctx.globalAlpha = 0.45;
          ctx.fillRect(xOf(i) - vw / 2, volTop + volH - bh, vw, bh);
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = p.dim;
        ctx.font = "10px ui-monospace, monospace";
        ctx.textAlign = "left";
        ctx.fillText(fmtVol(maxV), padL + plotW + 6, volTop + 6);
      }

      // 副圖邊框與標籤
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(padL, oscTop);
      ctx.lineTo(padL + plotW, oscTop);
      ctx.moveTo(padL, oscTop + oscH);
      ctx.lineTo(padL + plotW, oscTop + oscH);
      ctx.stroke();

      const osc = this.opts.osc;
      ctx.fillStyle = p.text;
      ctx.font = "bold 10px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";

      if (osc === "rsi") {
        ctx.fillText("RSI(14)", padL + 4, oscTop + 3);
        const yR = (v) => oscTop + ((100 - v) / 100) * oscH;
        [30, 50, 70].forEach((lvl) => {
          ctx.save();
          ctx.strokeStyle = p.grid;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(padL, yR(lvl));
          ctx.lineTo(padL + plotW, yR(lvl));
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = p.dim;
          ctx.font = "10px ui-monospace, monospace";
          ctx.textBaseline = "middle";
          ctx.fillText(String(lvl), padL + plotW + 6, yR(lvl));
        });
        ctx.beginPath();
        let st = false;
        for (let i = 0; i < count; i++) {
          const v = ser.rsi14[offset + i];
          if (v == null) { st = false; continue; }
          if (!st) { ctx.moveTo(xOf(i), yR(v)); st = true; } else ctx.lineTo(xOf(i), yR(v));
        }
        ctx.strokeStyle = p.amber;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (osc === "macd") {
        ctx.fillText("MACD(12,26,9)", padL + 4, oscTop + 3);
        let maxAbs = 0.01;
        for (let i = 0; i < count; i++) {
          const fi = offset + i;
          [ser.macdDif[fi], ser.macdDea[fi], ser.macdHist[fi]].forEach((v) => {
            if (v != null) maxAbs = Math.max(maxAbs, Math.abs(v));
          });
        }
        const yM = (v) => oscTop + oscH / 2 - (v / (maxAbs * 1.15)) * (oscH / 2);
        const bw = Math.max(1.5, Math.min(8, step * 0.58));
        for (let i = 0; i < count; i++) {
          const hv = ser.macdHist[offset + i];
          if (hv == null) continue;
          const y0 = yM(0), y1 = yM(hv);
          ctx.fillStyle = hv >= 0 ? p.up : p.down;
          ctx.globalAlpha = 0.65;
          ctx.fillRect(xOf(i) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
        }
        ctx.globalAlpha = 1;
        const drawM = (arr, col) => {
          ctx.beginPath();
          let st = false;
          for (let i = 0; i < count; i++) {
            const v = arr[offset + i];
            if (v == null) { st = false; continue; }
            if (!st) { ctx.moveTo(xOf(i), yM(v)); st = true; } else ctx.lineTo(xOf(i), yM(v));
          }
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.3;
          ctx.stroke();
        };
        drawM(ser.macdDif, p.amber);
        drawM(ser.macdDea, p.cyan);
      } else if (osc === "kd") {
        ctx.fillText("KD(9,3,3)", padL + 4, oscTop + 3);
        const yK = (v) => oscTop + ((100 - v) / 100) * oscH;
        [20, 50, 80].forEach((lvl) => {
          ctx.save();
          ctx.strokeStyle = p.grid;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(padL, yK(lvl));
          ctx.lineTo(padL + plotW, yK(lvl));
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = p.dim;
          ctx.font = "10px ui-monospace, monospace";
          ctx.textBaseline = "middle";
          ctx.fillText(String(lvl), padL + plotW + 6, yK(lvl));
        });
        const drawK = (arr, col) => {
          ctx.beginPath();
          let st = false;
          for (let i = 0; i < count; i++) {
            const v = arr[offset + i];
            if (v == null) { st = false; continue; }
            if (!st) { ctx.moveTo(xOf(i), yK(v)); st = true; } else ctx.lineTo(xOf(i), yK(v));
          }
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        };
        drawK(ser.k, p.amber);
        drawK(ser.d, p.violet);
      }

      // 日期刻度
      const xLabels = Math.min(6, count);
      ctx.fillStyle = p.text;
      ctx.font = "11px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let k = 0; k < xLabels; k++) {
        const idx = xLabels === 1 ? 0 : Math.round((k * (count - 1)) / (xLabels - 1));
        const x = Math.max(padL + 26, Math.min(padL + plotW - 26, xOf(idx)));
        ctx.fillText(bars[idx].date.slice(2), x, h - 18);
      }

      // 十字準星
      if (this.hover >= 0 && bars[this.hover]) {
        const hx = Math.round(xOf(this.hover)) + 0.5;
        ctx.save();
        ctx.strokeStyle = p.text;
        ctx.globalAlpha = 0.55;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, oscTop + oscH);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  /* 2. 三大法人近 N 日買賣超長條圖 */
  function renderInstChart(canvas, history) {
    const setup = setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const p = pal();
    if (!history || !history.length) {
      ctx.fillStyle = p.dim;
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("尚無法人歷史資料", w / 2, h / 2);
      return;
    }
    const items = history.slice(-12);
    const padL = 36, padR = 10, padT = 10, padB = 20;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    let maxAbs = 10;
    items.forEach((d) => { maxAbs = Math.max(maxAbs, Math.abs(d.total || 0)); });
    const y0 = padT + ph / 2;
    const yOf = (v) => y0 - (v / (maxAbs * 1.1)) * (ph / 2);
    ctx.strokeStyle = p.grid;
    ctx.beginPath();
    ctx.moveTo(padL, y0);
    ctx.lineTo(padL + pw, y0);
    ctx.stroke();
    const step = pw / items.length;
    const bw = Math.max(4, Math.min(20, step * 0.6));
    items.forEach((d, i) => {
      const cx = padL + (i + 0.5) * step;
      const y1 = yOf(d.total || 0);
      ctx.fillStyle = (d.total || 0) >= 0 ? p.up : p.down;
      ctx.fillRect(cx - bw / 2, Math.min(y0, y1), bw, Math.max(2, Math.abs(y1 - y0)));
      if (items.length <= 8 || i % 2 === 0 || i === items.length - 1) {
        ctx.fillStyle = p.dim;
        ctx.font = "10px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillText(d.date.slice(5), cx, h - 6);
      }
    });
    ctx.fillStyle = p.dim;
    ctx.font = "10px ui-monospace, monospace";
    ctx.textAlign = "right";
    ctx.fillText(Math.round(maxAbs) + "", padL - 4, padT + 8);
    ctx.fillText("-" + Math.round(maxAbs), padL - 4, padT + ph);
  }

  /* 3. 13 族群輪動四象限散點圖 */
  class QuadrantScatterChart {
    constructor(canvas, tooltip, onClickTheme) {
      this.canvas = canvas;
      this.tooltip = tooltip;
      this.onClickTheme = onClickTheme;
      this.themes = [];
      this.points = [];
      canvas.addEventListener("mousemove", (e) => this._onMove(e));
      canvas.addEventListener("mouseleave", () => tooltip && tooltip.classList.add("hidden"));
      canvas.addEventListener("click", (e) => this._onClick(e));
      observeResize(canvas, () => this.render());
    }

    setData(themes) {
      this.themes = themes || [];
      this.render();
    }

    _hitTest(e) {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      let best = null, bestD = 22;
      for (const pt of this.points) {
        const d = Math.hypot(mx - pt.x, my - pt.y);
        if (d < bestD) { bestD = d; best = pt; }
      }
      return { best, mx, my, cw: rect.width };
    }

    _onMove(e) {
      const { best, mx, cw } = this._hitTest(e);
      if (!best) {
        this.canvas.style.cursor = "default";
        this.tooltip && this.tooltip.classList.add("hidden");
        return;
      }
      this.canvas.style.cursor = "pointer";
      const t = best.theme;
      this.tooltip.innerHTML =
        `<strong>${t.name}</strong><br>` +
        `階段：${t.stage}<br>` +
        `綜合熱度：<strong>${t.totalScore}</strong><br>` +
        `聲量：${t.buzzScore}（${t.mentions} 則）<br>` +
        `價量動能：${t.momentumScore}<br>` +
        `近 5 日平均漲跌：${t.avgRet5d >= 0 ? "+" : ""}${t.avgRet5d}%`;
      this.tooltip.classList.remove("hidden");
      this.tooltip.style.left = mx > cw * 0.55 ? "12px" : "auto";
      this.tooltip.style.right = mx > cw * 0.55 ? "auto" : "12px";
      this.tooltip.style.top = "12px";
    }

    _onClick(e) {
      const { best } = this._hitTest(e);
      if (best && this.onClickTheme) this.onClickTheme(best.theme);
    }

    render() {
      const setup = setupCanvas(this.canvas);
      if (!setup) return;
      const { ctx, w, h } = setup;
      const p = pal();
      const padL = 42, padR = 20, padT = 22, padB = 34;
      const pw = w - padL - padR;
      const ph = h - padT - padB;
      const xOf = (v) => padL + (Math.max(0, Math.min(100, v)) / 100) * pw;
      const yOf = (v) => padT + ((100 - Math.max(0, Math.min(100, v))) / 100) * ph;

      // 四象限背景標籤
      const mx = xOf(50), my = yOf(50);
      ctx.fillStyle = "rgba(245, 158, 11, 0.06)";
      ctx.fillRect(padL, padT, pw / 2, ph / 2);
      ctx.fillStyle = "rgba(239, 68, 68, 0.06)";
      ctx.fillRect(mx, padT, pw / 2, ph / 2);

      ctx.strokeStyle = p.grid;
      ctx.strokeRect(padL, padT, pw, ph);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(mx, padT); ctx.lineTo(mx, padT + ph);
      ctx.moveTo(padL, my); ctx.lineTo(padL + pw, my);
      ctx.stroke();
      ctx.restore();

      ctx.font = "11px sans-serif";
      ctx.fillStyle = p.amber; ctx.textAlign = "left"; ctx.fillText("悄悄升溫 / 接棒區", padL + 8, padT + 14);
      ctx.fillStyle = p.up; ctx.textAlign = "right"; ctx.fillText("主升發燒區", padL + pw - 8, padT + 14);
      ctx.fillStyle = p.dim; ctx.textAlign = "left"; ctx.fillText("冷門潛伏區", padL + 8, padT + ph - 8);
      ctx.fillStyle = p.cyan; ctx.textAlign = "right"; ctx.fillText("高檔分歧區", padL + pw - 8, padT + ph - 8);

      ctx.fillStyle = p.text;
      ctx.textAlign = "center";
      ctx.fillText("新聞聲量熱度 →", padL + pw / 2, h - 10);
      ctx.save();
      ctx.translate(14, padT + ph / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText("價量動能 →", 0, 0);
      ctx.restore();

      const colorMap = { "悄悄升溫": p.amber, "主升發燒": p.up, "高檔分歧": p.cyan, "冷門潛伏": p.dim };
      this.points = this.themes.map((t) => {
        const x = xOf(t.buzzScore);
        const y = yOf(t.momentumScore);
        const r = Math.max(7, Math.min(15, 6 + t.totalScore / 13));
        const col = colorMap[t.stage] || p.primary;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = p.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = p.textStrong;
        ctx.font = "11px sans-serif";
        ctx.textAlign = "center";
        const labelBelow = y - r - 14 < padT;
        ctx.textBaseline = labelBelow ? "top" : "alphabetic";
        ctx.fillText(t.name.split(" ")[0], x, labelBelow ? y + r + 4 : y - r - 4);
        ctx.textBaseline = "alphabetic";
        return { x, y, r, theme: t };
      });
    }
  }

  /* 4. 熱度歷史多線比較圖 */
  const SERIES_COLORS = ["#f59e0b", "#ef4444", "#3b82f6", "#10b981", "#a78bfa", "#06b6d4", "#ec4899", "#84cc16", "#f97316", "#14b8a6", "#6366f1", "#eab308", "#94a3b8"];

  class ThemeHistoryChart {
    constructor(canvas, tooltip) {
      this.canvas = canvas;
      this.tooltip = tooltip;
      this.history = [];
      this.selectedIds = [];
      this.metric = "totalScore";
      observeResize(canvas, () => this.render());
    }

    setData(history, selectedIds, metric) {
      this.history = history || [];
      this.selectedIds = selectedIds || [];
      this.metric = metric || "totalScore";
      this.render();
    }

    render() {
      const setup = setupCanvas(this.canvas);
      if (!setup) return;
      const { ctx, w, h } = setup;
      const p = pal();
      if (!this.history.length || !this.selectedIds.length) {
        ctx.fillStyle = p.dim;
        ctx.font = "13px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("請勾選至少一個族群以檢視熱度歷史", w / 2, h / 2);
        return;
      }
      const padL = 40, padR = 16, padT = 16, padB = 28;
      const pw = w - padL - padR;
      const ph = h - padT - padB;
      const n = this.history.length;
      const xOf = (i) => padL + (n === 1 ? pw / 2 : (i / (n - 1)) * pw);
      const yOf = (v) => padT + ((100 - Math.max(0, Math.min(100, v))) / 100) * ph;

      for (let g = 0; g <= 4; g++) {
        const val = g * 25;
        const y = yOf(val);
        ctx.strokeStyle = p.grid;
        ctx.setLineDash(g === 0 ? [] : [3, 4]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = p.dim;
        ctx.font = "10px ui-monospace, monospace";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(String(val), padL - 6, y);
      }

      const xStep = Math.max(1, Math.ceil(n / 8));
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      this.history.forEach((snap, i) => {
        if (i % xStep === 0 || i === n - 1) {
          ctx.fillStyle = p.text;
          ctx.fillText(snap.date.slice(5), xOf(i), h - 18);
        }
      });

      this.selectedIds.forEach((tid, sIdx) => {
        const col = SERIES_COLORS[sIdx % SERIES_COLORS.length];
        ctx.beginPath();
        let st = false;
        this.history.forEach((snap, i) => {
          const t = (snap.themes || []).find((x) => x.id === tid);
          if (!t) { st = false; return; }
          const v = t[this.metric];
          if (v == null) { st = false; return; }
          if (!st) { ctx.moveTo(xOf(i), yOf(v)); st = true; } else ctx.lineTo(xOf(i), yOf(v));
        });
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        this.history.forEach((snap, i) => {
          const t = (snap.themes || []).find((x) => x.id === tid);
          if (!t || t[this.metric] == null) return;
          ctx.beginPath();
          ctx.arc(xOf(i), yOf(t[this.metric]), 3, 0, Math.PI * 2);
          ctx.fillStyle = col;
          ctx.fill();
        });
      });
    }
  }

  window.RadarCharts = {
    RadarStockChart,
    QuadrantScatterChart,
    ThemeHistoryChart,
    renderInstChart,
    fmtPrice,
    fmtVol,
    SERIES_COLORS
  };
})();
