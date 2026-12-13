/* ==========================================================================
   Mirage v1.8.27 "Aperture" — 玻璃层挂载 / 3D 坐标系天体矩阵 / 子版本选择
   --------------------------------------------------------------------------
   - 幂等挂载，可完整卸载（window.MirageUI.unmount），便于注入宿主后一键还原。
   - 观测台抽屉内置交互式 3D 平面坐标系：Astra 混合星云裹挟着整个坐标系，
     Sol / Astra / Terra / Luna 立体分布其中，选中者高亮、其余变暗。
   - 选定天体后，下方可继续选择具体模型版本（6.0 / 6.1 / 6.2）。
   ========================================================================== */
(function (global) {
  "use strict";

  const VERSION = "1.8.27";
  const STORAGE_KEY = "mirage.codex.v18.prefs";
  const REASONING_LEVELS = ["low", "medium", "high", "xhigh"];
  const ASTRA_STYLES = ["m31", "cluster", "rainbow", "crown"];
  const QUALITY_LEVELS = ["low", "medium", "high", "ultra"];
  const SIDEBAR_SELECTOR = ":is([data-sidebar-navigation-root],[data-slate-sidebar-content],[data-testid='history-sidebar'])";
  const BODY_THEME = { luna: "luna-silver", terra: "terra-azure", sun: "sol-amber", astra: "obsidian", omni: "obsidian" };
  const THEMES = [
    { id: "luna-silver", label: "月华" },
    { id: "terra-azure", label: "星海" },
    { id: "sol-amber", label: "日冕" },
    { id: "obsidian", label: "黑曜" }
  ];

  const ACCENT = {
    sun: "251, 191, 36",
    astra: "232, 121, 249",
    terra: "52, 211, 153",
    luna: "203, 213, 225",
    omni: "125, 211, 252"
  };

  const DEFAULT_PREFS = { body: "omni", modelVersion: "6.2", theme: "obsidian", reasoning: "high", quality: "high", optics: true, followHostModel: true, threeBody: true, bootIntro: true, astraStyle: "m31", satelliteCount: 0, dprScale: 1.0, pointScale: 1.0, bloom: 1, motionSpeed: 1, bhScale: 1, bhLensing: 1, bhDiskGlow: 1, bhDriftSpeed: 1 };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function clampNum(v, lo, hi, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  }
  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const p = raw ? Object.assign({}, DEFAULT_PREFS, JSON.parse(raw)) : Object.assign({}, DEFAULT_PREFS);
      if (!THEMES.some((t) => t.id === p.theme)) p.theme = "obsidian";
      if (!["omni", "astra", "sun", "terra", "luna"].includes(p.body)) p.body = DEFAULT_PREFS.body;
      if (!QUALITY_LEVELS.includes(p.quality)) p.quality = DEFAULT_PREFS.quality;
      if (!ASTRA_STYLES.includes(p.astraStyle)) p.astraStyle = "m31";
      p.threeBody = p.threeBody !== false;
      p.bootIntro = p.bootIntro !== false;
      p.satelliteCount = Math.round(clampNum(p.satelliteCount, 0, 25, DEFAULT_PREFS.satelliteCount));
      p.dprScale = clampNum(p.dprScale, 0.75, 1.5, DEFAULT_PREFS.dprScale);
      p.pointScale = clampNum(p.pointScale, 0.6, 1.6, DEFAULT_PREFS.pointScale);
      p.bloom = clampNum(p.bloom, 0.2, 2.2, DEFAULT_PREFS.bloom);
      p.motionSpeed = clampNum(p.motionSpeed, 0, 2.5, DEFAULT_PREFS.motionSpeed);
      p.bhScale = clampNum(p.bhScale, 0.5, 2.2, DEFAULT_PREFS.bhScale);
      p.bhLensing = clampNum(p.bhLensing, 0.3, 2.5, DEFAULT_PREFS.bhLensing);
      p.bhDiskGlow = clampNum(p.bhDiskGlow, 0.2, 2.5, DEFAULT_PREFS.bhDiskGlow);
      p.bhDriftSpeed = clampNum(p.bhDriftSpeed, 0, 2.5, DEFAULT_PREFS.bhDriftSpeed);
      return p;
    } catch (_) { return Object.assign({}, DEFAULT_PREFS); }
  }
  function savePrefs(p) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); } catch (_) {}
  }

  function ansEmblemSvg(size) {
    const s = size || 16;
    return `<svg viewBox="0 0 512 512" width="${s}" height="${s}" aria-hidden="true" focusable="false"><path d="M 216.45 377.74 A 128 128 0 1 1 295.55 377.74" fill="none" stroke="currentColor" stroke-width="4.2" stroke-linecap="round"/><path d="M 150.63 326.9 A 128.4 128.4 0 1 1 378.04 220.85 A 127 127 0 1 0 150.63 326.9 Z" fill="currentColor"/><g fill="none" stroke="currentColor" stroke-linecap="round"><path d="M 271.47 108.81 A 148 148 0 0 1 384.17 182" stroke-width="3.4"/><line x1="305.99" y1="125.77" x2="312.08" y2="109.89" stroke-width="3.6"/><line x1="331.98" y1="139.01" x2="341.24" y2="124.75" stroke-width="3.6"/><line x1="354.64" y1="157.36" x2="366.66" y2="145.34" stroke-width="3.6"/><line x1="372.99" y1="180.02" x2="387.25" y2="170.76" stroke-width="3.6"/></g><g transform="rotate(-21 256 256)"><path d="M 158 216.16 A 196 46 0 0 1 354 216.16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" opacity="0.78"/><path d="M 398.17 223.73 A 198.2 47.6 0 1 1 113.03 223.73 L 116.5 224.7 A 194.2 44.2 0 1 0 395.9 224.7 Z" fill="currentColor"/></g><path d="M 256 74 L 258.1 236 Q 258.4 253.6 276 253.9 L 438 256 L 276 258.1 Q 258.4 258.4 258.1 276 L 256 438 L 253.9 276 Q 253.6 258.4 236 258.1 L 74 256 L 236 253.9 Q 253.6 253.6 253.9 236 Z" fill="currentColor"/><circle cx="365.51" cy="256" r="8.5" fill="currentColor"/></svg>`;
  }

  /* ------------------------- 本地壁纸存储 ------------------------- */

  const WallpaperStore = {
    dbName: "MirageCodexWallpaperDB",
    store: "wallpapers",
    open() {
      return new Promise((resolve, reject) => {
        if (!global.indexedDB) return reject(new Error("IndexedDB unavailable"));
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(this.store)) req.result.createObjectStore(this.store);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },
    async save(file) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(this.store, "readwrite");
        tx.objectStore(this.store).put({ blob: file, type: file.type }, "active");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async load() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const req = db.transaction(this.store, "readonly").objectStore(this.store).get("active");
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },
    async clear() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(this.store, "readwrite");
        tx.objectStore(this.store).delete("active");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  };

  function applyWallpaper(layer, rec) {
    layer.querySelectorAll("img,video").forEach((n) => {
      if (n.src && n.src.startsWith("blob:")) URL.revokeObjectURL(n.src);
      n.remove();
    });
    if (!rec || !rec.blob) return;
    const url = URL.createObjectURL(rec.blob);
    if (rec.type && rec.type.indexOf("video/") === 0) {
      const v = document.createElement("video");
      v.src = url; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
      v.setAttribute("aria-hidden", "true");
      layer.appendChild(v);
    } else {
      const img = document.createElement("img");
      img.src = url; img.alt = ""; img.setAttribute("aria-hidden", "true");
      layer.appendChild(img);
    }
  }

  /* ------------------------- 3D 坐标系舞台渲染器 ------------------------- */

  function createCoordinateStage(canvas, getState, onSelectBody, engine) {
    const ctx = canvas.getContext("2d");
    const TAU = Math.PI * 2;
    const GOLDEN = Math.PI * (3 - Math.sqrt(5));
    let s = 48271;
    const rand = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };

    // 1. Astra 裹挟整个坐标系的 3D 混合星云微粒（1600 颗）
    const nebColors = ["#fff3e0", "#f472b6", "#e879f9", "#8b5cf6", "#93c5fd", "#60a5fa"];
    const nebulaPts = [];
    for (let i = 0; i < 1600; i++) {
      const arm = i % 2;
      const t = Math.pow(rand(), 0.85);
      const ang = arm * Math.PI + t * 3.4 + (rand() - 0.5) * 1.1;
      const r = 0.14 + t * 1.38;
      nebulaPts.push({
        x: Math.cos(ang) * r + (rand() - 0.5) * 0.25,
        y: (rand() - 0.5) * (0.42 * (1 - t * 0.35)),
        z: Math.sin(ang) * r + (rand() - 0.5) * 0.25,
        c: nebColors[Math.floor(rand() * nebColors.length)],
        a: 0.14 + (1 - t * 0.45) * rand() * 0.55,
        s: 0.7 + rand() * 0.9
      });
    }

    // 2. 生成每个天体的微缩 3D 粒子球
    function makeMiniSphere(bodyKey, count) {
      const pts = [];
      for (let i = 0; i < count; i++) {
        const y = 1 - (i / (count - 1)) * 2;
        const rad = Math.sqrt(Math.max(0, 1 - y * y));
        const th = GOLDEN * i;
        const x = Math.cos(th) * rad;
        const z = Math.sin(th) * rad;
        let col = "#e2e8f0";
        if (bodyKey === "sun") {
          col = (i % 5 === 0) ? "#fff7ed" : (i % 2 === 0 ? "#fbbf24" : "#f59e0b");
        } else if (bodyKey === "terra") {
          const patch = Math.sin(x * 3.2 + z * 2.1) + Math.cos(y * 3.8);
          col = Math.abs(y) > 0.84 ? "#f1f5f9" : (patch > 0.25 ? "#34d399" : "#38bdf8");
        } else if (bodyKey === "luna") {
          const maria = Math.sin(x * 2.5 - y * 2.1) + Math.cos(z * 2.8);
          col = maria < -0.2 ? "#64748b" : "#e2e8f0";
        } else {
          col = i % 3 === 0 ? "#f472b6" : (i % 2 === 0 ? "#c084fc" : "#93c5fd");
        }
        pts.push({ x, y, z, c: col });
      }
      return pts;
    }

    // Astra 混合星云团（多处浓密团块，非球形）
    function makeNebulaClumps(count) {
      const pts = [];
      const corePal = ["#ffe8c8", "#ffd4a2", "#ffffff"];
      const armPal  = ["#8ac6ff", "#60a6f8", "#f276ae", "#a78bfa"];
      const cx = Math.cos(0.58), sx = Math.sin(0.58);
      for (let i = 0; i < count; i++) {
        let gx, gy, gz, col;
        if (i < count * 0.24) {
          const r = Math.pow(rand(), 1.8) * 0.34;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          gx = Math.sin(ph) * Math.cos(th) * r;
          gy = Math.cos(ph) * r * 0.45;
          gz = Math.sin(ph) * Math.sin(th) * r;
          col = corePal[i % corePal.length];
        } else {
          const arm = (i % 2) * Math.PI;
          const r = 0.16 + Math.pow(rand(), 0.9) * 0.96;
          const th = arm + 2.6 * Math.log(1 + r * 3.4) + (rand() - 0.5) * 0.35;
          gx = Math.cos(th) * r;
          gz = Math.sin(th) * r;
          gy = (rand() - 0.5) * 0.06;
          col = armPal[i % armPal.length];
        }
        pts.push({
          x: gx,
          y: gy * cx - gz * sx,
          z: gz * cx + gy * sx,
          c: col
        });
      }
      return pts;
    }

    // 真实比例与倾角：Sol 最大，Terra 次之(23.4°轴倾角)，Luna 最小且沿倾斜轨道绕 Terra 同步公转，Astra 为裹挟星云
    const bodies = [
      { key: "luna",  label: "Luna",  pos: { x: -0.84, y: 0.15, z: -0.12 }, r: 0.068, tilt: 0.09, spinRate: 0.14, pts: makeMiniSphere("luna", 240) },
      { key: "terra", label: "Terra", pos: { x: -0.34, y: 0.16, z:  0.04 }, r: 0.135, tilt: 0.41, spinRate: 0.46, pts: makeMiniSphere("terra", 380) },
      { key: "sun",   label: "Sol",   pos: { x:  0.24, y: 0.20, z:  0.14 }, r: 0.22,  tilt: 0.12, spinRate: 0.22, pts: makeMiniSphere("sun", 420) },
      { key: "astra", label: "Astra", pos: { x:  0.80, y: 0.26, z: -0.04 }, r: 0.21,  tilt: 0.18, spinRate: 0.04, pts: makeNebulaClumps(520) }
    ];

    let hoverKey = null;
    let stagePtr = { x: -999, y: -999 };
    let hitBoxes = [];
    // 153 颗磁力微点向量场（17x9 均匀点阵）
    const magDots = [];
    for (let gyi = 0; gyi < 9; gyi++) {
      for (let gxi = 0; gxi < 17; gxi++) {
        magDots.push({ u: (gxi + 0.5) / 17, v: (gyi + 0.5) / 9 });
      }
    }
    let raf = null;
    let stageFrames=0,stageLastAt=-Infinity;

    function project(wx, wy, wz, w, h, yaw, pitch) {
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const x1 = wx * cy - wz * sy;
      const z1 = wz * cy + wx * sy;
      const y2 = wy * cp - z1 * sp;
      const z2 = z1 * cp + wy * sp;
      const cam = 3.1;
      const p = cam / (cam - z2);
      const scale = Math.min(w, h) * 0.56;
      return { sx: w * 0.5 + x1 * scale * p, sy: h * 0.52 - y2 * scale * p, z: z2, p: p };
    }

    function draw(now) {
      stageFrames++;
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(200, Math.round(rect.width || 410));
      const h = Math.max(160, Math.round(rect.height || 224));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 153 颗磁力微点向量场（指针靠近时温柔外推并泛起天蓝微光）
      for (let i = 0; i < magDots.length; i++) {
        const md = magDots[i];
        let bx = md.u * w, by = md.v * h;
        const dx = bx - stagePtr.x, dy = by - stagePtr.y;
        const d2 = dx * dx + dy * dy;
        const influence = Math.exp(-d2 / 2600);
        if (influence > 0.01 && d2 > 0.1) {
          const d = Math.sqrt(d2);
          bx += (dx / d) * influence * 11;
          by += (dy / d) * influence * 11;
        }
        const sz = 1.0 + influence * 1.45;
        ctx.globalAlpha = 0.10 + influence * 0.65;
        ctx.fillStyle = influence > 0.25 ? "#7dd3fc" : "rgba(255,255,255,0.6)";
        ctx.fillRect(bx - sz * 0.5, by - sz * 0.5, sz, sz);
      }
      ctx.globalAlpha = 1;

      const st = getState();
      const t = (now || 0) * 0.001;
      const yaw = -0.26 + Math.sin(t * 0.15) * 0.05;
      const pitch = 0.38;
      const isAstraActive = st.body === "astra" || st.body === "omni";

      // 1. Astra 星云裹挟着整个立体平面坐标系
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const nebAlphaScale = isAstraActive ? 1.15 : 0.20;
      for (let i = 0; i < nebulaPts.length; i++) {
        const np = nebulaPts[i];
        const rot = t * 0.04;
        const rx = np.x * Math.cos(rot) - np.z * Math.sin(rot);
        const rz = np.z * Math.cos(rot) + np.x * Math.sin(rot);
        const pt = project(rx, np.y, rz, w, h, yaw, pitch);
        ctx.globalAlpha = np.a * nebAlphaScale;
        ctx.fillStyle = np.c;
        ctx.fillRect(pt.sx, pt.sy, np.s, np.s);
      }
      ctx.restore();

      // 2. 立体平面坐标系网格 (XZ Plane at y = -0.14)
      const gy = -0.14;
      ctx.save();
      ctx.strokeStyle = isAstraActive ? "rgba(196, 181, 253, 0.20)" : "rgba(255, 255, 255, 0.11)";
      ctx.lineWidth = 0.75;
      for (let k = -4; k <= 4; k++) {
        const v = k * 0.28;
        const a1 = project(-1.12, gy, v, w, h, yaw, pitch);
        const a2 = project( 1.12, gy, v, w, h, yaw, pitch);
        ctx.beginPath(); ctx.moveTo(a1.sx, a1.sy); ctx.lineTo(a2.sx, a2.sy); ctx.stroke();
        const b1 = project(v, gy, -1.12, w, h, yaw, pitch);
        const b2 = project(v, gy,  1.12, w, h, yaw, pitch);
        ctx.beginPath(); ctx.moveTo(b1.sx, b1.sy); ctx.lineTo(b2.sx, b2.sy); ctx.stroke();
      }
      // 主坐标轴 X / Y / Z
      ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = 1;
      const o0 = project(0, gy, 0, w, h, yaw, pitch);
      const axX = project(1.22, gy, 0, w, h, yaw, pitch);
      const axZ = project(0, gy, 1.22, w, h, yaw, pitch);
      const axY = project(0, 0.56, 0, w, h, yaw, pitch);
      ctx.beginPath();
      ctx.moveTo(o0.sx, o0.sy); ctx.lineTo(axX.sx, axX.sy);
      ctx.moveTo(o0.sx, o0.sy); ctx.lineTo(axZ.sx, axZ.sy);
      ctx.moveTo(o0.sx, o0.sy); ctx.lineTo(axY.sx, axY.sy);
      ctx.stroke();
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = "rgba(255, 255, 255, 0.38)";
      ctx.fillText("X", axX.sx + 6, axX.sy + 3);
      ctx.fillText("Z", axZ.sx - 10, axZ.sy + 4);
      ctx.fillText("Y", axY.sx - 3, axY.sy - 6);
      ctx.restore();

      const terraB = bodies[1], lunaB = bodies[0], sunB = bodies[2], astraB = bodies[3];
      if (st.body === "omni") {
        // Omni 真实天文层级：Astra 居外轴上方正中，Sol 绕轴微旋，Terra 绕 Sol 公转，Luna 绕 Terra 公转
        astraB.pos.x = 0.0; astraB.pos.y = 0.44; astraB.pos.z = 0.0;
        const sunAng = t * 0.14;
        sunB.pos.x = Math.cos(sunAng) * 0.14;
        sunB.pos.z = Math.sin(sunAng) * 0.14;
        sunB.pos.y = 0.08;
        const terraAng = t * 0.36 + 0.9;
        terraB.pos.x = sunB.pos.x + Math.cos(terraAng) * 0.62;
        terraB.pos.z = sunB.pos.z + Math.sin(terraAng) * 0.62;
        terraB.pos.y = 0.06 + Math.sin(terraAng) * 0.03;
        const moonAng = t * 1.15 + 1.8;
        lunaB.pos.x = terraB.pos.x + Math.cos(moonAng) * 0.24;
        lunaB.pos.z = terraB.pos.z + Math.sin(moonAng) * 0.24;
        lunaB.pos.y = terraB.pos.y + Math.sin(moonAng) * 0.035;

        // 绘制嵌套轨道环（Sol 微旋环 + Terra 公转环 + Luna 绕地环）
        ctx.save();
        ctx.strokeStyle = "rgba(125, 211, 252, 0.22)";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (let s = 0; s <= 48; s++) {
          const a = (s / 48) * TAU;
          const pt = project(sunB.pos.x + Math.cos(a) * 0.62, 0.06 + Math.sin(a) * 0.03, sunB.pos.z + Math.sin(a) * 0.62, w, h, yaw, pitch);
          if (s === 0) ctx.moveTo(pt.sx, pt.sy); else ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.stroke();
        ctx.strokeStyle = "rgba(203, 213, 225, 0.22)";
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        for (let s = 0; s <= 32; s++) {
          const a = (s / 32) * TAU;
          const pt = project(terraB.pos.x + Math.cos(a) * 0.24, terraB.pos.y + Math.sin(a) * 0.035, terraB.pos.z + Math.sin(a) * 0.24, w, h, yaw, pitch);
          if (s === 0) ctx.moveTo(pt.sx, pt.sy); else ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.stroke();
        ctx.restore();
      } else {
        astraB.pos.x =  0.80; astraB.pos.y = 0.26; astraB.pos.z = -0.04;
        sunB.pos.x   =  0.24; sunB.pos.y   = 0.20; sunB.pos.z   =  0.14;
        terraB.pos.x = -0.34; terraB.pos.y = 0.16; terraB.pos.z =  0.04;
        const moonOrbitAng = t * 0.22 + 0.65;
        lunaB.pos.x = -0.84 + Math.cos(moonOrbitAng) * 0.06;
        lunaB.pos.z = -0.12 + Math.sin(moonOrbitAng) * 0.10;
        lunaB.pos.y =  0.15 + Math.sin(moonOrbitAng) * 0.025;
      }

      // 3. 排序并绘制 4 个立体模型（真实轴倾角 + 来自 Sol 方向的昼夜受光）
      const sorted = bodies.map((b) => {
        const prj = project(b.pos.x, b.pos.y, b.pos.z, w, h, yaw, pitch);
        const basePrj = project(b.pos.x, gy, b.pos.z, w, h, yaw, pitch);
        return { b, prj, basePrj };
      }).sort((u, v) => u.prj.z - v.prj.z);

      hitBoxes = [];
      for (let idx = 0; idx < sorted.length; idx++) {
        const item = sorted[idx];
        const b = item.b;
        const active = st.body === b.key || st.body === "omni";
        const hovered = hoverKey === b.key;
        const bright = active ? 1.0 : (hovered ? 0.72 : 0.34);
        const radPx = b.r * Math.min(w, h) * 0.54 * item.prj.p * (active ? 1.12 : 1.0);
        const cx = item.prj.sx, cy = item.prj.sy;

        // 垂线投影到坐标系平面
        ctx.save();
        ctx.strokeStyle = active ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.10)";
        ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(item.basePrj.sx, item.basePrj.sy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = active ? "rgba(255,255,255,0.58)" : "rgba(255,255,255,0.18)";
        ctx.beginPath(); ctx.arc(item.basePrj.sx, item.basePrj.sy, active ? 2.4 : 1.4, 0, TAU); ctx.fill();
        ctx.restore();

        // 轻量激活微光环（替代粗白圆圈，避免多个天体同时高亮时遮挡）
        if ((active || hovered) && b.key !== "astra" && st.body !== "omni") {
          ctx.save();
          ctx.strokeStyle = active ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.22)";
          ctx.lineWidth = 0.9;
          ctx.beginPath(); ctx.arc(cx, cy, Math.max(11, radPx + 4.5), 0, TAU); ctx.stroke();
          ctx.restore();
        }

        // 回归 3D 粒子组成球体模型 + 连续自转与轴倾角渲染
        ctx.save();
        ctx.globalAlpha = bright;
        const spinA = t * (b.spinRate || 0.25);
        const csA = Math.cos(spinA), ssA = Math.sin(spinA);
        const ctA = Math.cos(b.tilt || 0), stA = Math.sin(b.tilt || 0);
        if (b.key === "sun") {
          const cor = ctx.createRadialGradient(cx, cy, radPx * 0.2, cx, cy, radPx * 1.7);
          cor.addColorStop(0, "rgba(255, 244, 200, 0.42)");
          cor.addColorStop(0.55, "rgba(251, 191, 36, 0.16)");
          cor.addColorStop(1, "rgba(245, 158, 11, 0)");
          ctx.fillStyle = cor;
          ctx.beginPath(); ctx.arc(cx, cy, radPx * 1.7, 0, TAU); ctx.fill();
          for (let i = 0; i < b.pts.length; i++) {
            const p = b.pts[i];
            const x1 = p.x * csA - p.z * ssA;
            const z1 = p.z * csA + p.x * ssA;
            const y2 = p.y * ctA - z1 * stA;
            const z2 = z1 * ctA + p.y * stA;
            if (z2 < -0.18) continue;
            const sx = cx + x1 * radPx;
            const sy = cy - y2 * radPx;
            ctx.globalAlpha = bright * (0.45 + 0.55 * clamp(z2 + 0.4, 0, 1));
            ctx.fillStyle = p.c;
            ctx.fillRect(sx - 0.85, sy - 0.85, 1.7, 1.7);
          }
        } else if (b.key === "terra" || b.key === "luna") {
          // 实心暗面衬底保证粒子球体具备遮挡感
          ctx.fillStyle = b.key === "terra" ? "rgba(7, 16, 36, 0.86)" : "rgba(18, 25, 42, 0.86)";
          ctx.beginPath(); ctx.arc(cx, cy, radPx * 0.96, 0, TAU); ctx.fill();
          const dx = sunB.pos.x - b.pos.x, dy = sunB.pos.y - b.pos.y, dz = sunB.pos.z - b.pos.z;
          const dl = Math.hypot(dx, dy, dz) || 1;
          const lx = dx / dl, ly = dy / dl, lz = dz / dl;
          for (let i = 0; i < b.pts.length; i++) {
            const p = b.pts[i];
            const x1 = p.x * csA - p.z * ssA;
            const z1 = p.z * csA + p.x * ssA;
            const y2 = p.y * ctA - z1 * stA;
            const z2 = z1 * ctA + p.y * stA;
            if (z2 < -0.06) continue;
            const ndl = clamp(x1 * lx + y2 * ly + z2 * lz, -0.2, 1.0);
            const lit = 0.22 + 0.78 * Math.max(0, ndl);
            const sx = cx + x1 * radPx;
            const sy = cy - y2 * radPx;
            ctx.globalAlpha = bright * lit;
            ctx.fillStyle = p.c;
            ctx.fillRect(sx - 0.8, sy - 0.8, 1.65, 1.65);
          }
          if (b.key === "terra") {
            ctx.globalAlpha = bright * 0.42;
            ctx.strokeStyle = "#7dd3fc";
            ctx.lineWidth = 0.85;
            ctx.beginPath(); ctx.arc(cx, cy, radPx + 0.6, 0, TAU); ctx.stroke();
            const sa = t * 1.1;
            ctx.globalAlpha = bright;
            ctx.fillStyle = "#fbbf24";
            ctx.fillRect(cx + Math.cos(sa) * (radPx + 7) - 2.5, cy + Math.sin(sa) * (radPx * 0.36 + 2.5) - 1, 5, 2);
          }
        } else if (st.astraStyle === "crown") {
          const peak = cy-radPx*.53;
          const glow = ctx.createRadialGradient(cx,peak,0,cx,peak,radPx);
          glow.addColorStop(0,"rgba(220,247,255,.94)");
          glow.addColorStop(.28,"rgba(92,180,255,.32)");
          glow.addColorStop(1,"rgba(53,102,255,0)");
          ctx.fillStyle=glow;
          ctx.fillRect(cx-radPx,peak-radPx,2*radPx,2*radPx);
          for (let i=0;i<b.pts.length;i++) {
            const p=b.pts[i];
            const a=(i*.618034+t*.009)%1*2.4-1.2;
            ctx.globalAlpha=bright*(.45+.4*Math.cos(a*2));
            ctx.fillStyle=i%3===0?"#ffffff":"#89caff";
            ctx.fillRect(cx+Math.sin(a)*radPx*1.28,peak+(1-Math.cos(a)+p.y*.16)*radPx*1.45,1.25,1.25);
          }
          ctx.globalAlpha=bright;ctx.fillStyle="#e9faff";
          ctx.fillRect(cx-.5,peak-radPx*.43,1,radPx*.86);
          ctx.fillRect(cx-radPx*.32,peak-.5,radPx*.64,1);
        } else {
          // Astra：M31 旋涡 / 白色星团 / 五彩星云 3D 旋转粒子预览
          const aStyle = st.astraStyle || "m31";
          const isClu = aStyle === "cluster";
          const isRain = aStyle === "rainbow";
          const ag = ctx.createRadialGradient(cx, cy, 0, cx, cy, radPx * 1.45);
          ag.addColorStop(0, isClu ? "rgba(255, 252, 245, 0.92)" : "rgba(255, 245, 225, 0.82)");
          ag.addColorStop(0.35, isClu ? "rgba(226, 232, 240, 0.35)" : (isRain ? "rgba(56, 189, 248, 0.30)" : "rgba(232, 121, 249, 0.30)"));
          ag.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = ag;
          ctx.beginPath(); ctx.arc(cx, cy, radPx * 1.45, 0, TAU); ctx.fill();
          const spin = t * 0.24;
          const cs = Math.cos(spin), ss = Math.sin(spin);
          const rainPal = ["#38bdf8", "#a855f7", "#f472b6", "#fbbf24", "#2dd4bf"];
          for (let i = 0; i < b.pts.length; i++) {
            const p = b.pts[i];
            const x1 = p.x * cs - p.z * ss;
            const z1 = p.z * cs + p.x * ss;
            const sx = cx + x1 * radPx * (isClu ? 0.72 : 1.05);
            const sy = cy - p.y * radPx * (isClu ? 1.15 : 1.05);
            ctx.globalAlpha = bright * (0.52 + 0.48 * Math.max(0, z1 + 0.4));
            ctx.fillStyle = isClu ? (i % 4 === 0 ? "#ffffff" : "#e2e8f0") : (isRain ? rainPal[(i + Math.floor(t * 2)) % 5] : p.c);
            ctx.fillRect(sx, sy, 1.4, 1.4);
          }
        }
        ctx.restore();

        // 模型标签（Astra 在星云正上方，避免与下方 Sol 重叠）
        ctx.save();
        ctx.font = (active ? "600 " : "400 ") + '10px "JetBrains Mono", monospace';
        ctx.textAlign = "center";
        ctx.fillStyle = active ? "#ffffff" : (hovered ? "rgba(255,255,255,0.78)" : "rgba(255,255,255,0.42)");
        const labelY = (b.key === "astra" && st.body === "omni") ? (cy - radPx - 8) : (cy + radPx + 14);
        ctx.fillText(b.label.toUpperCase(), cx, labelY);
        ctx.restore();

        hitBoxes.push({ key: b.key, x: cx, y: cy, r: Math.max(22, radPx + 10) });
      }

      // 弹性三次贝塞尔信号光流：连接坐标系原点与当前选中天体，天蓝光点匀速传输并在两端淡入淡出
      const activeBox = hitBoxes.find((hb) => hb.key === st.body);
      if (activeBox) {
        const p0x = o0.sx, p0y = o0.sy;
        const p3x = activeBox.x, p3y = activeBox.y;
        const spanX = Math.max(36, Math.abs(p3x - p0x) * 0.55);
        const dirX = p3x >= p0x ? 1 : -1;
        const p1x = p0x + dirX * spanX, p1y = p0y;
        const p2x = p3x - dirX * spanX, p2y = p3y;

        ctx.save();
        ctx.strokeStyle = "rgba(125, 211, 252, 0.34)";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.bezierCurveTo(p1x, p1y, p2x, p2y, p3x, p3y);
        ctx.stroke();

        // 两个沿三次贝塞尔参数方程匀速流动的信号光点
        for (let k = 0; k < 2; k++) {
          const u = (t * 0.55 + k * 0.5) % 1.0;
          const iu = 1.0 - u;
          const bx = iu*iu*iu*p0x + 3*iu*iu*u*p1x + 3*iu*u*u*p2x + u*u*u*p3x;
          const by = iu*iu*iu*p0y + 3*iu*iu*u*p1y + 3*iu*u*u*p2y + u*u*u*p3y;
          const endFade = Math.sin(u * Math.PI);
          ctx.globalAlpha = endFade * 0.95;
          ctx.fillStyle = "#7dd3fc";
          ctx.beginPath();
          ctx.arc(bx, by, 2.3, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    function pickAt(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      let best = null, bestD = 1e9;
      for (let i = 0; i < hitBoxes.length; i++) {
        const hb = hitBoxes[i];
        const d = Math.hypot(x - hb.x, y - hb.y);
        if (d <= hb.r && d < bestD) { best = hb.key; bestD = d; }
      }
      return best;
    }

    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      stagePtr = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      hoverKey = pickAt(e.clientX, e.clientY);
      canvas.style.cursor = hoverKey ? "pointer" : "default";
    });
    canvas.addEventListener("pointerleave", () => { hoverKey = null; stagePtr = { x: -999, y: -999 }; });
    canvas.addEventListener("click", (e) => {
      const hit = pickAt(e.clientX, e.clientY);
      if (hit) onSelectBody(hit);
    });

    function start() {
      if (raf) return;
      stageLastAt=performance.now()-1000/60;
      const tick = (now) => {
        const elapsed=now-stageLastAt;
        if(!document.hidden && elapsed>=1000/60-0.5) {
          stageLastAt+=1000/60; if(stageLastAt<now-1000/60)stageLastAt=now;
          draw(engine.motionClock);
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
    }

    return { start, stop, draw, getTelemetry: () => ({frames:stageFrames,running:raf!==null,lastFrameAt:stageLastAt}) };
  }

  /* ----------------------- 游荡黑洞：可撤销的视觉彩蛋 ----------------------- */

  function createWanderingBlackHole(engine, getPrefs) {
    const IDLE_MS = 120000;
    const CARD_SELECTOR = '[data-user-message-bubble],[data-markdown-text-style="assistant-message"] > *,pre,.mx-card,.mx-msg-user,[data-tool-call],[data-testid="artifact-card"]';
    const STYLE_KEYS = ["transform", "opacity", "filter", "transition"];
    const affected = new Map();
    const returning = new Set();
    const motion = global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)");
    let active = false, automatic = false, destroyed = false;
    let frame = null, idle = null;
    let lastInput = performance.now(), lastContext = -Infinity;
    let startedAt = 0, renderedAt = 0, scannedAt = -Infinity;
    let phase = "idle", phaseAt = 0, amount = 0, exitFrom = 1;
    let originX = 0.5, originY = 0.5, orbitX = 0, orbitY = 0;
    let candidates = [], scrollRoot = null;
    const ease = (value) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };

    function armIdle() {
      clearTimeout(idle);
      idle = null;
      if (destroyed || active || document.hidden || engine.taskRunning || engine.cinemaActive) return;
      idle = setTimeout(() => {
        idle = null;
        if (performance.now() - lastInput >= IDLE_MS) start(true);
        else armIdle();
      }, Math.max(100, IDLE_MS - (performance.now() - lastInput)));
    }

    function captureCard(element) {
      const computed = getComputedStyle(element);
      const original = new Map();
      STYLE_KEYS.forEach((key) => original.set(key, {
        value: element.style.getPropertyValue(key), priority: element.style.getPropertyPriority(key)
      }));
      return {
        element, original, hadStyle: element.hasAttribute("style"), written: new Map(),
        base: { transform: computed.transform, opacity: computed.opacity, filter: computed.filter },
        force: 0, velocity: 0, dx: 0, dy: 0, nx: 0, ny: 0
      };
    }

    function writeCard(entry, key, value) {
      const style = entry.element.style;
      const current = style.getPropertyValue(key), priority = style.getPropertyPriority(key);
      const previous = entry.written.get(key);
      if (previous && (current !== previous.value || priority !== previous.priority)) {
        // Preserve a newer native update instead of restoring a stale snapshot.
        entry.original.set(key, { value: current, priority });
        if (key !== "transition") entry.base[key] = getComputedStyle(entry.element)[key];
      }
      style.setProperty(key, value, "important");
      entry.written.set(key, { value: style.getPropertyValue(key), priority: style.getPropertyPriority(key) });
    }

    function restoreCard(entry, soften) {
      const element = entry.element;
      const from = {};
      ["transform", "opacity", "filter"].forEach((key) => { from[key] = getComputedStyle(element)[key]; });
      entry.original.forEach((saved, key) => {
        const written = entry.written.get(key);
        if (!written || element.style.getPropertyValue(key) !== written.value || element.style.getPropertyPriority(key) !== written.priority) return;
        if (saved.value) element.style.setProperty(key, saved.value, saved.priority);
        else element.style.removeProperty(key);
      });
      if (!entry.hadStyle && element.getAttribute("style") === "") element.removeAttribute("style");
      // Inline properties are already restored; a short, cancellable visual return softens exit.
      if (soften && element.isConnected && element.animate && !(motion && motion.matches)) {
        const computed = getComputedStyle(element);
        const animation = element.animate([from, {
          transform: computed.transform, opacity: computed.opacity, filter: computed.filter
        }], { duration: 280, easing: "cubic-bezier(.16,.8,.24,1)", fill: "none" });
        returning.add(animation);
        animation.onfinish = animation.oncancel = () => returning.delete(animation);
      }
    }

    function finish(soften) {
      active = false;
      automatic = false;
      phase = "idle";
      amount = 0;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      returning.forEach((animation) => animation.cancel());
      returning.clear();
      engine.clearBlackHole();
      affected.forEach((entry) => restoreCard(entry, !!soften));
      affected.clear();
      candidates = [];
      scrollRoot = null;
      lastInput = performance.now();
      armIdle();
    }

    function stop(soften) {
      if (soften && active) {
        if (phase === "exiting") return;
        phase = "exiting";
        phaseAt = performance.now();
        exitFrom = amount;
        automatic = false;
        return;
      }
      finish(false);
    }

    function collectVisibleCards(now) {
      const visible = (el) => {
        if (el.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8 && r.left < innerWidth && r.right > 0 &&
          r.top < innerHeight && r.bottom > 0 && getComputedStyle(el).visibility === "visible";
      };
      scrollRoot = [...document.querySelectorAll(".thread-scroll-container")].find(el => visible(el) && el.querySelector(CARD_SELECTOR)) ||
        [...document.querySelectorAll("main")].find(visible);
      scannedAt = now;
      candidates = [];
      if (!scrollRoot) return;
      const bounds = scrollRoot.getBoundingClientRect();
      const pool = [...scrollRoot.querySelectorAll(CARD_SELECTOR)].filter((element) => {
        if (element.closest('[data-codex-composer-root],[contenteditable="true"],form,[role="dialog"],.mirage-deck-drawer')) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 8 && rect.height > 8 && rect.bottom > Math.max(0, bounds.top) &&
          rect.top < Math.min(innerHeight, bounds.bottom) && rect.right > 0 && rect.left < innerWidth;
      });
      const available = new Set(pool);
      candidates = pool.filter((element) => {
        for (let parent = element.parentElement; parent && parent !== scrollRoot; parent = parent.parentElement) {
          if (available.has(parent)) return false;
        }
        return true;
      }).slice(0, 72);
    }

    function tick(now) {
      frame = null;
      if (!active || destroyed) return;
      if (document.hidden) { stop(false); return; }
      if (now - renderedAt < 33) { frame = requestAnimationFrame(tick); return; }
      const dt = Math.min(0.05, renderedAt ? (now - renderedAt) / 1000 : 1 / 30);
      renderedAt = now;
      const reduced = !!(motion && motion.matches);
      const elapsed = (now - startedAt) / 1000;
      const progress = Math.min(1, (now - phaseAt) / (phase === "exiting" ? 720 : 900));
      let wave = progress, direction = 0;
      if (phase === "entering") {
        amount = ease(progress);
        direction = 1;
        if (progress >= 1) phase = "active";
      } else if (phase === "exiting") {
        amount = exitFrom * (1 - ease(progress));
        direction = -1;
        if (progress >= 1) { finish(true); return; }
      } else amount = 1;
      // Hold the exact summon point during expansion, then ease into a slow orbit.
      const driftMul = getPrefs ? Math.max(0, Number(getPrefs().bhDriftSpeed ?? 1.0)) : 1.0;
      const travel = Math.max(0, elapsed - 0.9) * driftMul;
      const drift = reduced || driftMul <= 0.001 ? 0 : ease(travel / 8);
      const orbitPointX = innerWidth * 0.5 + Math.sin(travel * 0.055 + orbitX) * Math.max(0, innerWidth * 0.5 - 90) * 0.84;
      const orbitPointY = innerHeight * 0.5 + Math.sin(travel * 0.041 + orbitY) * Math.max(0, innerHeight * 0.5 - 90) * 0.76;
      const x = originX * innerWidth * (1 - drift) + orbitPointX * drift;
      const y = originY * innerHeight * (1 - drift) + orbitPointY * drift;
      const rippleRadius = direction ? 12 + 198 * (direction > 0 ? wave : 1 - wave) : 0;
      const pulse = reduced ? 0 : direction * Math.sin(Math.PI * wave);
      engine.setBlackHole(x, y, amount, rippleRadius, pulse, reduced ? 0 : elapsed);
      if (now - scannedAt > 400) collectVisibleCards(now);
      const bounds = scrollRoot && scrollRoot.getBoundingClientRect();
      const samples = new Map();
      candidates.forEach((element) => {
        if (!element.isConnected) return;
        const rect = element.getBoundingClientRect();
        const prior = affected.get(element);
        const left = rect.left - (prior ? prior.dx : 0), top = rect.top - (prior ? prior.dy : 0);
        const bottom = top + rect.height, right = left + rect.width;
        if (!bounds || bottom < Math.max(0, bounds.top) || top > Math.min(innerHeight, bounds.bottom)) return;
        const distance = Math.hypot(x - Math.max(left, Math.min(right, x)), y - Math.max(top, Math.min(bottom, y)));
        // Full-viewport gravitational suction field scaled by bhScale & bhLensing.
        const bhScaleMul = getPrefs ? Math.max(0.5, Number(getPrefs().bhScale ?? 1.0)) : 1.0;
        const bhLensMul = getPrefs ? Math.max(0.3, Number(getPrefs().bhLensing ?? 1.0)) : 1.0;
        const reach = Math.max(innerWidth, innerHeight) * 0.92;
        const strength = Math.min(1.25, amount * bhLensMul * (120 * bhScaleMul / (120 * bhScaleMul + distance)) * (1 - ease((distance - reach * 0.65) / (reach * 0.45))));
        const dx = x - (left + rect.width / 2), dy = y - (top + rect.height / 2);
        const length = Math.max(1, Math.hypot(dx, dy));
        samples.set(element, { strength, nx: dx / length, ny: dy / length });
        if (strength > 0.008 && !prior) affected.set(element, captureCard(element));
      });
      affected.forEach((entry, element) => {
        if (!element.isConnected) { restoreCard(entry, false); affected.delete(element); return; }
        const sample = samples.get(element) || { strength: 0, nx: entry.nx, ny: entry.ny };
        entry.nx = sample.nx;
        entry.ny = sample.ny;
        entry.velocity += ((sample.strength - entry.force) * 55 - entry.velocity * 12) * dt;
        entry.force = Math.max(0, Math.min(1.04, entry.force + entry.velocity * dt));
        if (sample.strength < 0.008 && entry.force < 0.004 && Math.abs(entry.velocity) < 0.01) {
          restoreCard(entry, false); affected.delete(element); return;
        }
        const force = entry.force;
        entry.dx = reduced ? 0 : sample.nx * force * 44;
        entry.dy = reduced ? 0 : sample.ny * force * 44;
        // Radial spaghettification + gentle inward compression as cards are pulled toward the horizon.
        const stretch = reduced ? 0 : force * 0.14, compress = reduced ? 0 : force * 0.045;
        const nx = sample.nx, ny = sample.ny, tx = -ny, ty = nx;
        const a = 1 + stretch * tx * tx - compress * nx * nx;
        const b = stretch * tx * ty - compress * nx * ny;
        const d = 1 + stretch * ty * ty - compress * ny * ny;
        const transform = "translate3d(" + entry.dx.toFixed(3) + "px," + entry.dy.toFixed(3) + "px,0) matrix(" + a.toFixed(5) + "," + b.toFixed(5) + "," + b.toFixed(5) + "," + d.toFixed(5) + ",0,0)";
        writeCard(entry, "transition", "none");
        writeCard(entry, "transform", transform + (entry.base.transform === "none" ? "" : " " + entry.base.transform));
        writeCard(entry, "opacity", String((parseFloat(entry.base.opacity) || 0) * (1 - force * (reduced ? 0.12 : 0.36))));
        writeCard(entry, "filter", (entry.base.filter === "none" ? "" : entry.base.filter + " ") + "blur(" + (force * (reduced ? 0 : 1.35)).toFixed(3) + "px)");
      });
      frame = requestAnimationFrame(tick);
    }

    function start(fromIdle, clientX, clientY) {
      if (destroyed || active || document.hidden || engine.rainbowEgg || !engine._gl) return;
      returning.forEach((animation) => animation.cancel());
      returning.clear();
      clearTimeout(idle);
      idle = null;
      active = true;
      automatic = !!fromIdle;
      startedAt = performance.now();
      phase = "entering";
      phaseAt = startedAt;
      amount = 0;
      renderedAt = 0;
      scannedAt = -Infinity;
      const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
      const marginX = Math.min(90, w * 0.2), marginY = Math.min(90, h * 0.2);
      originX = fromIdle ? (marginX + Math.random() * (w - marginX * 2)) / w : clientX / w;
      originY = fromIdle ? (marginY + Math.random() * (h - marginY * 2)) / h : clientY / h;
      orbitX = Math.random() * Math.PI * 2;
      orbitY = Math.random() * Math.PI * 2;
      engine.setBlackHole(originX * w, originY * h, 0, 0, 0, 0);
      frame = requestAnimationFrame(tick);
    }

    function onInput(event) {
      lastInput = performance.now();
      if ((event.type === "keydown" || event.type === "keyup") && event.key === "Escape" && active) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stop(true);
        return;
      }
      if (event.type === "keyup") return;
      if (active && automatic && (event.type !== "pointerdown" || event.button !== 2)) stop(true);
      else if (idle === null && !active) armIdle();
    }

    function onContextMenu(event) {
      if (event.button !== 2 || engine.cinemaActive) return;
      const now = performance.now();
      lastInput = now;
      if (now - lastContext < 420) {
        event.preventDefault();
        event.stopImmediatePropagation();
        lastContext = -Infinity;
        if (phase === "exiting") { finish(false); start(false, event.clientX, event.clientY); }
        else if (active) stop(true);
        else start(false, event.clientX, event.clientY);
      } else lastContext = now;
    }

    function onVisibility() {
      if (document.hidden) stop(false);
      else { lastInput = performance.now(); armIdle(); }
    }

    ["pointermove", "pointerdown", "wheel", "touchstart"].forEach((type) => document.addEventListener(type, onInput, { capture: true, passive: true }));
    // The shell may consume Esc before the document capture phase.
    global.addEventListener("keydown", onInput, true);
    global.addEventListener("keyup", onInput, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("visibilitychange", onVisibility);
    armIdle();

    return {
      pauseForCinema() { clearTimeout(idle); idle=null; if(active)finish(false); },
      onTaskChange() {
        lastInput = performance.now();
        if (active && (automatic || engine.rainbowEgg)) stop(true);
        else armIdle();
      },
      isActive() { return active && phase !== "exiting"; },
      toggleCenter() {
        if (phase === "exiting") { finish(false); start(false, innerWidth * 0.58, innerHeight * 0.46); }
        else if (active) stop(true);
        else start(false, innerWidth * 0.58, innerHeight * 0.46);
        return active && phase !== "exiting";
      },
      destroy() {
        destroyed = true;
        stop(false);
        global.removeEventListener("keydown", onInput, true);
        global.removeEventListener("keyup", onInput, true);
        ["pointermove", "pointerdown", "wheel", "touchstart"].forEach((type) => document.removeEventListener(type, onInput, true));
        document.removeEventListener("contextmenu", onContextMenu, true);
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }

  /* ---------- 周期性三体运动（Chenciner–Montgomery / Moore Figure-8 编舞解） ---------- */

  function createThreeBodyFigure8(engine, getPrefs, isStandalone, starCanvas) {
    const N = 720;
    const T_PERIOD = 6.32591398;
    const W = 260;
    const H = 156;
    const CX = W * 0.5;
    const CY = H * 0.5;
    const DPR = Math.min(2, global.devicePixelRatio || 1);

    // Standard OpenAI mark, Simple Icons 13.21.0 (CC0), unchanged SVG geometry.
    const logoData = "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";
    const logo = new Path2D(logoData);
    // Existing ANS / DSAI source emblem: preserve its broken ring and orbit geometry.
    const instituteParts = [{"d":"M 216.45 377.74 A 128 128 0 1 1 295.55 377.74","fill":false,"width":2.2,"rotate":false},{"d":"M 150.63 326.9 A 128.4 128.4 0 1 1 378.04 220.85 A 127 127 0 1 0 150.63 326.9 Z","fill":true,"width":0.0,"rotate":false},{"d":"M 271.47 108.81 A 148 148 0 0 1 384.17 182","fill":false,"width":2.2,"rotate":false},{"d":"M305.99 125.77 L312.08 109.89","fill":false,"width":2.35,"rotate":false},{"d":"M331.98 139.01 L341.24 124.75","fill":false,"width":2.35,"rotate":false},{"d":"M354.64 157.36 L366.66 145.34","fill":false,"width":2.35,"rotate":false},{"d":"M372.99 180.02 L387.25 170.76","fill":false,"width":2.35,"rotate":false},{"d":"M 158 216.16 A 196 46 0 0 1 354 216.16","fill":false,"width":1.65,"rotate":true},{"d":"M 398.17 223.73 A 198.2 47.6 0 1 1 113.03 223.73 L 116.5 224.7 A 194.2 44.2 0 1 0 395.9 224.7 Z","fill":true,"width":0.0,"rotate":true},{"d":"M 256 74 L 258.1 236 Q 258.4 253.6 276 253.9 L 438 256 L 276 258.1 Q 258.4 258.4 258.1 276 L 256 438 L 253.9 276 Q 253.6 258.4 236 258.1 L 74 256 L 236 253.9 Q 253.6 253.6 253.9 236 Z","fill":true,"width":0.0,"rotate":false},{"d":"M373.01 256 A7.5 7.5 0 1 1 358.01 256 A7.5 7.5 0 1 1 373.01 256Z","fill":true,"width":0,"rotate":false}].map(p=>({...p,path:new Path2D(p.d)}));
    const instituteMask=new Path2D();
    for(const p of instituteParts) if(p.fill) {
      const matrix=new DOMMatrix().translate(12,12).scale(.0625).rotate(p.rotate?-21:0).translate(-256,-256);
      instituteMask.addPath(p.path,matrix);
    }
    let activeLogo=logo;
    // Retain the open orbit and the fine calibration marks as single strokes.
    const instituteLines = new Path2D();
    for (const p of instituteParts) if (!p.fill) {
      const matrix=new DOMMatrix().translate(12,12).scale(.0625).rotate(p.rotate?-21:0).translate(-256,-256);
      instituteLines.addPath(p.path,matrix);
    }

    const outline = document.createElementNS("http://www.w3.org/2000/svg", "path");
    outline.setAttribute("d", logoData);
    const length = outline.getTotalLength();
    const lutX = new Float32Array(N), lutY = new Float32Array(N);
    for(let i=0;i<N;i++) {const p=outline.getPointAtLength(length*i/N);lutX[i]=CX+(p.x-12)*4;lutY[i]=CY+(p.y-12)*4;}

    const layer = document.createElement("div");
    layer.id = "mirage-threebody-layer";
    layer.setAttribute("aria-hidden", "true");

    const stageEl = document.createElement("div");
    stageEl.className = "mirage-threebody-stage";

    const tbCanvas = document.createElement("canvas");
    tbCanvas.id = "mirage-threebody-canvas";
    tbCanvas.width = Math.round(W * DPR);
    tbCanvas.height = Math.round(H * DPR);
    tbCanvas.setAttribute("aria-hidden", "true");

    const captionEl = document.createElement("div");
    captionEl.className = "mirage-threebody-boot-caption";
    captionEl.innerHTML = '<span class="mirage-boot-cn">自然科学院 · 深空架构研究所</span><span class="mirage-boot-en">ANS · DSAI</span>';

    stageEl.append(tbCanvas, captionEl);
    layer.appendChild(stageEl);
    document.body.appendChild(layer);

    const ctx = tbCanvas.getContext("2d", { alpha: true });
    if (ctx) ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    // Offscreen cached track + 3 glow sprites (rebuilt only on palette change)
    const trackCanvas = document.createElement("canvas");
    trackCanvas.width = Math.round(W * DPR);
    trackCanvas.height = Math.round(H * DPR);
    const trackCtx = trackCanvas.getContext("2d");
    const reliefCanvas = document.createElement("canvas");
    reliefCanvas.width = trackCanvas.width;
    reliefCanvas.height = trackCanvas.height;
    const reliefCtx = reliefCanvas.getContext("2d");

    const SPRITE_SZ = 28;
    const bodySprites = [0, 1, 2].map(() => {
      const c = document.createElement("canvas");
      c.width = Math.round(SPRITE_SZ * DPR);
      c.height = Math.round(SPRITE_SZ * DPR);
      return c;
    });
    let bodyColors = ["125, 211, 252", "236, 244, 255", "167, 139, 250"];
    let paletteKey = "";
    let assemblyStart = engine.motionClock, assemblyMs=1400;
    const prior=tbCanvas.cloneNode(false);
    const priorCtx=prior.getContext("2d");
    let ghostBadge=false;
    let visualClock = 0;

    // Cache only the lit cuts and their reflections. The open faces show the sky.
    function carveBadge(omni, rgb) {
      const c = reliefCtx;
      c.setTransform(DPR,0,0,DPR,0,0);
      c.clearRect(0,0,W,H);
      c.save();
      c.translate(CX-48,CY-48);
      c.scale(4,4);
      c.lineJoin="round";
      c.lineCap="round";
      const tint = a => "rgba("+rgb+","+a+")";
      const edge = c.createLinearGradient(3,0,20,24);
      edge.addColorStop(0,tint(.55));
      edge.addColorStop(.19,"rgba(238,251,255,.98)");
      edge.addColorStop(.39,tint(.49));
      edge.addColorStop(.56,tint(.84));
      edge.addColorStop(.72,"rgba(226,246,255,.94)");
      edge.addColorStop(1,tint(.36));
      const trace = (g, width, color) => {
        g.lineWidth=width;
        g.strokeStyle=color;
        g.stroke(activeLogo);
        if (omni) g.stroke(instituteLines);
      };
      // The rear edge stays fixed as the front surface tilts with the pointer.
      const back=trackCtx;
      back.save();
      back.translate(CX-47.4,CY-46.95);
      back.scale(4,4);
      back.lineJoin="round";
      back.lineCap="round";
      back.shadowColor=tint(.68);
      back.shadowBlur=4*DPR;
      trace(back,omni ? .16 : .21,tint(.26));
      back.restore();
      c.shadowColor=tint(.76);
      c.shadowBlur=2.6*DPR;
      trace(c,omni ? .18 : .245,edge);
      c.shadowBlur=0;
      if (omni) {
        // Keep the single orbiting star legible at sidebar size.
        c.fillStyle="rgba(240,249,255,.94)";
        c.beginPath();c.arc(18.84,12,.46,0,Math.PI*2);c.fill();
      } else {
        c.save();
        c.clip(activeLogo);
        trace(c,.66,tint(.13));
        c.restore();
      }
      c.restore();
    }

    function setPalette(body, astraStyle) {
      const key = (body || "omni") + ":" + (astraStyle || "m31");
      if (key === paletteKey) return;
      const skipIntro = !paletteKey && getPrefs().bootIntro === false;
      assemblyMs=paletteKey.startsWith("astra:") && body==="astra"?800:1400;
      ghostBadge=!!(paletteKey && priorCtx && ctx && !engine.reducedMotion && !document.hidden);
      if(ghostBadge){
        priorCtx.clearRect(0,0,prior.width,prior.height);
        priorCtx.drawImage(tbCanvas,0,0);
      }
      paletteKey = key;
      assemblyStart = engine.motionClock - (skipIntro ? assemblyMs : 0);
      const omni = body === "omni";
      activeLogo=omni?instituteMask:logo;
      const astra = body === "astra";
      const color = body === "sun" ? "251, 191, 36" : body === "terra" ? "125, 211, 252" : "203, 213, 225";
      bodyColors = omni ? Array(3).fill("255, 255, 255") : astra ?
        (astraStyle === "rainbow" ? ["244, 190, 255", "180, 230, 255", "255, 225, 180"] :
         Array(3).fill(astraStyle === "crown" ? "134, 201, 255" : astraStyle === "cluster" ? "236, 246, 255" : "232, 121, 249")) : Array(3).fill(color);
      if (trackCtx) {
        const c=trackCtx,rgb=bodyColors[0];
        c.setTransform(DPR,0,0,DPR,0,0);c.clearRect(0,0,W,H);
        const halo=c.createRadialGradient(CX,CY,0,CX,CY,78);
        halo.addColorStop(0,omni?"rgba(209,231,255,.036)":"rgba("+rgb+",.07)");
        halo.addColorStop(.55,"rgba("+rgb+","+(omni?".012":".028")+")");halo.addColorStop(1,"rgba("+rgb+",0)");
        c.fillStyle=halo;c.fillRect(0,0,W,H);
        if(body==="terra"||astra){
          const mist=c.createRadialGradient(CX-14,CY+12,0,CX,CY,61);
          mist.addColorStop(0,body==="terra"?"rgba(80,240,220,.04)":"rgba("+bodyColors[1]+",.042)");mist.addColorStop(1,"transparent");c.fillStyle=mist;c.fillRect(0,0,W,H);
        }
        if(astra){c.fillStyle="rgba("+rgb+",.4)";for(let i=0;i<28;i++){const a=i*2.39996,r=24+Math.sqrt(i/28)*38;c.fillRect(CX+Math.cos(a)*r,CY+Math.sin(a)*r,.7,.7);}}
      }
      if (reliefCtx && trackCtx) carveBadge(omni, bodyColors[0]);
      for (let k = 0; k < 3; k++) {
        const sc = bodySprites[k].getContext("2d");
        if (!sc) continue;
        sc.setTransform(DPR, 0, 0, DPR, 0, 0);
        sc.clearRect(0, 0, SPRITE_SZ, SPRITE_SZ);
        const half = SPRITE_SZ * .5, rgb = bodyColors[k];
        if (omni) {
          sc.fillStyle = "#fff"; sc.beginPath();
          sc.moveTo(half,half-3);sc.lineTo(half+2,half);sc.lineTo(half,half+3);sc.lineTo(half-2,half);sc.closePath();sc.fill();
        } else if (astra) {
          const fog=sc.createRadialGradient(half,half,1,half,half,11);
          fog.addColorStop(0,"rgba("+rgb+",.12)");fog.addColorStop(1,"rgba("+rgb+",0)");
          sc.fillStyle=fog;sc.fillRect(0,0,SPRITE_SZ,SPRITE_SZ);
          for(let j=0;j<12;j++) {
            const a=j*2.39996+k*.7,r=2+Math.sqrt(j/11)*7;
            sc.fillStyle=j%3 ? "rgb("+rgb+")" : "#fff";
            sc.fillRect(half+Math.cos(a)*r,half+Math.sin(a)*r*.65,.75,.75);
          }
        } else {
          const halo=sc.createRadialGradient(half,half,3,half,half,11);
          halo.addColorStop(0,"rgba("+rgb+",.24)");halo.addColorStop(1,"rgba("+rgb+",0)");
          sc.fillStyle=halo;sc.fillRect(0,0,SPRITE_SZ,SPRITE_SZ);
          const sphere=sc.createRadialGradient(half-1.4,half-1.6,.2,half,half,4);
          sphere.addColorStop(0,"#fff");sphere.addColorStop(.35,"rgb("+rgb+")");sphere.addColorStop(1,"#141822");
          sc.fillStyle=sphere;sc.beginPath();sc.arc(half,half,4,0,Math.PI*2);sc.fill();
          if(body==="luna") {sc.fillStyle="rgba(5,7,14,.85)";sc.beginPath();sc.ellipse(half+1.7,half,2.3,3.9,0,0,Math.PI*2);sc.fill();}
          if(body==="terra") {sc.strokeStyle="rgba(180,235,255,.7)";sc.lineWidth=.6;sc.beginPath();sc.arc(half,half,4.5,0,Math.PI*2);sc.stroke();}
        }
      }
    }

    const layoutState = {
      hasSidebar: false,
      sbRight: 0,
      dockX: 144,
      dockY: 640,
      dockScale: 0.56,
      targetOpacity: 0,
      blankH: 0
    };

    let sidebarBounds = null;
    const refraction = {target:0,weight:0,x:0,y:0,tx:0,ty:0};
    function onBadgePointer(e) {
      if(e.pointerType==="touch" || document.hidden)return;
      const dx=e.clientX-layoutState.dockX,dy=e.clientY-layoutState.dockY;
      const inSidebar=sidebarBounds && e.clientX>=sidebarBounds.left && e.clientX<=sidebarBounds.right && e.clientY>=sidebarBounds.top && e.clientY<=sidebarBounds.bottom;
      const proximity=clamp(1-Math.hypot(dx,dy)/180,0,1);
      refraction.target=layoutState.targetOpacity>.004 ? (inSidebar?1:proximity) : 0;
      if (refraction.target > 0) {
        refraction.tx=clamp(dx/120,-1,1);
        refraction.ty=clamp(dy/120,-1,1);
      }
      if(engine.reducedMotion){refraction.weight=refraction.target;refraction.x=refraction.tx;refraction.y=refraction.ty;}
      if(refraction.target>0||refraction.weight>.001)wake();
    }
    function releaseBadgePointer(){
      refraction.target=0;
      if (engine.reducedMotion) { refraction.weight=0; wake(); }
    }
    let observedSidebar = null;
    const sbContentObserver = new MutationObserver(() => syncLayout());
    const sbResizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => syncLayout()) : null;

    function syncLayout() {
      const p = getPrefs();
      const allowed = p.threeBody !== false && !engine.atlasMode;
      let sb = null;
      let blankTop = 0, blankBottom = 0, blankH = 0;
      let sbRect = null;

      if (isStandalone) {
        sb = document.querySelector(".mx-sidebar");
        if (sb) {
          sbRect = sb.getBoundingClientRect();
          const list = sb.querySelector(".mx-thread-list");
          const foot = sb.querySelector(".mx-sidebar-foot");
          if (sbRect.width >= 150 && list && foot) {
            if (list.scrollHeight <= list.clientHeight + 8) {
              const lr = list.getBoundingClientRect();
              const fr = foot.getBoundingClientRect();
              blankTop = lr.bottom + 14;
              blankBottom = fr.top - 14;
              blankH = blankBottom - blankTop;
            }
          }
        }
      } else {
        sb = [...document.querySelectorAll(SIDEBAR_SELECTOR)].find(el => {
          const r = el.getBoundingClientRect();
          return r.width >= 150 && r.width < Math.min(440,innerWidth*.48) && r.height > 200 &&
            r.right > 0 && r.left >= -1 && !el.closest('[hidden],[inert],[aria-hidden="true"]');
        });
        if (sb) {
          sbRect = sb.getBoundingClientRect();
          if (sbRect.width >= 150) {
            const scroller = sb.querySelector("[data-app-action-sidebar-scroll]") || [...sb.querySelectorAll("*")].find((el) => {
              const cs = getComputedStyle(el);
              return /(auto|scroll)/.test(cs.overflowY) && el.clientHeight > 60;
            });
            if (scroller && scroller.scrollHeight <= scroller.clientHeight + 8) {
              const sr = scroller.getBoundingClientRect();
              let lastBottom = sr.top;
              const items = scroller.querySelectorAll("a, button, li, [role='button'], [role='listitem'], [data-app-action-sidebar-thread-row]");
              for (let i = 0; i < items.length; i++) {
                const r = items[i].getBoundingClientRect();
                if (r.height > 10 && r.bottom <= sr.bottom + 4 && r.bottom > lastBottom) {
                  lastBottom = r.bottom;
                }
              }
              blankTop = lastBottom + 16;
              blankBottom = sr.bottom - 18;
              blankH = blankBottom - blankTop;
            }
          }
        }
      }

      if (sbResizeObserver && sb !== observedSidebar) {
        sbResizeObserver.disconnect();
        sbContentObserver.disconnect();
        observedSidebar = sb;
        if(sb)sbContentObserver.observe(sb,{childList:true,subtree:true});
        if (sb) sbResizeObserver.observe(sb);
      }

      sidebarBounds = sbRect ? {left:sbRect.left,right:sbRect.right,top:sbRect.top,bottom:sbRect.bottom} : null;
      layoutState.hasSidebar = !!(sbRect && sbRect.width >= 150);
      layoutState.sbRight = sbRect ? sbRect.right : 0;
      layoutState.blankH = Math.max(0, blankH);
      if (layoutState.hasSidebar && blankH > 0) {
        layoutState.dockX = sbRect.left + sbRect.width * 0.5;
        layoutState.dockY = blankBottom - Math.min(84, blankH * 0.48);
        layoutState.dockScale = clamp((sbRect.width - 32) / W, 0.94, 1.0);
      }
      layoutState.targetOpacity = allowed ? 0.60 * clamp((blankH - 130) / 60, 0, 1) : 0;
      if (!booting && (layoutState.targetOpacity > 0.004 || currentOpacity > 0.004)) wake();
    }

    const p0 = getPrefs();
    setPalette(p0.body, p0.astraStyle);

    let phase = 0;
    let currentOpacity = 0;
    let rafId = null;
    let sleeping = false;
    let lastTickAt = performance.now();
    let lastFrameMs = 0;
    let avgFrameMs = 0;
    let booting = false;
    let bootStartAt = 0;
    let bootAnim = null;

    document.addEventListener("pointermove",onBadgePointer,{passive:true});
    document.addEventListener("pointerleave",releaseBadgePointer,{passive:true});
    global.addEventListener("blur",releaseBadgePointer);
    document.addEventListener("visibilitychange",releaseBadgePointer);
    syncLayout();

    currentOpacity = layoutState.targetOpacity;

    function drawOrbits() {
      if(!ctx)return;
      const elapsed=visualClock-assemblyStart;
      const progress=engine.reducedMotion || getPrefs().motionSpeed===0 ? 1 : clamp(elapsed/assemblyMs,0,1);
      ctx.clearRect(0,0,W,H);
      if(ghostBadge && progress<.42){
        ctx.globalAlpha=(1-progress/.42)**2;
        ctx.drawImage(prior,0,0,W,H);
      }
      ctx.globalAlpha=progress<1?(ghostBadge?progress*progress*(3-2*progress):.12+.88*progress):(.95+.025*Math.sin(visualClock*.00065));
      ctx.drawImage(trackCanvas,0,0,W,H);
      const shift=engine.reducedMotion ? 0 : refraction.weight*.72;
      ctx.drawImage(reliefCanvas,shift*refraction.x,shift*refraction.y,W,H);
      ctx.globalAlpha=1;
      if(progress<1){
        for(let k=0;k<3;k++){
          const a=k*Math.PI*2/3+progress*5,idx=Math.floor((progress+k/3)%1*N);
          const blend=1-Math.pow(1-progress,3);
          const x=(CX+Math.cos(a)*72)*(1-blend)+lutX[idx]*blend;
          const y=(CY+Math.sin(a)*56)*(1-blend)+lutY[idx]*blend;
          ctx.globalAlpha=Math.min(1,(1-progress)*6);
          ctx.drawImage(bodySprites[k],x-14,y-14,28,28);
          ctx.save();ctx.translate(CX-48,CY-48);ctx.scale(4,4);ctx.lineWidth=.28;
          ctx.strokeStyle="rgba("+bodyColors[k]+",.8)";ctx.setLineDash([length*progress/3,length]);ctx.lineDashOffset=-length*k/3;ctx.stroke(activeLogo);ctx.restore();
        }
      }else{
        const w=refraction.weight;
        ctx.save();ctx.translate(CX-48+shift*refraction.x,CY-48+shift*refraction.y);ctx.scale(4,4);
        // Nine-second cycle: one broad slow pass, with a quiet interval.
        const cycle=(visualClock%9000)/9000;
        const pass=clamp(cycle/.68,0,1);
        const sx=-12+48*(pass*pass*(3-2*pass));
        const gx=refraction.x,gy=refraction.y;
        const mag=Math.max(.2,Math.hypot(gx,gy));
        const nx=gx/mag,ny=gy/mag;
        ctx.lineJoin="round";
        if(!engine.reducedMotion&&w<.999){
          const sweep=ctx.createLinearGradient(sx-5,0,sx+5,10);
          sweep.addColorStop(0,"transparent");sweep.addColorStop(.5,"rgba(245,250,255,"+(.65*(1-w))+")");sweep.addColorStop(1,"transparent");
          ctx.strokeStyle=sweep;ctx.lineWidth=.27;ctx.stroke(activeLogo);
          if(activeLogo===instituteMask)ctx.stroke(instituteLines);
        }
        if(w>.001){
          const rim=ctx.createLinearGradient(12-nx*14,12-ny*14,12+nx*14,12+ny*14);
          rim.addColorStop(0,"transparent");rim.addColorStop(.52,"transparent");rim.addColorStop(1,"rgba(240,248,255,"+(.50*w)+")");
          ctx.strokeStyle=rim;ctx.lineWidth=.3;ctx.stroke(activeLogo);
          if(activeLogo===instituteMask)ctx.stroke(instituteLines);
        }
        ctx.restore();
      }

      ctx.globalAlpha=1;
    }

    function applyTransform(cx, cy, scale, opacity) {
      const tiltX=refraction.weight*refraction.y*7;
      const tiltY=refraction.weight*refraction.x*7;
      stageEl.style.transform = `translate3d(${(cx - W * 0.5).toFixed(1)}px, ${(cy - H * 0.5).toFixed(1)}px, 0) perspective(540px) rotateX(${(-tiltX).toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      stageEl.style.opacity = opacity.toFixed(3);
    }

    function easeInOutQuint(t) {
      return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
    }

    function stepFrame(now) {
      rafId = null;
      const p = getPrefs();
      const speed = p.motionSpeed ?? 1;
      if (document.hidden || engine.sleeping || engine.motionHeld || !engine._running || p.threeBody === false || engine.atlasMode) {
        if (p.threeBody === false || engine.atlasMode) {
          currentOpacity = 0;
          stageEl.style.opacity = "0";
          captionEl.style.opacity = "0";
        }
        sleeping = true;
        return;
      }

      // Only the short assembly and interactive refraction need full-rate redraws.
      if (engine.motionClock-assemblyStart > assemblyMs && !refraction.target && refraction.weight < .001 &&
          currentOpacity === layoutState.targetOpacity && now-lastTickAt < 32) {
        rafId = requestAnimationFrame(stepFrame);
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - lastTickAt) * 0.001));
      lastTickAt = now;

      const tDraw0 = performance.now();
      visualClock=engine.motionClock;
      const refractEase=speed===0 ? 1 : 1-Math.exp(-14*dt);
      refraction.weight+=(refraction.target-refraction.weight)*refractEase;
      refraction.x+=(refraction.tx-refraction.x)*refractEase;
      refraction.y+=(refraction.ty-refraction.y)*refractEase;
      const target=layoutState.targetOpacity;
      currentOpacity+=(target-currentOpacity)*(speed===0 ? 1 : 1-Math.exp(-8.5*dt));
      if(Math.abs(target-currentOpacity)<.004)currentOpacity=target;
      if(currentOpacity<.004){stageEl.style.opacity="0";sleeping=true;return;}
      drawOrbits();
      applyTransform(layoutState.dockX,layoutState.dockY,layoutState.dockScale,currentOpacity);

      lastFrameMs = performance.now() - tDraw0;
      avgFrameMs = avgFrameMs ? (avgFrameMs * 0.85 + lastFrameMs * 0.15) : lastFrameMs;

      if (engine.reducedMotion || speed === 0) {
        sleeping = true;
        return;
      }
      sleeping = false;
      rafId = requestAnimationFrame(stepFrame);
    }

    function wake() {
      const p = getPrefs();
      if (p.threeBody === false || engine.atlasMode || document.hidden || engine.sleeping || engine.motionHeld || !engine._running) return;
      if (!booting && layoutState.targetOpacity < 0.004 && currentOpacity < 0.004) return;
      if (engine.reducedMotion) {
        currentOpacity = layoutState.targetOpacity;
        drawOrbits();
        applyTransform(layoutState.dockX, layoutState.dockY, layoutState.dockScale, currentOpacity);
        sleeping = true;
        return;
      }
      if (rafId === null) {
        lastTickAt = performance.now();
        sleeping = false;
        rafId = requestAnimationFrame(stepFrame);
      }
    }

    if (engine.reducedMotion) {
      if (layoutState.targetOpacity > 0.01) {
        currentOpacity = layoutState.targetOpacity;
        drawOrbits();
        applyTransform(layoutState.dockX, layoutState.dockY, layoutState.dockScale, currentOpacity);
      } else {
        stageEl.style.opacity = "0";
      }
      sleeping = true;
    } else {
      wake();
    }

    return {
      wake,
      pause() {
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = null;
        sleeping = true;
      },
      syncLayout,
      setPalette,
      setEnabled(on) {
        syncLayout();
        if (on) wake();
        else {
          if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
          booting = false;
          layer.classList.remove("is-booting");
          currentOpacity = 0;
          stageEl.style.opacity = "0";
          captionEl.style.opacity = "0";
          sleeping = true;
        }
      },
      getTelemetry() {
        return {
          enabled: getPrefs().threeBody !== false,
          booting: engine.motionClock-assemblyStart<assemblyMs,
          settled: engine.motionClock-assemblyStart>=assemblyMs,
          palette: paletteKey,
          refraction: {active:refraction.target>0,weight:Number(refraction.weight.toFixed(3)),x:Number(refraction.x.toFixed(2)),y:Number(refraction.y.toFixed(2)),sweepPeriodMs:9000,tiltX:Number((refraction.weight*refraction.y*7).toFixed(2)),tiltY:Number((refraction.weight*refraction.x*7).toFixed(2))},
          sleeping: document.hidden || sleeping,
          opacity: Number(currentOpacity.toFixed(3)),
          blankH: Math.round(layoutState.blankH),
          lastFrameMs: Number(lastFrameMs.toFixed(3)),
          avgFrameMs: Number(avgFrameMs.toFixed(3))
        };
      },
      destroy() {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        if (sbResizeObserver) sbResizeObserver.disconnect();
        sbContentObserver.disconnect();
        document.removeEventListener("pointermove",onBadgePointer);
        document.removeEventListener("pointerleave",releaseBadgePointer);
        global.removeEventListener("blur",releaseBadgePointer);
        document.removeEventListener("visibilitychange",releaseBadgePointer);
        if (bootAnim) { try { bootAnim.cancel(); } catch (_) {} bootAnim = null; }
        layer.remove();
      }
    };
  }

  /* ---------------------------- 挂载 ---------------------------- */

  let state = null;

  function mount(options) {
    if (state) return state;
    if (!document.body || !global.MirageAstrophysics) return null;

    const docEl = document.documentElement;
    docEl.classList.add("mirage-v18");
    const isStandalone = !!document.querySelector(".mx-shell");
    if (!isStandalone) docEl.classList.add("mirage-host-skin");
    let hostGuard = null;
    if (!isStandalone && typeof MutationObserver === "function") {
      hostGuard = new MutationObserver(() => {
        if (!docEl.classList.contains("mirage-v18")) docEl.classList.add("mirage-v18");
        if (!docEl.classList.contains("mirage-host-skin")) docEl.classList.add("mirage-host-skin");
      });
      hostGuard.observe(docEl, { attributes: true, attributeFilter: ["class"] });
    }

    const prefs = loadPrefs();
    if (global.MIRAGE_BODY) prefs.body = global.MIRAGE_BODY;
    const profiles = global.MirageAstrophysics.CELESTIAL_PROFILES;

    /* ---------- 图层 ---------- */
    const wallpaper = document.createElement("div");
    wallpaper.id = "mirage-wallpaper-layer";
    wallpaper.setAttribute("aria-hidden", "true");

    const canvas = document.createElement("canvas");
    canvas.id = "mirage-astrophysics-canvas";
    canvas.setAttribute("aria-hidden", "true");

    function layerEl(cls, id) {
      const d = document.createElement("div");
      d.className = cls;
      if (id) d.id = id;
      d.setAttribute("aria-hidden", "true");
      return d;
    }
    const pane = layerEl("mirage-optical-pane", "mirage-optical-pane");
    const specular = layerEl("mirage-specular", "mirage-specular");
    const grain = layerEl("mirage-subpixel-grain", "mirage-subpixel-grain");
    const vignette = layerEl("mirage-vignette", "mirage-vignette");
    const edge = layerEl("mirage-glass-edge", "mirage-glass-edge");
    const reeded = layerEl("mirage-reeded-sweep", "mirage-reeded-sweep");

    const layers = [wallpaper, canvas, pane, specular, grain, vignette, edge, reeded];
    for (let i = layers.length - 1; i >= 0; i--) {
      document.body.insertBefore(layers[i], document.body.firstChild);
    }
    const ansBadge = document.createElement("div");
    ansBadge.className = "mirage-ans-watermark";
    ansBadge.setAttribute("aria-hidden", "true");
    ansBadge.innerHTML = ansEmblemSvg(15) + '<span>自然科学院 · 深空架构研究所</span><span style="opacity:.55">·</span><span>ANS · DSAI</span>';
    document.body.appendChild(ansBadge);
    const layoutProps=["--mx-caption-height","--mx-safe-top","--mx-caption-right"];
    const layoutOriginal=new Map(layoutProps.map(k=>[k,{value:docEl.style.getPropertyValue(k),priority:docEl.style.getPropertyPriority(k)}]));
    const sidebarOriginal=new Map();
    function syncHostLayout() {
      if(isStandalone)return;
      const caption=global.navigator.windowControlsOverlay;
      const area=caption?.visible?caption.getTitlebarAreaRect():null;
      const titlebars=[...document.querySelectorAll("[data-app-shell-titlebar]")].filter(e=>getComputedStyle(e).visibility==="visible");
      const captionHeight=area?.height||36;
      const bottom=Math.max(captionHeight,...titlebars.map(e=>e.getBoundingClientRect().bottom));
      docEl.style.setProperty("--mx-caption-height",captionHeight+"px");
      docEl.style.setProperty("--mx-safe-top",Math.min(bottom,innerHeight*0.3)+"px");
      docEl.style.setProperty("--mx-caption-right",Math.max(22,area?innerWidth-area.right+12:22)+"px");
      document.querySelectorAll(SIDEBAR_SELECTOR).forEach(e=>{
        if(!sidebarOriginal.has(e))sidebarOriginal.set(e,e.getAttribute("data-mirage-sidebar-glass"));
        const r=e.getBoundingClientRect();
        const isSidebar=r.width>80&&r.width<Math.min(440,innerWidth*0.48)&&r.height>200;
        if(e.getAttribute("data-mirage-sidebar-glass")!==String(isSidebar)) e.setAttribute("data-mirage-sidebar-glass",String(isSidebar));
      });
    }
    const captionOverlay=global.navigator.windowControlsOverlay;
    captionOverlay?.addEventListener("geometrychange",syncHostLayout);
    syncHostLayout();

    const engineOpts = Object.assign({}, (options || {}).engine);
    if (global.MIRAGE_FREEZE !== undefined && !isNaN(Number(global.MIRAGE_FREEZE))) {
      engineOpts.freezeTime = Number(global.MIRAGE_FREEZE);
    }
    const engine = new global.MirageAstrophysics.MirageAstrophysicsEngine(canvas, engineOpts);
    global.__mirageEngine = engine;
    engine.setCelestialBody(prefs.body);
    engine.setQuality(prefs.quality);
    engine.opticsEnabled = prefs.optics !== false;
    if (engine.setVisualTuning) engine.setVisualTuning({ bloom: prefs.bloom, motionSpeed: prefs.motionSpeed, pointScale: prefs.pointScale, dprScale: prefs.dprScale });
    if (engine.setAstraStyle) engine.setAstraStyle(prefs.astraStyle || "m31");
    if (engine.setSatelliteCount) engine.setSatelliteCount(prefs.satelliteCount || null);
    if (engine.setBlackHoleParams) engine.setBlackHoleParams({ scale: prefs.bhScale, lensing: prefs.bhLensing, diskGlow: prefs.bhDiskGlow, driftSpeed: prefs.bhDriftSpeed });
    engine.start();

    const threeBody = createThreeBodyFigure8(engine, () => prefs, isStandalone, canvas);
    const onVisibilityThreeBody = () => { if (!document.hidden) { syncHostControls(); threeBody.syncLayout(); threeBody.wake(); } };
    document.addEventListener("visibilitychange", onVisibilityThreeBody);

    if (!engine._gl) {
      const toast = document.createElement("div");
      toast.className = "mirage-atlas-hud is-open";
      toast.style.pointerEvents = "none";
      toast.textContent = "当前环境暂不支持 WebGL，已自动切换至 2D 粒子兜底渲染。";
      document.body.appendChild(toast);
      setTimeout(() => { toast.classList.remove("is-open"); setTimeout(() => toast.remove(), 400); }, 3800);
    }

    WallpaperStore.load().then((rec) => applyWallpaper(wallpaper, rec)).catch(() => {});

    /* ---------- 顶部控制条 ---------- */
    const bar = document.createElement("nav");
    bar.className = "mirage-observatory-bar";
    bar.setAttribute("aria-label", "Mirage 观测台");

    const modelTrigger = document.createElement("button");
    modelTrigger.type = "button";
    modelTrigger.className = "mirage-pill-btn";
    modelTrigger.setAttribute("data-mirage-owned-control", "drawer");
    modelTrigger.setAttribute("aria-haspopup", "dialog");
    modelTrigger.setAttribute("aria-expanded", "false");
    modelTrigger.setAttribute("aria-controls", "mirage-deck-drawer");
    modelTrigger.title = "3D 坐标系选星台 (Alt+M)";

    const nativeModelTrigger = document.createElement("button");
    nativeModelTrigger.type = "button";
    nativeModelTrigger.className = "mirage-pill-btn mirage-segment-native";
    nativeModelTrigger.setAttribute("data-mirage-owned-control", "native-model");
    nativeModelTrigger.setAttribute("aria-haspopup", "menu");
    nativeModelTrigger.setAttribute("aria-expanded", "false");
    nativeModelTrigger.title = "选择模型 / 推理强度";
    const modelCapsule = document.createElement("span");
    modelCapsule.className = "mirage-model-capsule";
    modelCapsule.setAttribute("role", "group");
    modelCapsule.setAttribute("aria-label", "Mirage 与模型选择");

    const atlasToggle = document.createElement("button");
    atlasToggle.type = "button";
    atlasToggle.className = "mirage-pill-btn";
    atlasToggle.setAttribute("data-mirage-owned-control", "atlas");
    atlasToggle.textContent = "星图";
    atlasToggle.setAttribute("data-mirage-atlas-trigger", "true");
    atlasToggle.setAttribute("aria-controls", "mirage-astrophysics-canvas");
    atlasToggle.setAttribute("aria-label", "进入全屏 3D 星图");
    atlasToggle.setAttribute("aria-pressed", "false");
    atlasToggle.title = "3D 星图 (Alt+S)";
    const composerControls = document.createElement("span");
    composerControls.className = "mirage-composer-controls";
    composerControls.setAttribute("role", "group");
    composerControls.setAttribute("aria-label", "Mirage 观测台");

    bar.appendChild(modelTrigger);
    bar.appendChild(atlasToggle);
    if (!isStandalone) {
      atlasToggle.classList.add("mirage-composer-atlas");
      modelTrigger.classList.add("mirage-segment-mirage");
      modelCapsule.append(modelTrigger, nativeModelTrigger);
      composerControls.append(modelCapsule, atlasToggle);
      bar.appendChild(composerControls);
    }
    document.body.appendChild(bar);

    /* ---------- 抽屉（3D 坐标系选择 + 子版本 6.0 / 6.1 / 6.2） ---------- */
    const drawer = document.createElement("aside");
    drawer.id = "mirage-deck-drawer";
    drawer.className = "mirage-deck-drawer";
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-label", "自然科学院 · 深空架构研究所 · ANS · DSAI 控制台");
    drawer.innerHTML = `
      <div class="mirage-ans-head">
        <span class="mirage-ans-brand">${ansEmblemSvg(16)}<span>自然科学院 · 深空架构研究所</span></span>
        <span>ANS · DSAI · MIRAGE</span>
      </div>
      <div>
        <div class="mirage-section-label">
          <span>3D 坐标系天体矩阵</span>
          <span id="mirage-telemetry"></span>
        </div>
        <div class="mirage-stage-wrap">
          <canvas id="mirage-stage-canvas"></canvas>
          <div class="mirage-stage-legend">
            <span>3D 坐标系 · 点击天体切换</span>
            <span id="mirage-stage-active-name"></span>
          </div>
        </div>
        <div class="mirage-stage-pills" role="radiogroup" aria-label="快速选择天体"></div>
        <div id="mirage-astra-row" class="mirage-wallpaper-actions" style="margin-top:6px;display:none;" role="group" aria-label="Astra 形态版本">
          <button type="button" id="mirage-astra-m31" class="mirage-seg-btn" style="flex:1" aria-pressed="true">M31 旋涡</button>
          <button type="button" id="mirage-astra-cluster" class="mirage-seg-btn" style="flex:1" aria-pressed="false">白色星团</button>
          <button type="button" id="mirage-astra-rainbow" class="mirage-seg-btn" style="flex:1" aria-pressed="false">五彩星云</button>
          <button type="button" id="mirage-astra-crown" class="mirage-seg-btn" style="flex:1" aria-pressed="false" title="常驻星冕，再次点击或双击聊天空白处重播星芒">星冕</button>
        </div>
      </div>
      <div>
        <div class="mirage-section-label">
          <span>天体联动模式</span>
          <span id="mirage-follow-desc">随模型自动切换</span>
        </div>
        <div class="mirage-wallpaper-actions" role="group" aria-label="天体是否跟随宿主模型">
          <button type="button" id="mirage-follow-on" class="mirage-seg-btn" style="flex:1" aria-pressed="true">跟随模型切换</button>
          <button type="button" id="mirage-follow-off" class="mirage-seg-btn" style="flex:1" aria-pressed="false">独立锁定天体</button>
        </div>
      </div>
      <div class="mirage-slider-wrap">
        <div class="mirage-section-label">
          <label for="mirage-sat-slider">Terra 轨道卫星（6 种样式）</label>
          <span id="mirage-sat-value">随机 (1–5)</span>
        </div>
        <div class="mirage-wallpaper-actions">
          <input id="mirage-sat-slider" class="mirage-range-input" style="flex:1" type="range" min="0" max="25" step="1" />
          <button type="button" id="mirage-sat-rand" class="mirage-seg-btn" style="padding:4px 9px;">随机 1–5</button>
        </div>
      </div>
      <div>
        <div class="mirage-section-label"><span>粒子画质（12万–30万微粒）</span></div>
        <div class="mirage-segmented-row" role="group" aria-label="渲染画质"></div>
      </div>
      <div>
        <div class="mirage-section-label"><span>色板主题（对应 Luna / Terra / Sol / Astra）</span></div>
        <div class="mirage-segmented-row" id="mirage-theme-row" role="group" aria-label="选择主题色板"></div>
      </div>
      <div>
        <div class="mirage-section-label"><span>光学与宿主适配</span></div>
        <div class="mirage-wallpaper-actions">
          <button type="button" id="mirage-optics-toggle" class="mirage-seg-btn" style="flex:1" aria-pressed="true">光学增强：开启</button>
          <button type="button" id="mirage-host-toggle" class="mirage-seg-btn" style="flex:1" aria-pressed="false">宿主透明：自动</button>
        </div>
      </div>
      <div>
        <div class="mirage-section-label"><span>深空架构研究所 · 初光</span></div>
        <div class="mirage-wallpaper-actions">
          <button type="button" id="mirage-threebody-toggle" class="mirage-seg-btn" style="flex:1" aria-pressed="true">侧栏三体：开启</button>
          <button type="button" id="mirage-boot-toggle" class="mirage-seg-btn" style="flex:1" aria-pressed="true">开机动画：开启</button>
          <button type="button" id="mirage-boot-replay" class="mirage-seg-btn" style="flex:1">重播初光</button>
        </div>
      </div>
      <div>
        <div class="mirage-section-label"><span>本地环境壁纸（图片 / 视频）</span></div>
        <div class="mirage-wallpaper-actions">
          <input id="mirage-wallpaper-input" type="file" accept="image/*,video/mp4,video/webm" hidden />
          <button type="button" id="mirage-wallpaper-pick" class="mirage-seg-btn" style="flex:1">载入本地媒体</button>
          <button type="button" id="mirage-wallpaper-clear" class="mirage-seg-btn" style="flex:1">恢复深空</button>
        </div>
      </div>
      <div>
        <div class="mirage-section-label"><span>行星画质与动态调校</span></div>
        <div class="mirage-tune-grid">
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>渲染锐度</span><span id="mirage-val-dprScale"></span></span>
            <input id="mirage-tune-dprScale" class="mirage-range-input" type="range" min="0.75" max="1.5" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>粒子细腻度</span><span id="mirage-val-pointScale"></span></span>
            <input id="mirage-tune-pointScale" class="mirage-range-input" type="range" min="0.6" max="1.6" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>Bloom 辉光</span><span id="mirage-val-bloom"></span></span>
            <input id="mirage-tune-bloom" class="mirage-range-input" type="range" min="0.2" max="2.2" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>动态流速</span><span id="mirage-val-motionSpeed"></span></span>
            <input id="mirage-tune-motionSpeed" class="mirage-range-input" type="range" min="0" max="2.5" step="0.05" />
          </label>
        </div>
      </div>
      <div>
        <div class="mirage-section-label"><span>黑洞物理参数（双击右键也可召唤）</span></div>
        <div class="mirage-tune-grid">
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>视界尺寸</span><span id="mirage-val-bhScale"></span></span>
            <input id="mirage-tune-bhScale" class="mirage-range-input" type="range" min="0.5" max="2.2" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>引力透镜</span><span id="mirage-val-bhLensing"></span></span>
            <input id="mirage-tune-bhLensing" class="mirage-range-input" type="range" min="0.3" max="2.5" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>吸积盘辐射</span><span id="mirage-val-bhDiskGlow"></span></span>
            <input id="mirage-tune-bhDiskGlow" class="mirage-range-input" type="range" min="0.2" max="2.5" step="0.05" />
          </label>
          <label class="mirage-tune-item">
            <span class="mirage-tune-head"><span>游荡航速</span><span id="mirage-val-bhDriftSpeed"></span></span>
            <input id="mirage-tune-bhDriftSpeed" class="mirage-range-input" type="range" min="0" max="2.5" step="0.05" />
          </label>
        </div>
        <div class="mirage-wallpaper-actions" style="margin-top:8px;">
          <button type="button" id="mirage-bh-toggle" class="mirage-seg-btn" style="flex:1">召唤黑洞</button>
          <button type="button" id="mirage-tune-reset" class="mirage-seg-btn" style="flex:1">重置默认数值</button>
        </div>
      </div>
      <div class="mirage-telemetry-bar" id="mirage-perf-bar">
        <span id="mirage-perf-fps" class="is-awake">● 60 FPS</span>
        <span id="mirage-perf-pipe">WebGL2 · ACES</span>
        <span id="mirage-perf-pts">265,000 粒子</span>
      </div>
    `;
    document.body.appendChild(drawer);

    const hud = document.createElement("div");
    hud.className = "mirage-atlas-hud";
    hud.innerHTML = `
      <span>3D STAR ATLAS · 拖拽旋转 · 滚轮缩放</span>
      <button type="button" class="mirage-pill-btn" data-mirage-action="open-drawer" aria-controls="mirage-deck-drawer" aria-expanded="false" title="3D 坐标系选星台 (Alt+M)">选星台</button>
      <button type="button" class="mirage-pill-btn" data-mirage-action="exit-atlas">退出星图</button>
    `;
    document.body.appendChild(hud);
    const hudDrawerTrigger = hud.querySelector('[data-mirage-action="open-drawer"]');

    const stageCanvas = drawer.querySelector("#mirage-stage-canvas");
    const stagePills = drawer.querySelector(".mirage-stage-pills");
    const followDesc = drawer.querySelector("#mirage-follow-desc");
    const followOnBtn = drawer.querySelector("#mirage-follow-on");
    const followOffBtn = drawer.querySelector("#mirage-follow-off");
    const qualityRow = drawer.querySelector(".mirage-segmented-row");

    const flightNames={
      luna:["01","LUNA","Silver Crescent"],terra:["02","TERRA","Blue Atmosphere"],
      sun:["03","SOL","Solar Corona"],omni:["05","OMNI","Orbital System"]
    };
    const forms={m31:"M31 Spiral",cluster:"White Cluster",rainbow:"Emission Nebula",crown:"Stellar Corona"};
    const ice={crown:"134, 201, 255",cluster:"213, 233, 255",rainbow:"213, 168, 255"};
    let visualKey="",accentNow=null,accentFrame=0,lastEffort="",pulse=null;
    let endTint=()=>{};
    const motionOK=()=>!document.hidden && !engine.cinemaActive && !engine.reducedMotion && prefs.motionSpeed>0;
    function pulseCapsule(){
      if(!motionOK())return;
      const el=isStandalone?modelTrigger:modelCapsule;
      pulse?.cancel();
      pulse=el.animate([
        {boxShadow:"inset 0 0 0 1px transparent"},
        {boxShadow:"inset 0 1px 0 rgba(235,248,255,.60), 0 0 10px rgba(var(--mx-accent-rgb),.16)",offset:.34},
        {boxShadow:"inset 0 0 0 1px transparent"}
      ],{duration:320,easing:"ease-out"});
    }
    // The trigger stays in place. Only its text and divider light move.
    const roll=document.createElement("span");
    roll.className="mx-orbit-label";
    nativeModelTrigger.appendChild(roll);
    function updateNativeLabel(next){
      const prev=roll.textContent;
      if(prev===next)return;
      roll.textContent=next;
      if(!prev || !nativeModelTrigger.isConnected || !motionOK())return;
      pulseCapsule();
      roll.getAnimations().forEach(a=>a.cancel());
      roll.animate([{opacity:.08,transform:"translateY(75%)"},{opacity:1,transform:"none"}],
        {duration:320,easing:"cubic-bezier(.2,.65,.18,1)"});
      const ghost=roll.cloneNode(false);
      ghost.className="mx-orbit-old";
      ghost.setAttribute("aria-hidden","true");
      ghost.dataset.label=prev;
      nativeModelTrigger.querySelector(".mx-orbit-old")?.remove();
      nativeModelTrigger.appendChild(ghost);
      const exit=ghost.animate([{opacity:1,transform:"none"},{opacity:0,transform:"translateY(-85%)"}],
        {duration:240,easing:"ease-out"});
      exit.onfinish=exit.oncancel=()=>ghost.remove();
    }
    function applyAccent(body) {
      const key=body==="astra"?body+"."+prefs.astraStyle:body;
      const effort=prefs.modelVersion+"."+prefs.reasoning;
      if(key===visualKey){
        if(lastEffort && lastEffort!==effort)pulseCapsule();
        lastEffort=effort;
        return;
      }
      lastEffort=effort;
      const rgb=(body==="astra" && ice[prefs.astraStyle]) || ACCENT[body] || ACCENT.astra;
      const dest=rgb.split(",").map(Number);
      const animate=!!visualKey && motionOK();
      visualKey=key;
      const start=accentNow;
      // Commit the global tokens once, then animate only the optical surfaces.
      // Invalidating <html> every frame also recomputes every code token in long threads.
      endTint();
      docEl.style.setProperty("--mx-accent-rgb",dest.join(","));
      docEl.style.setProperty("--mx-accent","rgb(var(--mx-accent-rgb))");
      const tint=dest.map(v=>v/255);
      if(!animate){
        accentNow=dest;
        engine.orbitTo(tint,null,false);
        return;
      }
      const label=flightNames[body] || ["04","ASTRA",forms[prefs.astraStyle]];
      const version=(lastNativeModelLabel?.match(/GPT[- ]?([0-9]+(?:\.[0-9]+)?)/i)?.[1] || (!lastNativeModelLabel?prefs.modelVersion:""));
      engine.orbitTo(tint,[...label,(version?version+"   ·   ":"")+prefs.reasoning.toUpperCase()]);
      pulseCapsule();
      const at=performance.now();
      const surfaces=[...new Set([drawer,modelCapsule,modelTrigger,
        ...document.querySelectorAll('.mirage-running-celestial,[data-thread-user-message-navigation-rail-list],[data-composer-surface-variant],[data-testid="composer-background"],.mx-composer,.mx-edge-fx:hover')])];
      for(const el of surfaces)el.setAttribute("data-mx-tinting","");
      const paint=color=>{
        accentNow=color;
        const value=color.join(",");
        for(const el of surfaces)el.style.setProperty("--mx-flight-rgb",value);
      };
      endTint=()=>{
        cancelAnimationFrame(accentFrame);
        for(const el of surfaces){
          el.removeAttribute("data-mx-tinting");
          el.style.removeProperty("--mx-flight-rgb");
        }
        endTint=()=>{};
      };
      paint(start);
      let prev=0;
      const frame=now=>{
        const x=clamp((now-at)/800,0,1);
        if(x===1 || !motionOK()){accentNow=dest;endTint();return;}
        if(now-prev>=32){
          prev=now;
          const f=x*x*(3-2*x);
          paint(dest.map((n,i)=>Math.round(start[i]+(n-start[i])*f)));
        }
        accentFrame=requestAnimationFrame(frame);
      };
      accentFrame=requestAnimationFrame(frame);
    }

    function selectAstraStyle(style, manual = true) {
      if (prefs.body !== "astra" || !ASTRA_STYLES.includes(style)) return;
      if (manual) prefs.astraStyleChosen = true;
      prefs.astraStyle = style;
      engine.setAstraStyle(style);
      savePrefs(prefs);
      sync();
    }

    function selectBody(key) {
      if (!profiles[key]) return;
      if (key === "astra" && prefs.body === "astra") {
        const index = ASTRA_STYLES.indexOf(prefs.astraStyle);
        selectAstraStyle(ASTRA_STYLES[(index+1)%ASTRA_STYLES.length]);
        return;
      }
      if (prefs.body !== key) prefs.theme = BODY_THEME[key];
      prefs.body = key;
      engine.setCelestialBody(key);
      if (engine.rainbowEgg) blackHole.onTaskChange();
      savePrefs(prefs);
      sync();
      // The orbit lives in the sky pass, leaving the host foreground clear.
    }

    const stage = createCoordinateStage(stageCanvas, () => prefs, selectBody, engine);
    let drawerOpen = false;

    /* ---------- 分段宿主入口：保留原生控件与事件，只隐藏其外观 ---------- */
    const CHAT_FORM = 'form:is([data-chatgpt-composer],[data-thread-find-composer],[data-type="unified-composer"])';
    const COMPOSER_SELECTOR = CHAT_FORM + ',[data-codex-composer-root],[data-testid="composer-background"]';
    const MODEL_LABEL = /\bGPT[-\s]?|\b(?:Astra|Sol|Terra|Luna|Omni|Codex)\b|\bo[1-9]\d?\b|模型|推理|(?:^|[\s·])(?:极高|高|中|低|high|medium|low|xhigh)(?:$|[\s·])/i;
    const MODEL_PRIMARY_LABEL = /\bGPT[-\s]?|\b(?:Astra|Sol|Terra|Luna|Omni|Codex)\b|\bo[1-9]\d?\b/i;
    let hostControlsObserver = null;
    let hostControlsFrame = null;
    const composerResize = !isStandalone && typeof ResizeObserver === "function" ?
      new ResizeObserver(() => queueHostSync()) : null;
    const observedComposers = new Set();
    let nativeModelButton = null;
    let lastNativeModelLabel = "";
    // React can temporarily remove a trigger without changing the selected model.
    let lastSyncedLabel = "";
    let lastAstra63 = null;
    function syncCrown() {
      // Remember a manual choice across reloads. Only a real model transition
      // should trigger the 6.3 entrance again, not a remounted composer.
      if (!isStandalone && !lastNativeModelLabel) return;
      const astra63 = isStandalone ? prefs.modelVersion === "6.3" :
        /\bGPT[-\s]*6\.3\b/i.test(lastNativeModelLabel) && /\bAstra\b/i.test(lastNativeModelLabel);
      const entered = astra63 && (lastAstra63 === false || (lastAstra63 === null && !prefs.astraStyleChosen));
      lastAstra63 = astra63;
      if (entered && prefs.body === "astra" && prefs.followHostModel !== false && engine._gl &&
          prefs.astraStyle !== "crown" && !engine.reducedMotion && prefs.motionSpeed > 0) {
        selectAstraStyle("crown", false);
      }
    }

    function inferBodyFromModelLabel(label) {
      if (!label) return null;
      if (/\bOmni\b/i.test(label)) return "omni";
      if (/\bAstra\b/i.test(label)) return "astra";
      if (/\b(?:Sol|Sun)\b/i.test(label)) return "sun";
      if (/\b(?:Terra|Earth)\b/i.test(label)) return "terra";
      if (/\b(?:Luna|Moon)\b/i.test(label)) return "luna";
      // 层级修饰词优先于通用型号（避免 Codex-Mini / 5.4-Mini / o3-Pro 误判）
      if (/\b(?:mini|nano|spark|lite|fast)\b|\bo[134]-mini\b/i.test(label)) return "luna";
      if (/\b(?:ultra|pro)\b|\b(?:5\.4|6(?:\.\d+)?|4\.5|4o)\b/i.test(label)) return "astra";
      if (/\b(?:max|thinking)\b|\b5\.2\b/i.test(label)) return "sun";
      if (/\b(?:Codex|5\.3|5\.1|5)\b/i.test(label)) return "terra";
      if (/\bo[134]\b/i.test(label)) return "luna";
      return null;
    }

    function inferReasoningFromModelLabel(label) {
      if (!label) return null;
      if (/极高|\b(?:xhigh|max|ultra)\b/i.test(label)) return "xhigh";
      if (/\bhigh\b|(?:^|[\s·])高(?:$|[\s·])/i.test(label)) return "high";
      if (/\bmedium\b|(?:^|[\s·])中(?:$|[\s·])/i.test(label)) return "medium";
      if (/\blow\b|(?:^|[\s·])低(?:$|[\s·])/i.test(label)) return "low";
      return null;
    }
    const hiddenNativeButtons = new Map();
    const hostObserverOptions = {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["aria-hidden", "inert", "data-composer-input-layout", "data-composer-layout", "aria-label", "aria-expanded", "aria-controls", "aria-haspopup", "data-state", "disabled", "aria-disabled", "hidden", "data-composer-navigation-target", "data-model-selection-label", "data-selected-reasoning-effort"]
    };

    function isNativeModelButton(button) {
      if (button.hasAttribute("data-mirage-owned-control")) return false;
      const target = button.getAttribute("data-composer-navigation-target");
      if (target) return /^(?:model|models|model-picker|model-selector|reasoning|reasoning-effort)$/.test(target);
      return MODEL_LABEL.test((button.textContent || "") + " " + (button.getAttribute("aria-label") || ""));
    }

    function restoreNativeModelButton(button, saved) {
      if (button.getAttribute("data-mirage-native-model-hidden") === "true") {
        if (saved.marker === null) button.removeAttribute("data-mirage-native-model-hidden");
        else button.setAttribute("data-mirage-native-model-hidden", saved.marker);
      }
      if (button.getAttribute("tabindex") === "-1") {
        if (saved.tabIndex === null) button.removeAttribute("tabindex");
        else button.setAttribute("tabindex", saved.tabIndex);
      }
    }

    function readCleanButtonLabel(btn) {
      // 1px visual hiding also hides responsive native labels. Read the
      // selected semantic values, never hidden menu options or CSS visibility.
      const modelNode=btn.querySelector("[data-model-selection-label]");
      const model=(modelNode?.textContent||"").replace(/\s+/g," ").trim();
      const effort=btn.getAttribute("data-selected-reasoning-effort");
      const names={none:"无",minimal:"极低",low:"低",light:"轻度",medium:"中",high:"高",xhigh:"极高",max:"Max",ultra:"Ultra",continuous:"持续"};
      if(model)return model+(effort?" · "+(names[effort]||effort):"");
      const accessible=btn.querySelector(".sr-only,.visually-hidden");
      const aria=btn.getAttribute("aria-label")||"";
      const text=(accessible?.textContent||btn.textContent||"").replace(/\s+/g," ").trim();
      const label=MODEL_PRIMARY_LABEL.test(aria)?aria:text;
      const modelStart=label.search(/GPT[-\s]?|\b(?:Astra|Sol|Terra|Luna|Omni)\b/i);
      if(modelStart<0)return "";
      const chosen=label.slice(modelStart),repeat=chosen.slice(3).search(/GPT[-\s]?/i);
      return repeat>=0?chosen.slice(0,repeat+3).trim():chosen;
    }

    const chatNotices = new Map();
    let activeChatForm = null;
    function syncChatFooter(form) {
      if (activeChatForm !== form) activeChatForm?.querySelector(".mirage-chat-disclaimer")?.remove();
      activeChatForm = form;
      const footer=form?.closest('[class*="footer-"]');
      const transcript=form?.closest('.thread-scroll-container');
      const source=transcript && [...transcript.querySelectorAll('[data-markdown-copy="exclude"]')].find(e=>e.textContent.trim()==="ChatGPT 可能会出错。请核查重要信息。");
      for (const [node, original] of chatNotices) {
        if (node === source && footer) continue;
        if (original === null) node.removeAttribute("data-mirage-disclaimer-source");
        else node.setAttribute("data-mirage-disclaimer-source",original);
        chatNotices.delete(node);
      }
      if(!source||!footer){form?.querySelector(".mirage-chat-disclaimer")?.remove();return;}
      const input = form.querySelector("[data-composer-surface-variant]");
      // Preserve the native disclaimer whenever it already follows the input.
      if (input && !chatNotices.has(source) && source.getClientRects().length &&
          source.getBoundingClientRect().top >= input.getBoundingClientRect().bottom) {
        form.querySelector(".mirage-chat-disclaimer")?.remove();
        return;
      }
      if(!chatNotices.has(source))chatNotices.set(source,source.getAttribute("data-mirage-disclaimer-source"));
      source.setAttribute("data-mirage-disclaimer-source","");
      let note=form.querySelector('.mirage-chat-disclaimer');
      if(!note){note=document.createElement('div');note.className='mirage-chat-disclaimer';form.appendChild(note);}
      if(note.textContent!==source.textContent)note.textContent=source.textContent;
    }
    function syncHostControls() {
      if (isStandalone) return;
      syncHostLayout();
      if (hostControlsObserver) hostControlsObserver.disconnect();
      try {
        const roots = [...document.querySelectorAll(COMPOSER_SELECTOR)];
        if (composerResize) {
          for (const el of observedComposers) {
            if (!roots.includes(el)) { composerResize.unobserve(el); observedComposers.delete(el); }
          }
          for (const el of roots) {
            if (!observedComposers.has(el)) { composerResize.observe(el); observedComposers.add(el); }
          }
        }
        const composers=roots.filter(e=>e.getBoundingClientRect().width>0&&!e.closest('[hidden],[aria-hidden="true"],[inert]'));
        const chat=composers.find(e=>e.matches(CHAT_FORM) && !e.closest('[data-codex-composer-root]'));
        const compact=chat?.querySelector('[data-composer-input-layout="single-line"]');
        syncChatFooter(chat);
        const buttons = composers.flatMap(composer=>[...composer.querySelectorAll("button")]);
        const visibleModelBtns = buttons.filter((button) => isNativeModelButton(button) && button.getClientRects().length && (hiddenNativeButtons.has(button) || button.offsetWidth > 0) && getComputedStyle(button).visibility === "visible" && !button.closest('[hidden],[aria-hidden="true"],[inert]'));
        const selected = visibleModelBtns.find(button => button.querySelector("[data-model-selection-label]")) ||
          visibleModelBtns.find((button) => {
          const target = button.getAttribute("data-composer-navigation-target") || "";
          if (/^model/i.test(target)) return true;
          return MODEL_PRIMARY_LABEL.test((button.textContent || "") + " " + (button.getAttribute("aria-label") || ""));
        }) || visibleModelBtns[0];
        const rawLabel = selected ? readCleanButtonLabel(selected) : "";
        lastNativeModelLabel = rawLabel;
        if (rawLabel && rawLabel !== lastSyncedLabel && prefs.followHostModel !== false) {
          lastSyncedLabel = rawLabel;
          const version = rawLabel.match(/GPT[-\s]*(6\.\d+)\b/i)?.[1] || prefs.modelVersion;
          const reasoning = inferReasoningFromModelLabel(rawLabel) || prefs.reasoning;
          const changedPrefs = version !== prefs.modelVersion || reasoning !== prefs.reasoning;
          prefs.modelVersion = version;
          prefs.reasoning = reasoning;
          const inferredBody = inferBodyFromModelLabel(rawLabel);
          if (inferredBody && inferredBody !== prefs.body) selectBody(inferredBody);
          else if (changedPrefs) {
            savePrefs(prefs);
            global.dispatchEvent(new CustomEvent("mirage:state-change", {
              detail: { body: prefs.body, modelVersion: version, reasoning, quality: prefs.quality, version: VERSION }
            }));
          }
        }
        if (rawLabel || chat || prefs.body !== "astra") syncCrown();
        const anchor = compact ? null : selected;
        hiddenNativeButtons.forEach((saved, button) => {
          if (button !== anchor) { restoreNativeModelButton(button, saved); hiddenNativeButtons.delete(button); }
        });
        nativeModelButton = selected || null;
        nativeModelTrigger.disabled = !anchor || anchor.disabled || anchor.getAttribute("aria-disabled") === "true";
        composerControls.classList.remove("is-compact-chat");
        composerControls.style.removeProperty("left");
        composerControls.style.removeProperty("top");
        if (anchor) {
          if (!hiddenNativeButtons.has(anchor)) hiddenNativeButtons.set(anchor, {
            marker: anchor.getAttribute("data-mirage-native-model-hidden"), tabIndex: anchor.getAttribute("tabindex")
          });
          else if (anchor.getAttribute("tabindex") !== "-1") hiddenNativeButtons.get(anchor).tabIndex = anchor.getAttribute("tabindex");
          anchor.setAttribute("data-mirage-native-model-hidden", "true");
          anchor.setAttribute("tabindex", "-1");
          updateNativeLabel(rawLabel || profiles[prefs.body].name);
          nativeModelTrigger.setAttribute("aria-label", rawLabel ? rawLabel + "，选择模型 / 推理强度" : "选择模型 / 推理强度");
          nativeModelTrigger.setAttribute("aria-expanded", String(anchor.getAttribute("aria-expanded") === "true"));
          nativeModelTrigger.setAttribute("aria-haspopup", anchor.getAttribute("aria-haspopup") || "menu");
          const controlled = anchor.getAttribute("aria-controls");
          if (controlled) nativeModelTrigger.setAttribute("aria-controls", controlled);
          else nativeModelTrigger.removeAttribute("aria-controls");
          const composer = anchor.closest(COMPOSER_SELECTOR);
          // Place the group outside the native absolute/measurement and tooltip wrappers.
          const control = anchor.closest('[class~="@container/composer-control"]');
          let neighbor = control && composer.contains(control.parentElement) ? control.parentElement : anchor;
          while (neighbor.parentElement && neighbor.parentElement !== composer &&
              neighbor.parentElement.childElementCount === 1 &&
              getComputedStyle(neighbor.parentElement).display === "contents") {
            neighbor = neighbor.parentElement;
          }
          if (!composer.contains(composerControls) || composerControls.parentElement !== neighbor.parentElement) {
            neighbor.insertAdjacentElement("afterend", composerControls);
          }
        } else {
          const cur = profiles[prefs.body] || profiles.astra;
          const fallbackLabel = cur.name;
          updateNativeLabel(fallbackLabel);
          nativeModelTrigger.setAttribute("aria-label", fallbackLabel + "，选择模型 / 推理强度");
          nativeModelTrigger.setAttribute("aria-expanded", "false");
          nativeModelTrigger.removeAttribute("aria-controls");
          const editor = chat?.querySelector('[contenteditable="true"],textarea');
          if(editor) {
            // Out of flow: never reorder or resize the host composer or disclaimer.
            if(composerControls.parentElement!==document.body)document.body.appendChild(composerControls);
            composerControls.classList.add("is-compact-chat");
            const r=(editor.closest("[data-composer-surface-variant]")||editor).getBoundingClientRect();
            const controlWidth = composerControls.offsetWidth || 174;
            composerControls.style.left=Math.max(8,Math.min(innerWidth-controlWidth-8,r.right-controlWidth))+"px";
            composerControls.style.top=Math.max(44,r.top-30)+"px";
            nativeModelTrigger.setAttribute("aria-label",fallbackLabel);
          } else if (composerControls.parentElement !== bar) bar.appendChild(composerControls);
        }
      } finally {
        if (hostControlsObserver) hostControlsObserver.observe(document.body, hostObserverOptions);
      }
    }

    function scheduleHostControlsSync(records) {
      const relevant = records.some((record) => {
        const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (element && element.closest(".mirage-composer-controls")) return false;
        if (element && element.closest(COMPOSER_SELECTOR)) return true;
        if (activeChatForm && element?.closest('[data-markdown-copy="exclude"]') &&
            element.textContent.trim() === "ChatGPT 可能会出错。请核查重要信息。") return true;
        if (record.type === "attributes" && ["hidden","aria-hidden","inert"].includes(record.attributeName))
          return element?.querySelector(COMPOSER_SELECTOR);
        return record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === 1 && (node.matches(COMPOSER_SELECTOR) || node.querySelector(COMPOSER_SELECTOR)));
      });
      if (relevant) queueHostSync();
    }

    function queueHostSync() {
      if (hostControlsFrame !== null || !hostControlsObserver) return;
      hostControlsFrame = requestAnimationFrame(() => {
        hostControlsFrame = null;
        syncHostControls();
        syncTask();
      });
    }

    if (!isStandalone) hostControlsObserver = new MutationObserver(scheduleHostControlsSync);

    /* ---------- 最近会话运行指示器：保留宿主节点与状态，仅叠加天体图标 ---------- */
    const WORKING_THREAD_SELECTOR = '[data-app-action-sidebar-thread-row][data-sidebar-indicator="working"]';
    const RUNNING_ICON_SELECTOR = SIDEBAR_SELECTOR + " " + WORKING_THREAD_SELECTOR + " [data-loading-indicator]";
    const RUNNING_ICON_SHAPES = {
      crown: '<g class="mirage-celestial-motion"><path fill="currentColor" d="M6.8.35C7.5 6 7.85 6.25 13.35 7 7.85 7.75 7.5 8 6.8 13.65 6.1 8 5.75 7.75.25 7 5.75 6.25 6.1 6 6.8.35Z"/><path fill="#f5fcff" d="M6.8 2.2 7.5 6.3 11.3 7 7.5 7.7 6.8 11.8 6.1 7.7 2.3 7 6.1 6.3Z"/><circle cx="6.8" cy="7" r="1.12" fill="white"/></g><g fill="#ffe2a1"><circle cx="11.35" cy="2.5" r=".74" opacity=".85"/><circle cx="12.8" cy="4.25" r=".4" opacity=".6"/><circle cx="2.25" cy="10.9" r=".58" opacity=".74"/></g>',
      sun: '<g class="mirage-celestial-motion"><circle cx="7" cy="7" r="2.2" fill="currentColor" opacity=".9"/><path d="M7 1v1.5M7 11.5V13M1 7h1.5M11.5 7H13M2.75 2.75l1.1 1.1M10.15 10.15l1.1 1.1M2.75 11.25l1.1-1.1M10.15 3.85l1.1-1.1" fill="none" stroke="currentColor" stroke-width=".85" stroke-linecap="round"/></g>',
      astra: '<g class="mirage-celestial-motion"><path d="M7 1.1 8.45 5.55 12.9 7 8.45 8.45 7 12.9 5.55 8.45 1.1 7 5.55 5.55Z" fill="currentColor"/><circle cx="11.8" cy="2.1" r=".65" fill="currentColor" opacity=".8"/><circle cx="2.1" cy="11.8" r=".4" fill="currentColor" opacity=".55"/></g>',
      terra: '<g fill="none" stroke="currentColor" stroke-width=".65"><circle cx="7" cy="7" r="4.15"/><ellipse cx="7" cy="7" rx="1.8" ry="4.15" opacity=".8"/><ellipse cx="7" cy="7" rx="4.15" ry="1.8" opacity=".7"/><circle cx="7" cy="7" r="5.8" stroke-width=".45" opacity=".25"/></g><g class="mirage-celestial-motion"><circle cx="12.8" cy="7" r=".75" fill="currentColor"/></g>',
      omni: '<g class="mirage-celestial-motion"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width=".7" stroke-dasharray="2 2"/><circle cx="7" cy="7" r="1.6" fill="currentColor"/><path d="M7 1v12M1 7h12" stroke="currentColor" stroke-width=".6" opacity=".6"/></g>',
      luna: '<g class="mirage-celestial-motion"><path d="M9.2 1.6A5.5 5.5 0 1 0 12.3 10.6A5.2 5.2 0 0 1 9.2 1.6Z" fill="currentColor" opacity=".9"/><circle cx="11.8" cy="3.1" r=".55" fill="currentColor"/><circle cx="12.7" cy="5.2" r=".28" fill="currentColor" opacity=".65"/></g>'
    };
    const runningIcons = new Map();
    let runningIconObserver = null;
    let runningIconFrame = null;
    const runningIconObserverOptions = {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-sidebar-indicator", "data-loading-indicator", "data-app-action-sidebar-thread-id"]
    };

    function restoreRunningIcon(spinner, entry) {
      entry.svg.remove();
      if (spinner.getAttribute("data-mirage-native-spinner") === "true") {
        if (entry.originalMarker === null) spinner.removeAttribute("data-mirage-native-spinner");
        else spinner.setAttribute("data-mirage-native-spinner", entry.originalMarker);
      }
    }

    function syncRunningIcons() {
      if (runningIconObserver) runningIconObserver.disconnect();
      try {
        const hostActive = !isStandalone && docEl.classList.contains("mirage-host-skin");
        runningIcons.forEach((entry, spinner) => {
          if (!hostActive || !spinner.isConnected || !spinner.matches(RUNNING_ICON_SELECTOR) || spinner.parentElement !== entry.parent) {
            restoreRunningIcon(spinner, entry);
            runningIcons.delete(spinner);
          }
        });
        if (!hostActive) return;
        const body = docEl.hasAttribute("data-mx-crown") ? "crown" :
          Object.prototype.hasOwnProperty.call(RUNNING_ICON_SHAPES, prefs.body) ? prefs.body : "astra";
        document.querySelectorAll(RUNNING_ICON_SELECTOR).forEach((spinner) => {
          let entry = runningIcons.get(spinner);
          if (!entry) {
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("class", "mirage-running-celestial");
            svg.setAttribute("viewBox", "0 0 14 14");
            svg.setAttribute("width", "14");
            svg.setAttribute("height", "14");
            svg.setAttribute("aria-hidden", "true");
            svg.setAttribute("focusable", "false");
            entry = { svg: svg, parent: spinner.parentElement, originalMarker: spinner.getAttribute("data-mirage-native-spinner"), body: null };
            runningIcons.set(spinner, entry);
          }
          if (spinner.getAttribute("data-mirage-native-spinner") !== "true") spinner.setAttribute("data-mirage-native-spinner", "true");
          if (entry.svg.parentElement !== entry.parent) entry.parent.appendChild(entry.svg);
          if (entry.body !== body) {
            entry.svg.setAttribute("data-body", body);
            // This SVG belongs to Mirage; the original spinner subtree stays untouched.
            entry.svg.innerHTML = RUNNING_ICON_SHAPES[body];
            entry.body = body;
          }
        });
      } finally {
        if (runningIconObserver) runningIconObserver.observe(document.body, runningIconObserverOptions);
      }
    }

    function scheduleRunningIconSync(records) {
      const relevant = records.some((record) => {
        const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (element && element.closest(SIDEBAR_SELECTOR)) return true;
        return record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === 1 && (node.matches(SIDEBAR_SELECTOR) || node.querySelector(SIDEBAR_SELECTOR)));
      });
      if (!relevant || runningIconFrame !== null) return;
      runningIconFrame = requestAnimationFrame(() => {
        runningIconFrame = null;
        syncHostLayout();
        syncRunningIcons();
      });
    }

    if (!isStandalone) runningIconObserver = new MutationObserver(scheduleRunningIconSync);

    const tuningInputs = [...drawer.querySelectorAll("input[id^='mirage-tune-']")];
    function syncTuning(input) {
      const key = input.id.slice("mirage-tune-".length);
      const num = prefs[key];
      if (Number(input.value) !== num) input.value = String(num);
      const label = drawer.querySelector("#mirage-val-" + key);
      const value = num.toFixed(2).replace(/\.00$/, ".0") + "x";
      if (label && label.textContent !== value) label.textContent = value;
    }
    function sync() {
      tuningInputs.forEach(syncTuning);
      const cur = profiles[prefs.body] || profiles.astra;
      const dotColor = "var(--mx-accent)";
      modelTrigger.innerHTML =
        '<span class="mirage-celestial-dot" style="color:' + dotColor +
        ';background:currentColor"></span><span class="mirage-model-label">Mirage</span>';
      modelTrigger.setAttribute("aria-label", "Mirage，开关选星台");
      if (isStandalone) {
        updateNativeLabel(cur.name + " · " + (prefs.body === "omni" ? "万象总览" : cur.spectralClass));
        nativeModelTrigger.setAttribute("aria-label", nativeModelTrigger.textContent + "，选择模型 / 推理强度");
      }

      stagePills.querySelectorAll(".mirage-seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.body === prefs.body));
      });
      const stageActive = drawer.querySelector("#mirage-stage-active-name");
      if (stageActive) stageActive.textContent = cur.name + " · " + cur.spectralClass;
      const followOn = prefs.followHostModel !== false;
      if (followOnBtn) followOnBtn.setAttribute("aria-pressed", String(followOn));
      if (followOffBtn) followOffBtn.setAttribute("aria-pressed", String(!followOn));
      if (followDesc) followDesc.textContent = followOn ? "随 Codex 模型同步" : "仅保留当前天体视觉";
      const astraRow = drawer.querySelector("#mirage-astra-row");
      astraRow.hidden = prefs.body !== "astra";
      astraRow.style.display = astraRow.hidden ? "none" : "flex";
      for (const style of ASTRA_STYLES) {
        drawer.querySelector("#mirage-astra-"+style).setAttribute("aria-pressed",String(style===prefs.astraStyle));
      }
      const satSlider = drawer.querySelector("#mirage-sat-slider");
      const satVal = drawer.querySelector("#mirage-sat-value");
      const sc = Number(prefs.satelliteCount || 0);
      if (satSlider) satSlider.value = String(sc);
      if (satVal) satVal.textContent = sc > 0 ? (sc + " 颗") : ("随机 (" + (engine._satFleet ? engine._satFleet.length : "1–5") + " 颗)");
      qualityRow.querySelectorAll(".mirage-seg-btn").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.quality === prefs.quality));
      });
      applyAccent(prefs.body);
      docEl.toggleAttribute("data-mx-crown", prefs.body === "astra" && prefs.astraStyle === "crown");
      threeBody.setPalette(prefs.body, prefs.astraStyle);
      docEl.setAttribute("data-mx-theme", prefs.theme || "obsidian");
      const themeRowEl = drawer.querySelector("#mirage-theme-row");
      if (themeRowEl) {
        themeRowEl.querySelectorAll(".mirage-seg-btn").forEach((b) => {
          b.setAttribute("aria-pressed", String(b.dataset.theme === (prefs.theme || "obsidian")));
        });
      }

      const tel = drawer.querySelector("#mirage-telemetry");
      if (tel && cur.telemetry) tel.textContent = cur.telemetry;
      syncHostControls();
      if (isStandalone) syncCrown();
      syncRunningIcons();

      global.dispatchEvent(new CustomEvent("mirage:state-change", {
        detail: { body: prefs.body, modelVersion: prefs.modelVersion, reasoning: prefs.reasoning, quality: prefs.quality, version: VERSION }
      }));
    }

    /* ---------- 快速天体胶囊 & 子版本按钮 (6.0 / 6.1 / 6.2) ---------- */
    Object.keys(profiles).forEach((key) => {
      const p = profiles[key];
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mirage-seg-btn";
      b.dataset.body = key;
      b.textContent = p.name;
      b.addEventListener("click", () => selectBody(key));
      stagePills.appendChild(b);
    });

    if (followOnBtn) {
      followOnBtn.addEventListener("click", () => {
        prefs.followHostModel = true;
        savePrefs(prefs);
        lastSyncedLabel = "";
        sync();
      });
    }
    if (followOffBtn) {
      followOffBtn.addEventListener("click", () => {
        prefs.followHostModel = false;
        savePrefs(prefs);
        sync();
      });
    }
    const satSliderEl = drawer.querySelector("#mirage-sat-slider");
    const satRandEl = drawer.querySelector("#mirage-sat-rand");
    if (satSliderEl) {
      satSliderEl.addEventListener("input", () => {
        prefs.satelliteCount = Number(satSliderEl.value);
        if (engine.setSatelliteCount) engine.setSatelliteCount(prefs.satelliteCount || null);
        savePrefs(prefs);
        sync();
      });
    }
    if (satRandEl) {
      satRandEl.addEventListener("click", () => {
        prefs.satelliteCount = 0;
        if (engine.setSatelliteCount) engine.setSatelliteCount(null);
        savePrefs(prefs);
        sync();
      });
    }
    for (const style of ASTRA_STYLES) {
      drawer.querySelector("#mirage-astra-"+style).addEventListener("click", () => selectAstraStyle(style));
    }

    const themeRow = drawer.querySelector("#mirage-theme-row");
    THEMES.forEach((th) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mirage-seg-btn";
      b.dataset.theme = th.id;
      b.textContent = th.label;
      b.addEventListener("click", () => {
        prefs.theme = th.id;
        savePrefs(prefs);
        sync();
      });
      themeRow.appendChild(b);
    });

    QUALITY_LEVELS.forEach((q) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mirage-seg-btn";
      b.dataset.quality = q;
      b.textContent = q.toUpperCase();
      b.addEventListener("click", () => {
        prefs.quality = q;
        engine.setQuality(q);
        savePrefs(prefs);
        sync();
      });
      qualityRow.appendChild(b);
    });

    /* ---------- 光学交互开关 ---------- */
    const opticsBtn = drawer.querySelector("#mirage-optics-toggle");
    const hostBtn = drawer.querySelector("#mirage-host-toggle");
    const threeBodyBtn = drawer.querySelector("#mirage-threebody-toggle");
    const bootBtn = drawer.querySelector("#mirage-boot-toggle");
    function syncOpticsBtn() {
      const on = prefs.optics !== false;
      opticsBtn.setAttribute("aria-pressed", String(on));
      opticsBtn.textContent = on ? "光学增强：开启" : "光学增强：关闭";
      const hOn = prefs.hostTransparent !== false;
      docEl.toggleAttribute("data-mirage-opaque", !hOn);
      hostBtn.setAttribute("aria-pressed", String(hOn));
      hostBtn.textContent = hOn ? "宿主透明：开启" : "宿主透明：关闭";
      if (threeBodyBtn) {
        const tbOn = prefs.threeBody !== false;
        threeBodyBtn.setAttribute("aria-pressed", String(tbOn));
        threeBodyBtn.textContent = tbOn ? "侧栏三体：开启" : "侧栏三体：关闭";
      }
      if (bootBtn) {
        const bOn = prefs.bootIntro !== false;
        bootBtn.setAttribute("aria-pressed", String(bOn));
        bootBtn.textContent = bOn ? "开机动画：开启" : "开机动画：关闭";
      }
    }
    opticsBtn.addEventListener("click", () => {
      prefs.optics = !(prefs.optics !== false);
      engine.opticsEnabled = prefs.optics;
      if (!prefs.optics) onEdgeLeave();
      savePrefs(prefs);
      syncOpticsBtn();

    });
    hostBtn.addEventListener("click", () => {
      prefs.hostTransparent = prefs.hostTransparent === false;
      savePrefs(prefs);
      syncOpticsBtn();
      threeBody.syncLayout();
    });
    if (threeBodyBtn) {
      threeBodyBtn.addEventListener("click", () => {
        prefs.threeBody = !(prefs.threeBody !== false);
        savePrefs(prefs);
        syncOpticsBtn();
        threeBody.setEnabled(prefs.threeBody);
      });
    }
    if (bootBtn) {
      bootBtn.addEventListener("click", () => {
        prefs.bootIntro = !(prefs.bootIntro !== false);
        savePrefs(prefs);
        syncOpticsBtn();
      });
    }
    syncOpticsBtn();

    const BH_MAP = { bhScale: "scale", bhLensing: "lensing", bhDiskGlow: "diskGlow", bhDriftSpeed: "driftSpeed" };
    tuningInputs.forEach(input => {
      const key = input.id.slice("mirage-tune-".length);
      input.addEventListener("input", () => {
        prefs[key] = Number(input.value);
        if (BH_MAP[key]) engine.setBlackHoleParams({ [BH_MAP[key]]: prefs[key] });
        else engine.setVisualTuning({ [key]: prefs[key] });
        if (key === "motionSpeed") { threeBody.wake(); syncCrown(); }
        syncTuning(input);
        savePrefs(prefs);
      });
    });
    const bhToggleBtn = drawer.querySelector("#mirage-bh-toggle");
    const tuneResetBtn = drawer.querySelector("#mirage-tune-reset");
    if (bhToggleBtn) {
      bhToggleBtn.addEventListener("click", () => {
        const nowOn = blackHole.toggleCenter();
        bhToggleBtn.setAttribute("aria-pressed", String(nowOn));
        bhToggleBtn.textContent = nowOn ? "收起黑洞" : "召唤黑洞";
      });
    }
    if (tuneResetBtn) {
      tuneResetBtn.addEventListener("click", () => {
        ["dprScale", "pointScale", "bloom", "motionSpeed", "bhScale", "bhLensing", "bhDiskGlow", "bhDriftSpeed"].forEach((k) => {
          prefs[k] = DEFAULT_PREFS[k];
        });
        if (engine.setVisualTuning) engine.setVisualTuning({ bloom: prefs.bloom, motionSpeed: prefs.motionSpeed, pointScale: prefs.pointScale, dprScale: prefs.dprScale });
        if (engine.setBlackHoleParams) engine.setBlackHoleParams({ scale: prefs.bhScale, lensing: prefs.bhLensing, diskGlow: prefs.bhDiskGlow, driftSpeed: prefs.bhDriftSpeed });
        savePrefs(prefs);
        sync();
      });
    }

    /* ---------- 框边缘光学传导（鼠标接触边缘后向对侧延伸） ---------- */
    const EDGE_SELECTOR = ".mx-sidebar,.mx-topbar,.mx-card,.mx-msg-user,.mx-composer,.mx-newchat,.mx-thread,.mx-mini-btn,.mirage-deck-drawer,.mirage-stage-wrap,.mirage-observatory-bar,[data-message-author-role=\"user\"] > div,form[data-type=\"unified-composer\"],[data-testid=\"composer-background\"],pre";
    let activeEdgeEl = null;
    const edgeStates = new Map();
    function clearEdge(el) {
      const saved = edgeStates.get(el);
      if (!saved) return;
      clearTimeout(saved.timer);
      saved.classes.forEach(c => el.classList.remove(c));
      for (const [k,v,p] of saved.vars) {
        if (v) el.style.setProperty(k,v,p);
        else el.style.removeProperty(k);
      }
      if (!saved.hadStyle && el.getAttribute("style") === "") el.removeAttribute("style");
      edgeStates.delete(el);
    }

    function updateEdgePoint(el, e) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const lx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const ly = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      // conic-gradient 0deg 指向正上方，因此 +90deg 对齐标准直角坐标方向
      const deg = (Math.atan2(ly - 0.5, lx - 0.5) * 180 / Math.PI) + 90;
      el.style.setProperty("--mx-ex", (lx * 100).toFixed(1) + "%");
      el.style.setProperty("--mx-ey", (ly * 100).toFixed(1) + "%");
      el.style.setProperty("--mx-eang", deg.toFixed(1) + "deg");
    }

    function onEdgeOver(e) {
      if (prefs.optics === false) return;
      const el = e.target && e.target.closest ? e.target.closest(EDGE_SELECTOR) : null;
      if (el === activeEdgeEl) return;
      onEdgeLeave();
      activeEdgeEl = el;
      if (!el) return;
      if (edgeStates.has(el)) clearTimeout(edgeStates.get(el).timer);
      else edgeStates.set(el, {
        classes:["mx-edge-static","mx-edge-fx","is-edge-lit"].filter(c => !el.classList.contains(c)),
        vars:["--mx-ex","--mx-ey","--mx-eang"].map(k => [k,el.style.getPropertyValue(k),el.style.getPropertyPriority(k)]),
        hadStyle:el.hasAttribute("style")
      });
      if (getComputedStyle(el).position === "static") el.classList.add("mx-edge-static");
      el.classList.add("mx-edge-fx");
      el.classList.remove("is-edge-lit");
      updateEdgePoint(el, e);
      void el.offsetWidth;
      el.classList.add("is-edge-lit");
    }

    function onEdgeMove(e) {
      if (!activeEdgeEl || prefs.optics === false) return;
      updateEdgePoint(activeEdgeEl, e);
    }

    function onEdgeLeave() {
      if (activeEdgeEl) {
        const el = activeEdgeEl;
        el.classList.remove("is-edge-lit");
        edgeStates.get(el).timer = setTimeout(() => clearEdge(el), 320);
        activeEdgeEl = null;
      }
    }

    document.addEventListener("pointerover", onEdgeOver, { passive: true });
    document.addEventListener("pointermove", onEdgeMove, { passive: true });
    document.addEventListener("pointerleave", onEdgeLeave, { passive: true });

    // VisionOS 三层空间景深卡片微倾
    document.querySelectorAll(".mx-card").forEach((card) => {
      if (card.parentElement) card.parentElement.classList.add("mx-spatial-host");
      card.classList.add("mx-spatial-card");
      card.addEventListener("pointermove", (e) => {
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
        const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
        card.style.transform = "rotateY(" + (nx * 4.5).toFixed(2) + "deg) rotateX(" + (-ny * 4.5).toFixed(2) + "deg)";
      });
      card.addEventListener("pointerleave", () => {
        card.style.transform = "";
      });
    });

    /* ---------- 壁纸 ---------- */
    const wpInput = drawer.querySelector("#mirage-wallpaper-input");
    drawer.querySelector("#mirage-wallpaper-pick").addEventListener("click", () => wpInput.click());
    wpInput.addEventListener("change", async () => {
      const f = wpInput.files && wpInput.files[0];
      if (!f) return;
      try {
        await WallpaperStore.save(f);
        applyWallpaper(wallpaper, { blob: f, type: f.type });
      } catch (_) {
        applyWallpaper(wallpaper, { blob: f, type: f.type });
      }
    });
    drawer.querySelector("#mirage-wallpaper-clear").addEventListener("click", async () => {
      try { await WallpaperStore.clear(); } catch (_) {}
      applyWallpaper(wallpaper, null);
    });

    /* ---------- 开合 ---------- */
    function setDrawer(open) {
      if (open && engine.atlasMode) setAtlas(false);
      drawerOpen = !!open;
      drawer.classList.toggle("is-open", drawerOpen);
      modelTrigger.setAttribute("aria-expanded", String(drawerOpen));
      hudDrawerTrigger.setAttribute("aria-expanded", String(drawerOpen));
      syncHostControls();
      if (engine.setFocusPull) engine.setFocusPull(drawerOpen);
      if (drawerOpen) {
        drawer.style.setProperty("--mx-int", "1");
        if (engine.sleeping || engine.motionHeld) stage.draw(engine.motionClock);
        else stage.start();
      } else {
        stage.stop();
      }
    }
    function setAtlas(open) {
      if (open) setDrawer(false);
      engine.setAtlasMode(open);
      atlasToggle.setAttribute("aria-pressed", String(!!open));
      hud.classList.toggle("is-open", !!open);
      threeBody.syncLayout();
      if (!open) threeBody.wake();
    }
    // Isolate only our buttons; native Codex/Radix triggers keep their own events.
    const stopOwnedPointer = (event) => event.stopPropagation();
    const stopOwnedKey = (event) => {
      if (event.key === "Enter" || event.key === " ") event.stopPropagation();
    };
    [modelTrigger, nativeModelTrigger, atlasToggle, hudDrawerTrigger].forEach((button) => {
      ["pointerdown", "pointerup", "mousedown", "mouseup"].forEach((type) => button.addEventListener(type, stopOwnedPointer));
      ["keydown", "keyup"].forEach((type) => button.addEventListener(type, stopOwnedKey));
    });
    modelTrigger.addEventListener("click", (event) => {
      if (event.currentTarget !== modelTrigger || event.target?.closest?.("button") !== modelTrigger) return;
      event.preventDefault();
      event.stopPropagation();
      const nextOpen = !drawer.classList.contains("is-open");
      setAtlas(false);
      setDrawer(nextOpen);
    });
    nativeModelTrigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setAtlas(false);
      setDrawer(false);
      syncHostControls();
      const native = nativeModelButton;
      if (!native || native.disabled || native.getAttribute("aria-disabled") === "true") return;
      const rect = nativeModelTrigger.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      // Radix handles pointerdown, while other native triggers handle click.
      // Forward a normal activation sequence without intercepting native listeners.
      native.dispatchEvent(new PointerEvent("pointerdown", Object.assign({}, init, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
      native.dispatchEvent(new MouseEvent("mousedown", init));
      native.dispatchEvent(new PointerEvent("pointerup", Object.assign({}, init, { buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true })));
      native.dispatchEvent(new MouseEvent("mouseup", Object.assign({}, init, { buttons: 0 })));
      native.click();
    });
    atlasToggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setAtlas(!engine.atlasMode);
    });
    hudDrawerTrigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setAtlas(false);
      setDrawer(true);
    });
    hud.querySelector('[data-mirage-action="exit-atlas"]').addEventListener("click", () => setAtlas(false));

    /* ---------- 星图交互 ---------- */
    let drag = null;
    canvas.addEventListener("pointerdown", (e) => {
      if (!engine.atlasMode) return;
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag || !engine.atlasMode) return;
      engine.wake();
      engine.yaw += (e.clientX - drag.x) * 0.005;
      engine.pitch = Math.max(-1.15, Math.min(1.15, engine.pitch + (e.clientY - drag.y) * 0.005));
      drag = { x: e.clientX, y: e.clientY };
      if (engine.reducedMotion) engine.renderFrame(performance.now());
    });
    const endDrag = () => { drag = null; };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("wheel", (e) => {
      if (!engine.atlasMode) return;
      e.preventDefault();
      engine.wake();
      engine.zoom = Math.max(0.65, Math.min(2.2, engine.zoom - e.deltaY * 0.0008));
      if (engine.reducedMotion) engine.renderFrame(performance.now());
    }, { passive: false });

    /* ---------- 指针光效 ---------- */
    let rafPending = false;
    let lastMove = 0;
    function onPointerMove(e) {
      if (!state) return;
      const nx = e.clientX / Math.max(1, global.innerWidth);
      const ny = e.clientY / Math.max(1, global.innerHeight);
      if (rafPending) { state.ptr = { nx: nx, ny: ny }; return; }
      rafPending = true;
      state.ptr = { nx: nx, ny: ny };
      requestAnimationFrame(() => {
        rafPending = false;
        if (!state) return;
        const p = state.ptr;
        docEl.style.setProperty("--mx-px", p.nx.toFixed(4));
        docEl.style.setProperty("--mx-py", p.ny.toFixed(4));
        engine.pointer.tx = p.nx;
        engine.pointer.ty = p.ny;
        lastMove = performance.now();
        docEl.style.setProperty("--mx-int", "1");
      });
    }
    global.addEventListener("pointermove", onPointerMove, { passive: true });

    function wakeEngine() {
      if (engine && engine.wake) engine.wake(true);
      if (threeBody) threeBody.wake();
    }
    const wakeEvents = ["pointermove","pointerdown","pointerup","keydown","keyup","wheel","touchstart","touchmove","input","focus"];
    for(const type of wakeEvents) global.addEventListener(type,wakeEngine,{passive:true,capture:true});
    engine.onMotionChange = () => {
      const paused = engine.sleeping || engine.motionHeld;
      docEl.toggleAttribute("data-mirage-paused", paused);
      if (paused) { threeBody.pause(); stage.stop(); }
      else { threeBody.wake(); if(drawerOpen) stage.start(); }
    };
    engine.onMotionChange();

    const perfFps = drawer.querySelector("#mirage-perf-fps");
    const perfPipe = drawer.querySelector("#mirage-perf-pipe");
    const perfPts = drawer.querySelector("#mirage-perf-pts");

    const blackHole = createWanderingBlackHole(engine, () => prefs);
    const taskSelector = [
      SIDEBAR_SELECTOR+" "+WORKING_THREAD_SELECTOR,
      'button[data-testid="stop-button"]','button[data-testid="stop-streaming-button"]',
      ':is([data-codex-composer-root],'+CHAT_FORM+') button:is([aria-label^="Stop" i],[aria-label^="停止"])'
    ].join(",");
    let taskTimer = null;
    function syncTask() {
      // The inactive mode retains a zero-width copy of its Stop button.
      const busy = [...document.querySelectorAll(taskSelector)].some(el =>
        !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
        el.getClientRects().length && el.offsetWidth > 0 && getComputedStyle(el).visibility === "visible");
      if (busy === engine.taskRunning) return;
      clearTimeout(taskTimer);
      engine.setTaskRunning(busy);
      blackHole.onTaskChange();
      if (busy) taskTimer = setTimeout(() => {
        syncTask();
        if (!engine.taskRunning) return;
        engine.setRainbowEgg(true);
        if (engine.rainbowEgg) blackHole.onTaskChange();
      }, 60000);
    }
    // Read the final DOM once per mutation batch, including controls replaced
    // by React. No frame polling while the scene sleeps.
    const taskObserver = new MutationObserver(records => {
      if (records.some(r => r.type === "attributes" ?
          r.attributeName === "data-sidebar-indicator" || r.target.matches("button") :
          [...r.addedNodes,...r.removedNodes].some(n => n.nodeType===1 &&
            (n.matches(taskSelector) || n.matches(WORKING_THREAD_SELECTOR) ||
             n.querySelector("button,[data-sidebar-indicator=working]"))))) syncTask();
    });
    if (!isStandalone) {
      taskObserver.observe(document.body, {subtree:true,childList:true,attributes:true,
        attributeFilter:["data-sidebar-indicator","aria-label","data-testid"]});
      syncTask();
    }
    let idleTimer = setInterval(() => {
      if (document.hidden) return;
      // A portal or a mode transition can reveal the composer via CSS alone.
      if (!isStandalone && !nativeModelButton && composerControls.parentElement === bar &&
          document.querySelector("[data-model-selection-label]")?.getClientRects().length) queueHostSync();
      if (!isStandalone && !engine.sleeping) syncTask();
      if (performance.now() - lastMove > 1600 && docEl.style.getPropertyValue("--mx-int")!=="0") docEl.style.setProperty("--mx-int", "0");
      if(!engine.sleeping && !engine.motionHeld) threeBody.syncLayout();
      if (drawerOpen && bhToggleBtn) {
        const bhOn = blackHole.isActive();
        bhToggleBtn.setAttribute("aria-pressed", String(bhOn));
        bhToggleBtn.textContent = bhOn ? "收起黑洞" : "召唤黑洞";
      }
      if (drawerOpen && engine && engine.getTelemetry) {
        const tm = engine.getTelemetry();
        if (perfFps) {
          perfFps.textContent = tm.sleeping ? "● 0 FPS (休眠)" : ("● " + tm.fps + " FPS");
          perfFps.className = tm.sleeping ? "is-sleep" : "is-awake";
        }
        if (perfPipe) perfPipe.textContent = tm.webgl ? "WebGL2 · ACES" : "2D Fallback";
        if (perfPts) perfPts.textContent = tm.particles.toLocaleString() + " 粒子";
      }
    }, 500);

    // The Way We Came. No media element or video bytes before an explicit hold.
    function createJourney() {
      const events = new AbortController();
      const listen = (name, fn) => global.addEventListener(name,fn,{capture:true,signal:events.signal});
      let hold=null, film=null, sequence=0;
      const allowed=()=>prefs.body==="astra" && prefs.astraStyle==="crown" &&
        (isStandalone || lastAstra63===true || ((!lastNativeModelLabel || prefs.followHostModel===false) && prefs.modelVersion==="6.3")) &&
        !document.hidden && !drawerOpen && !engine.atlasMode;
      function center() {
        const stage=document.querySelector(".mirage-threebody-stage");
        if (!stage || threeBody.getTelemetry().opacity<.1) return null;
        const r=stage.getBoundingClientRect();
        return r.width ? [r.x+r.width/2,r.y+r.height/2] : null;
      }
      function cancelHold(){
        if(!hold)return;
        clearTimeout(hold.timer);hold.ring.remove();hold=null;
      }
      function arm(e) {
        if(film || hold || !allowed() || e.button!==0 || !e.isPrimary ||
           e.target.closest?.('button,a,input,textarea,select,[role=button],[role=dialog],[contenteditable=true],[data-app-action-sidebar-thread-row]')) return;
        const c=center();
        if(!c || Math.hypot(e.clientX-c[0],e.clientY-c[1])>52)return;
        const ring=document.createElement("div");
        ring.className="mx-journey-hold";ring.style.left=c[0]+"px";ring.style.top=c[1]+"px";
        ring.setAttribute("aria-hidden","true");document.body.appendChild(ring);
        hold={x:e.clientX,y:e.clientY,id:e.pointerId,ring,timer:setTimeout(()=>{
          cancelHold();open();
        },3000)};
      }
      function close() {
        cancelHold();
        if(!film)return;
        const s=film;film=null;
        clearTimeout(s.timeout);clearTimeout(s.dim);clearTimeout(s.end);
        s.events.abort();
        s.video.pause();s.video.removeAttribute("src");s.video.load();
        if(s.url)URL.revokeObjectURL(s.url);
        s.parts.length=0;
        s.panel.close();s.panel.remove();
        engine.cinemaActive=false;engine.wake();blackHole.onTaskChange();
      }
      function land(s) {
        if(film!==s||s.returning)return;
        s.returning=true;
        engine.cinemaActive=false;engine.wake();
        const landing=[...document.querySelectorAll('.mirage-running-celestial[data-body="crown"]')]
          .filter(n=>{const r=n.getBoundingClientRect();return r.width && r.top>0 && r.bottom<innerHeight;});
        const target=landing.find(n=>n.closest('[aria-current="page"],[data-active="true"]'))||landing[0];
        const r=target?.getBoundingClientRect();
        const c=r?[r.x+r.width/2,r.y+r.height/2]:center()||[innerWidth/2,innerHeight/2];
        const dot=document.createElementNS("http://www.w3.org/2000/svg","svg");
        dot.setAttribute("viewBox","0 0 14 14");dot.setAttribute("class","mx-journey-star");
        dot.innerHTML=RUNNING_ICON_SHAPES.crown;
        s.panel.appendChild(dot);
        s.panel.classList.add("is-landing");
        const dx=c[0]-innerWidth/2,dy=c[1]-innerHeight/2;
        if(!engine.reducedMotion) dot.animate([
          {transform:"translate(0,0) scale(1.5)"},
          {transform:"translate("+dx*.43+"px,"+(dy*.5-56)+"px) scale(1.8)",offset:.45},
          {transform:"translate("+dx+"px,"+dy+"px) scale(1)"}
        ],{duration:1160,easing:"cubic-bezier(.43,.04,.19,1)",fill:"forwards"});
        s.end=setTimeout(close,engine.reducedMotion?160:1220);
      }
      function fail(s,reason) {
        if(s!==film)return;
        clearTimeout(s.timeout);s.pending=false;s.parts.length=0;
        s.message.hidden=false;s.message.textContent=reason+"  ·  Esc";
        s.end=setTimeout(close,4200);
      }
      function open() {
        if(film||!allowed())return false;
        cancelHold();
        const panel=document.createElement('dialog');
        panel.className='mx-journey';
        panel.setAttribute('aria-label','来时路 · The Way We Came');
        panel.innerHTML='<video muted playsinline preload="auto" disablepictureinpicture></video><span role="status">来时路　／　THE WAY WE CAME</span><div class="mx-film-controls"><button type="button" data-film-sound aria-label="切换声音">开启声音</button><button type="button" data-film-exit aria-label="退出影片">Esc　×</button></div>';
        document.body.appendChild(panel);
        const video=panel.querySelector('video'),message=panel.querySelector('span');
        const s=film={id:++sequence,panel,video,message,parts:[],offset:0,pending:!isStandalone,events:new AbortController()};
        const opts={signal:s.events.signal};
        const sound=panel.querySelector('[data-film-sound]');
        video.muted=true;
        panel.querySelector('[data-film-exit]').addEventListener('click',close,opts);
        sound.addEventListener('click',()=>{
          video.muted=!video.muted;sound.textContent=video.muted?'开启声音':'静音';
          if(video.paused&&video.src)video.play().catch(()=>{});
        },opts);
        panel.addEventListener('cancel',e=>{e.preventDefault();close();},opts);
        panel.addEventListener('close',()=>{if(s===film)close();},opts);
        panel.addEventListener('contextmenu',e=>e.preventDefault(),opts);
        panel.addEventListener('dblclick',e=>e.stopPropagation(),opts);
        const dim=()=>{panel.classList.remove("is-quiet");clearTimeout(s.dim);
          s.dim=setTimeout(()=>panel.classList.add("is-quiet"),1850);};
        panel.addEventListener("pointermove",dim,opts);
        panel.addEventListener("focusin",dim,opts);
        video.addEventListener("playing",()=>{clearTimeout(s.timeout);message.hidden=true;panel.classList.add("is-playing");dim();},opts);
        video.addEventListener("ended",()=>land(s),opts);
        video.addEventListener("error",()=>fail(s,"影片未能加载"),opts);
        video.addEventListener('click',()=>{if(video.paused)video.play().catch(()=>{});else video.pause();},opts);
        engine.cinemaActive=true;
        blackHole.pauseForCinema();
        engine._suspend();
        try {panel.showModal();} catch {close();return false;}
        s.timeout=setTimeout(()=>fail(s,"未收到本地影片，请检查 Mirage 监听器"),30000);
        if(isStandalone) {
          video.src="assets/mirage-way-home-echoes.mp4";
          video.play().catch(()=>fail(s,"无法播放本地影片"));
        }
        return true;
      }
      function receive(id,offset,total,data) {
        const s=film;
        if(!s?.pending||s.id!==id||offset!==s.offset)return false;
        if(!total) {fail(s,"未找到《来时路》影片");return false;}
        const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) :
          Uint8Array.from(atob(data),c=>c.charCodeAt(0));
        clearTimeout(s.timeout);
        s.timeout=setTimeout(()=>fail(s,"影片传输超时，请检查 Mirage 监听器"),30000);
        s.parts.push(bytes);s.offset+=bytes.length;
        const percent=Math.floor(s.offset*100/total);
        if(percent!==s.percent){s.percent=percent;s.message.textContent="来时路  ·  "+percent+"%";}
        if(s.offset===total) {
          s.pending=false;
          s.url=URL.createObjectURL(new Blob(s.parts,{type:"video/mp4"}));s.parts.length=0;
          s.video.src=s.url;
          s.video.play().catch(()=>fail(s,"无法播放本地影片"));
        }
        return true;
      }
      listen("pointerdown",arm);
      listen("pointermove",e=>{if(hold&&e.pointerId===hold.id&&Math.hypot(e.clientX-hold.x,e.clientY-hold.y)>13)cancelHold();});
      for(const name of ["pointerup","pointercancel","blur","wheel"])listen(name,cancelHold);
      listen("keydown",e=>{
        if(!film && e.altKey && e.shiftKey && e.code==="KeyL"&&!e.repeat && allowed()){
          e.preventDefault();e.stopImmediatePropagation();open();return;
        }
        if(!film){cancelHold();return;}
        if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();close();}
        else if(e.key!=="Tab"&&e.key!=="Enter"&&e.key!==" ")e.stopImmediatePropagation();
      });
      document.addEventListener("visibilitychange",()=>{cancelHold();if(!film)return;
        if(document.hidden) {film.resume=!film.video.paused;film.video.pause();}
        else if(film.resume)film.video.play().catch(()=>{});
      },{signal:events.signal});
      return {receive,request:()=>film?.pending?{id:film.id,offset:film.offset}:null,
        destroy(){events.abort();close();}};
    }
    // Once per browser process. Hot updates and mode changes keep the current session.
    function createFirstLight() {
      const renderer=global.MirageFirstLight;
      const replay=drawer.querySelector("#mirage-boot-replay");
      let cleanup=null;
      function stop(){ cleanup?.(); cleanup=null; }
      function play(manual=true) {
        stop();
        if(!renderer || document.hidden || engine.cinemaActive) return false;
        if(manual) setDrawer(false);
        const layer=document.createElement("canvas");
        layer.id="mirage-first-light";
        layer.setAttribute("aria-hidden","true");
        layer.style.cssText="position:fixed!important;inset:0!important;width:100%!important;height:100%!important;pointer-events:none!important;z-index:2147483500!important;background:transparent!important";
        document.body.appendChild(layer);
        const abort=new AbortController(), opts={capture:true,signal:abort.signal};
        const duration=manual ? 6400 : 3500;
        let raf=0,prev=-100,started=performance.now(),landing=null;
        const timeout=setTimeout(stop,duration+200);
        cleanup=()=>{
          abort.abort();clearTimeout(timeout);cancelAnimationFrame(raf);layer.remove();
        };
        function size(){
          const ratio=Math.min(devicePixelRatio||1,2160/innerWidth,1440/innerHeight);
          layer.width=Math.max(1,Math.round(innerWidth*ratio));
          layer.height=Math.max(1,Math.round(innerHeight*ratio));
        }
        function tick(now){
          const elapsed=Math.max(0,now-started);
          if(elapsed>=duration || engine.cinemaActive || document.hidden){stop();return;}
          if(now-prev>=15){
            prev=now;
            const t=elapsed/duration*renderer.time;
            if(!landing && t>4.7) {
              const r=document.querySelector(".mirage-threebody-stage")?.getBoundingClientRect();
              if(r?.width && r.left>=0 && r.bottom<=innerHeight && threeBody.getTelemetry().opacity>.1)
                landing={x:(r.x+r.width/2)*layer.width/innerWidth,y:(r.y+r.height/2)*layer.height/innerHeight};
            }
            renderer.draw(layer,t,{desktop:true,landing});
          }
          raf=requestAnimationFrame(tick);
        }
        for(const name of ["pointerdown","wheel","blur","resize","pagehide"])global.addEventListener(name,stop,opts);
        global.addEventListener("keydown",stop,opts);
        document.addEventListener("visibilitychange",stop,opts);
        size();tick(started);
        return true;
      }
      function startOnce(key,replacing=false) {
        if(!renderer || !key)return false;
        const mark="mirage.first-light.session";
        try {
          const storage=isStandalone?sessionStorage:localStorage;
          if(storage.getItem(mark)===key)return false;
          storage.setItem(mark,key);
        } catch {return false;}
        if(replacing || prefs.bootIntro===false || global.MIRAGE_OPEN ||
           global.matchMedia("(prefers-reduced-motion: reduce)").matches)return false;
        if(!document.hidden)return play(false);
        const show=()=>{if(!document.hidden){stop();play(false);}};
        cleanup=()=>document.removeEventListener("visibilitychange",show);
        document.addEventListener("visibilitychange",show);
        return true;
      }
      const repeat=()=>play(true);
      replay.hidden=!renderer;
      replay.addEventListener("click",repeat);
      return {play:repeat,startOnce,destroy(){stop();replay.removeEventListener("click",repeat);}};
    }
    const intro=createFirstLight();
    const journey=createJourney();

    /* ---------- 键盘 ---------- */
    function onKey(e) {
      if (e.altKey && (e.key === "m" || e.key === "M")) { e.preventDefault(); setDrawer(!drawerOpen); }
      else if (e.altKey && (e.key === "s" || e.key === "S")) { e.preventDefault(); setAtlas(!engine.atlasMode); }
      else if (e.key === "Escape") { if (drawerOpen) setDrawer(false); else if (engine.atlasMode) setAtlas(false); }
    }
    global.addEventListener("keydown", onKey);
    function onOutsidePointerDown(e) {
      if (!drawerOpen) return;
      const t = e.target;
      if (drawer.contains(t) || modelTrigger.contains(t) || hudDrawerTrigger.contains(t)) return;
      setDrawer(false);
    }
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    function onDoubleClickCascade(e) {
      if (e.button !== 0) return;
      // 未雨绸缪 2：避开顶部拖拽区与四周 14px 镂空缝隙，防止拖拽最大化或边缘操作误触公式推导
      if (e.clientY < 54 || e.clientX < 14 || e.clientX > global.innerWidth - 14 || e.clientY > global.innerHeight - 14) return;
      const t = e.target;
      if (t && t.closest && t.closest('button,a,input,textarea,select,pre,code,[contenteditable="true"],[role="dialog"],[role="menu"],[role="listbox"],[role="option"],.mirage-deck-drawer,.mirage-composer-controls,.mirage-observatory-bar,.mirage-observatory-hud')) return;
      if (prefs.body === "astra" && (lastAstra63 || prefs.astraStyle === "crown") && !drawerOpen && !t.closest?.("aside,nav,header,footer,form,[role=button],[data-user-message-bubble],[data-markdown-text-style],[data-tool-call]")) {
        selectAstraStyle("crown");
        return;
      }
      if (engine.toggleFormulaCascade) engine.toggleFormulaCascade();
    }
    document.addEventListener("dblclick", onDoubleClickCascade);

    const onResize = () => { engine.resize(); engine.wake(); syncHostControls(); syncHostLayout(); threeBody.syncLayout(); threeBody.wake(); };
    global.addEventListener("resize", onResize);

    function unmount() {
      taskObserver.disconnect();
      clearTimeout(taskTimer);
      endTint();pulse?.cancel();
      intro.destroy();
      journey.destroy();
      engine.onMotionChange = null;
      docEl.removeAttribute("data-mirage-paused");
      blackHole.destroy();
      threeBody.destroy();
      document.removeEventListener("visibilitychange", onVisibilityThreeBody);
      if (hostGuard) { hostGuard.disconnect(); hostGuard = null; }
      if (hostControlsObserver) { hostControlsObserver.disconnect(); hostControlsObserver = null; }
      if (composerResize) composerResize.disconnect();
      observedComposers.clear();
      if (hostControlsFrame !== null) { cancelAnimationFrame(hostControlsFrame); hostControlsFrame = null; }
      hiddenNativeButtons.forEach((saved, button) => restoreNativeModelButton(button, saved));
      hiddenNativeButtons.clear();
      nativeModelButton = null;
      if (runningIconObserver) { runningIconObserver.disconnect(); runningIconObserver = null; }
      if (runningIconFrame !== null) { cancelAnimationFrame(runningIconFrame); runningIconFrame = null; }
      runningIcons.forEach((entry, spinner) => restoreRunningIcon(spinner, entry));
      runningIcons.clear();
      stage.stop();
      engine.stop();
      global.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      document.removeEventListener("dblclick", onDoubleClickCascade);
      ansBadge.remove();
      captionOverlay?.removeEventListener("geometrychange",syncHostLayout);
      sidebarOriginal.forEach((value,e)=>{if(value===null)e.removeAttribute("data-mirage-sidebar-glass");else e.setAttribute("data-mirage-sidebar-glass",value);});
      layoutOriginal.forEach((saved,k)=>{if(saved.value)docEl.style.setProperty(k,saved.value,saved.priority);else docEl.style.removeProperty(k);});
      global.removeEventListener("resize", onResize);
      global.removeEventListener("pointermove", onPointerMove);
      edgeStates.forEach((_,el) => clearEdge(el));
      document.removeEventListener("pointerover", onEdgeOver);
      document.removeEventListener("pointermove", onEdgeMove);
      document.removeEventListener("pointerleave", onEdgeLeave);
      clearInterval(idleTimer);
      layers.forEach((el) => el.remove());
      chatNotices.forEach((value,e)=>{if(value===null)e.removeAttribute("data-mirage-disclaimer-source");else e.setAttribute("data-mirage-disclaimer-source",value);});
      document.querySelectorAll('.mirage-chat-disclaimer').forEach(e=>e.remove());
      composerControls.remove(); modelCapsule.remove(); modelTrigger.remove(); nativeModelTrigger.remove(); atlasToggle.remove(); bar.remove(); drawer.remove(); hud.remove();
      for(const type of wakeEvents) global.removeEventListener(type,wakeEngine,true);
      docEl.removeAttribute("data-mx-theme");
      docEl.removeAttribute("data-mx-crown");
      docEl.removeAttribute("data-mirage-opaque");
      docEl.classList.remove("mirage-v18");
      docEl.classList.remove("mirage-host-skin");
      docEl.style.removeProperty("--mx-accent-rgb");
      docEl.style.removeProperty("--mx-accent");
      docEl.style.removeProperty("--mx-px");
      docEl.style.removeProperty("--mx-py");
      docEl.style.removeProperty("--mx-int");
      if(global.MirageUI===state)delete global.MirageUI;
      state = null;
      global.__MIRAGE_ENGINE__ = null;
      global.__mirageEngine = null;
    }

    state = {
      engine: engine, prefs: prefs, unmount: unmount, mount: mount, journey, intro,
      setDrawer: setDrawer, setAtlas: setAtlas, selectBody: selectBody,
      isDrawerOpen: function () { return drawerOpen; },
      setQuality: function (q) { if (QUALITY_LEVELS.indexOf(q) >= 0) { prefs.quality = q; engine.setQuality(q); savePrefs(prefs); sync(); } },
      setReasoning: function (r) { if (REASONING_LEVELS.indexOf(r) >= 0) { prefs.reasoning = r; savePrefs(prefs); sync(); } },
      setModelVersion: function (v) { if (typeof v === "string" && /^6\.\d+$/.test(v)) { prefs.modelVersion = v; savePrefs(prefs); sync(); } },
      getDiagnostics: () => ({
        nativeModel:lastNativeModelLabel,nativeModelFound:!!nativeModelButton?.isConnected,
        nativeModelId:nativeModelButton?.querySelector("[data-model-selection-label]")?.getAttribute("data-model-selection-label")||null,
        followHostModel:prefs.followHostModel!==false,body:prefs.body,drawerOpen,
        crown:{available:prefs.body==="astra" && !!engine._gl,active:engine.crownMix>0},
        stage:stage.getTelemetry(),renderer:engine.getTelemetry(),threeBody:threeBody.getTelemetry()
      }),
      ptr: { nx: 0.5, ny: 0.25 }
    };
    sync();
    if (global.MIRAGE_OPEN === "drawer") setDrawer(true);
    if (global.MIRAGE_OPEN === "atlas") setAtlas(true);
    global.__MIRAGE_ENGINE__ = engine;
    global.MirageUI = state;
    if(isStandalone) intro.startOnce("preview");
    return state;
  }

  global.MirageBridge = {
    version: VERSION,
    mount: mount,
    unmount: function () { if (state) state.unmount(); },
    getState: function () { return state; },
    WallpaperStore: WallpaperStore
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mount());
  } else if (document.documentElement.getAttribute("data-mirage-manual") !== "1") {
    mount();
  }
})(window);