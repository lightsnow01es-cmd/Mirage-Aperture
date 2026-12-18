/* ==========================================================================
   Mirage v2.0.0 "Aperture" — WebGL HDR 点精灵与动态表面物理引擎
   --------------------------------------------------------------------------
   1. GPU WebGL 点精灵管线 (10万~20万粒子 <1ms 渲染，自动降级 2D)：
      - 亚像素圆形高斯羽化（gl_PointCoord），彻底消除 1px 方点锯齿。
      - 离屏多 Pass HDR Bloom（亮部提取 → 水平/垂直高斯模糊 → ACES Filmic 色调映射）。
   2. 动态表面物理（GPU Shader 实时演算）：
      - Sol:   实时 3D 噪声光球沸腾对流 + 临边昏暗 + 动态日冕流束与耀斑。
      - Terra: 晨昏线暖橙色大气瑞利散射带 + 海面 Blinn-Phong 镜面反光 + 独立云壳 + 3D 人造卫星。
      - Luna:  NASA 增强色矿物分区 + 有序坑环与羽状辐射纹 + 120s 动态月相 / 240s 自转。
      - Astra: Lin–Shu 密度波对数螺线旋涡 + 实时蓝/粉密度波着色 + 丝绒暖金 Sérsic 核球 + RGBA16F HDR 场景缓冲。
   ========================================================================== */
(function (global) {
  "use strict";

  const TAU = Math.PI * 2;
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const LUNA_PHASE_PERIOD = 120.0; // 120s 一个完整月相周期
  const LUNA_SPIN_PERIOD = 240.0;  // 240s 月球缓慢自转一圈
  const TRANSIT_MS = 3400;         // 3.1 隙光转场完整版：褪色→源码流动→编译行→涟漪→和谐重排复色
  const TRANSIT_FAST_MS = 1350;    // 4.2s 内连切快速版：褪色→涟漪→凝形复色
  const TRANSIT_SAME_MS = 2650;    // Astra 同天体子形态切换总时长
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ------------------------- 统一正立球坐标系 (2.0R) -------------------------
     PARTICLE_VS 使用屏幕像素坐标（+X 向右，+Y 向下，镜头在 +Z 看向原点）：
     lat ∈ [-π/2, +π/2] 北纬为正（北极在屏幕上方 y = -1），
     lon ∈ [-π, +π] 东经为正（中央经线 lon = uYaw 正对镜头，东侧在屏幕右侧）。 */
  function geoToVec3(lat, lon) {
    const cl = Math.cos(lat);
    return [cl * Math.sin(lon), -Math.sin(lat), cl * Math.cos(lon)];
  }

  function vec3ToGeo(x, y, z) {
    return [Math.asin(clamp(-y, -1, 1)), Math.atan2(x, z)];
  }

  /* ------------------------------ 噪声与随机 ------------------------------ */

  function hash3(x, y, z, seed) {
    let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) +
            Math.imul(z | 0, 1274126177) + Math.imul(seed | 0, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function noise3(x, y, z, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const w = zf * zf * (3 - 2 * zf);
    const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
    const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
    const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
    const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
    const x00 = lerp(c000, c100, u), x10 = lerp(c010, c110, u);
    const x01 = lerp(c001, c101, u), x11 = lerp(c011, c111, u);
    return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
  }

  function fbm3(x, y, z, octaves, seed) {
    let sum = 0, amp = 0.5, freq = 1, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * noise3(x * freq, y * freq, z * freq, seed + i * 131);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / norm;
  }

  function createSeededRandom(seed) {
    let s = seed >>> 0 || 1;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  function rgbRamp(stops, t) {
    t = clamp(t, 0, 1);
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const a = stops[i - 1], b = stops[i];
        const k = (t - a[0]) / (b[0] - a[0] || 1);
        return [
          Math.round(lerp(a[1], b[1], k)),
          Math.round(lerp(a[2], b[2], k)),
          Math.round(lerp(a[3], b[3], k))
        ];
      }
    }
    const l = stops[stops.length - 1];
    return [l[1], l[2], l[3]];
  }

  /* ------------------------------ 天体档案 ------------------------------ */


  // ==========================================================================
  // 720×360（0.5°）真实海陆位图（Natural Earth 50m land/lakes 离线烘焙，RLE Base36）
  // 行优先：row 0 = 89.75°N，col 0 = 179.75°W；每行游程从海洋(0)开始交替。
  // ==========================================================================
  // ==== EARTH_RLE_720_BEGIN ====
  const EARTH_RLE_720 = "k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|7m.1.3.3.2.p.bg|5i.1.2.5.2.h.2.6.10.5.3.13.b8|58.5.3.15.c.3.2.1.4.5.4.2.1.12.bf|4x.1i.7.5.1.1v.2.5.9.6.3z.2.6q|4s.4.6.6.2.d.1.p.9.26.2.h.3s.5.22.2.4o|4q.8.5.3.1.d.3.k.6.2u.3e.2.1.1.1.5.6.6.4.5.2.3.1l.a.4k|4o.e.1.2.2.5.2.q.6.2n.1.5.1z.1.1.2.3.1.2.3.17.4.6.4.2.1.1.2.1.2.1v.a.4m|4o.i.2.8.2.f.1.3.d.2i.2.2.1l.7.1.1.2.4.2.2.2.b.3n.2.2.c.4g|45.5.l.f.1.i.k.2l.1o.1.1.7.1.6.8.2.3x.9.5.3.4a|49.7.3.3.7.c.1.p.9.2q.1r.1.2.j.4e.9.46|4d.4.3.5.7.3.1.1.1.1.2.o.6.2u.4.1.1s.1.4.7.4.3.4a.7.6.1.43|3n.1.2.6.f.3.a.5.b.4.1.f.f.2u.3.1.1v.5.6.7.8m|3d.8.k.2.s.1.6.a.1.2.n.2r.1.1.1u.6.3z.1.o.8.45|3b.9.3.2.8.2.n.8.5.p.h.2m.1.1.23.2.2q.6.1s.c.2c.1.1p|37.7.6.4.1.1.6.4.9.2.1.2.1.6.9.8.g.2.m.9.1.1.2.2c.3.1.4f.2.2.a.1j.3.5.q.1.1.3p|3e.2.2.b.5.7.6.9.c.6.a.6.18.27.4c.c.1k.14.1.2.17.1.3.6.1.7.1z|3h.n.2.3.7.4.4.5.2.q.17.23.1.1.1.2.46.8.1j.1e.1b.b.1.4.2.5.1.1.1p|3o.7.v.3.3.h.1.6.1a.20.1.2.47.8.1g.1.1.1e.1h.2.29|33.9.3.2.3e.21.46.7.1k.1b.4.2.1j.1.26|34.g.k.2.8.8.4.9.6.5.8.1.1d.1p.1.9.45.7.1i.1.1.3.1.16.2.2.1.2.2.1.1j.4.22|33.g.2.3.c.1.1.1.1.3.8.5.5.8.5.6.2.8.1.8.16.1m.2.4.4a.5.s.3.i.b.1.13.4.l.a.a.s.2.21|32.d.1.7.2.4.3.2.2.5.6.2.2.7.3.3.2.2.5.6.2.a.1d.2.1.1k.1.8.45.6.r.7.5.1.7.1.2.1t.1.v.o.2.24|31.c.3.j.1.6.8.9.3.2.8.7.3.8.2.4.1.5.13.1r.2.2.45.6.q.8.5.1.5.4.4.2k.1.2.j.a.2.8.1q|33.8.3.m.1.6.a.5.3.3.8.8.1.l.2.1.10.4.1.1q.43.8.q.8.2.4.1.b.2.1.1.2k.6.1.d.b.2.6.1q|0.5.15.2.1t.3.a.p.g.7.9.6.2.r.y.1.1.1j.2.6.44.1.1.5.m.b.2.5.4.9.1.2l.5.b.1.r.1j.2|14.1.1.d.1x.s.f.8.7.10.1.3.t.3.3.1b.1.4.3.5.2h.1.2.2.1.1.1.2.1.2.1e.6.k.a.3.i.1.48.15|11.r.15.1.n.5.1.m.a.a.a.f.1.i.2.1.r.2.1.1g.2.3.2l.2.1.3.1.b.1j.2.f.b.3.h.1.4a.14|y.17.j.3.1.7.3.1.3.3.9.t.1.2.5.2.4.6.e.3.7.2.5.i.1.1.o.6.1.1.1.1i.2c.2.1.j.1.2.1.3.1h.6.9.b.2.4t.g.3.2.c.7|x.1e.5.7.1.q.a.e.1.9.7.5.3.1.1.5.3.1.7.8.5.1.2.1.3.i.v.1g.2c.z.1.1.q.3.l.9.6.9.3.59.5.h.1|0.2.q.2v.2.9.4.3.7.1.6.6.4.6.1.4.6.7.a.1.3.c.z.1e.29.4.2.14.m.1.8.2.8.3.2.d.4.8.3.5.1.4n.1.11|0.5.n.2u.d.2.2.3.d.4.4.c.3.1.1.7.c.3.3.d.1.1.r.1.1.17.2f.1.1.1.2.1a.a.4.9.6.1.1.1.10.3.6.1.5o|0.9.m.2s.5.5.3.b.3.3.1.2.2.2.1.f.3.9.9.5.5.g.m.1.2.1.1.10.2o.1f.7.3.7.1c.3.5v|0.a.m.34.1.14.1.b.9.1.9.i.i.15.2q.1f.6.3.5.1c.4.5w|0.a.2.5.i.2a.4.n.1.1a.1.4.i.n.h.12.2n.13.2.e.7.1d.2.3.3.5y|0.1.1.i.8.4.6.20.4.1.a.1r.2.1.k.e.2.8.i.v.1.4.p.2.b.3.1k.1.1.14.6.6.4.3.1.7k|0.1.2.g.6.2j.5.1.2.1k.2.5.1.3.m.b.5.6.j.3.1.r.s.4.2.c.1i.k.4.l.b.7r|0.1.7.7.c.2f.3.2.1.1t.3.4.d.l.4.3.m.p.z.i.1h.h.8.i.b.7s|b.3.d.9.2.43.2.8.9.6.1.g.1.1.r.1.3.j.x.1.2.h.1f.j.7.l.3.5.2.7i.1.2.1.4.2|12.42.3.a.9.1.7.f.s.k.1.1.11.d.1g.l.6.o.4.7t.3|12.3t.1.4.6.6.3.4.g.g.q.m.14.6.1g.1.1.m.5.8n.3|j.4.c.40.a.1.d.2.c.6.3.4.s.k.2q.m.6.a.1.8f.2|u.2z.1.3.1.x.i.3.m.1.2.5.3.1.t.h.2r.l.6.d.1.d.1.7w.1.4.1|t.2s.3.4.1.11.j.1.6.1.3.6.1.3.9.5.x.e.1z.1.o.o.8.d.2.b.1.1.1.72.2.o.8|s.2t.5.1.1.11.r.1.3.c.19.e.2n.p.8.c.1.1.2.a.3.6r.6.5.2.k.c|t.t.2.1v.6.13.x.c.1a.c.2n.o.9.c.3.2.4.7.2.6o.7.3.5.h.f|u.1.2.n.1.6.4.2w.y.g.17.1.3.7.2n.p.8.i.5.6u.8.1.5.h.h|q.3.2.o.2.9.5.2s.y.g.2.1.6.1.12.2.1.2.2b.1.c.r.2.1.4.7.7.4.3.6t.e.7.2.1.6.1.j|10.i.2.4.i.2.1.2h.z.g.8.3.3u.1.1.q.j.70.d.5.x|10.g.4.2.o.1m.4.q.y.h.8.4.3t.1.1.9.1.f.a.6m.7.1.b.6.a.6.y|10.1.4.1.1.2.1.7.v.3.1.1d.2.w.1.1.u.h.1.2.4.7.3t.8.3.c.d.6l.z.6.2.1.w|19.7.2.2.w.2.1.2b.v.t.34.1.2.4.k.4.6.a.b.1.4.6g.10.7.10|19.4.3.3.x.1.2.1.1.1q.2.i.v.u.35.3.v.a.4.1.b.6f.y.c.y|17.4.4.3.y.2.1.1.1.1q.1.j.w.t.33.9.n.2.3.9.3.1.6.3.3.6d.10.c.y|16.3.19.2.3.2g.o.u.33.7.m.4.4.9.8.6j.z.e.y|13.4.1b.1.2.1.1.2h.h.2.4.u.34.6.l.6.4.6.a.6i.10.f.x|10.4.1h.2.2.2i.j.x.30.1.2.6.k.4.4.1.1.2.e.4x.1.1i.11.d.10|y.2.2.1.1i.2s.b.z.1.1.2w.1.4.7.k.2.1.5.4.1.c.4w.2.1g.13.d.10|v.3.1o.1.5.2o.5.17.2r.6.4.4.k.3.2.2.b.2.3.4y.1.1f.5.1.z.d.b.1.o|2s.2n.6.16.2p.9.4.6.j.4.2.2.6.55.2.1j.3.1.1.1.5.1.q.8.14|q.1.1v.1.4.1r.2.w.6.12.2.5.2l.8.6.6.h.b.1.57.2.1l.2.4.4.1.q.8.14|n.1.1z.1.5.1.1.1n.3.v.6.1a.2l.7.3.a.a.5n.3.1u.1.2.q.8.14|2o.1.4.1.1.1n.3.v.2.1.3.1a.2l.7.4.b.6.5o.3.1v.1.3.p.5.17|b.1.2d.1.7.1n.2.u.7.1a.2i.8.4.c.6.5m.2.21.r.4.17|5.2.2p.1q.1.w.3.19.2l.3.7.c.6.5k.4.1y.2.3.q.3.18|2x.2n.1.16.3.2.2y.9.3.7n.3.3.q.2.19|2v.2.2.1n.1.23.4.2.2v.7.5.7q.3.3.p.1.1b|2w.3g.5.1.2.4.5.2.2u.1.2.1.a.7q.3.4.m.2.1c|2y.4.2.36.6.2.a.2.1.1.35.7s.3.4.20|30.4.2.32.a.2.8.5.1.3.2w.7w.3.2.2.1.1z|32.3.2.1x.3.z.2.7.c.9.2t.1.3.7v.4.2.22|33.1.3.1u.7.x.1.9.b.b.2q.81.4.1.23|33.3.1.1s.9.1.1.u.1.9.b.a.2.2.2q.7y.5.1.23|34.2.1.1q.6.1.7.13.j.1.2.2.2u.29.1.5k.6.2.22|34.1s.1.1.2.5.4.1.1.13.1.1.6.1.e.1.2u.26.3.n.6.17.1.1.2.3g.7.3.21|35.27.1.l.1.g.2.2.2.3.3a.1r.2.8.6.l.8.16.2.3i.8.1.23|34.22.4.1.4.2.2.z.3.1.1.1.3a.s.1.x.6.4.6.k.a.15.1.3j.o.1.1o|34.21.4.4.7.b.1.g.4.6.3c.q.3.w.7.7.1.l.8.4r.9.2.b.1.1r|34.20.4.5.4.1.2.r.2.5.3g.r.5.s.9.2.6.j.8.4r.b.2.8.1.1t|34.21.2.6.4.p.6.3.3i.k.2.6.5.r.l.g.7.4r.b.4.3.1.1x|34.21.2.5.1.2.2.5.6.c.8.2.3j.i.6.5.6.p.m.g.7.4p.c.7.1y|33.21.3.8.1.5.1.h.3f.p.4.2.8.7.6.m.p.e.8.4h.1.4.e.8.1x|33.21.4.b.3.g.3g.o.e.1.1.6.8.k.r.c.a.4e.3.1.d.8.20|33.21.3.9.4.i.3h.n.b.2.4.6.9.i.r.d.9.4c.j.1.4.2.21|34.21.1.7.4.m.3f.o.b.2.6.7.7.h.9.6.c.e.8.1.2.48.k.1.27|34.2u.3l.l.n.6.6.j.5.b.8.g.b.46.n.1.25|34.2u.3l.j.e.3.a.6.4.9.1.1.2.3.5.13.7.1.2.3p.2.f.l.3.25|33.2t.3m.j.g.2.b.4.2.1.2.6.1.3.4.1a.6.3s.3.d.n.4.24|34.2s.3m.i.5.2.a.2.d.1.6.7.6.1b.8.3o.4.4.2.6.p.4.24|34.2n.1.1.1.1.3m.i.i.2.d.2.7.6.5.1b.8.3n.5.1.7.4.p.4.24|35.2m.1.2.2n.1.z.j.w.1.9.4.8.18.a.3j.g.5.n.4.25|36.2k.2.2.3o.h.w.2.a.1.2.3.4.19.a.3k.e.7.m.3.26|38.2j.1.1.2s.1.w.g.r.5.b.1.1.3.7.19.a.3m.3.1.b.5.k.4.26|37.2k.3r.e.n.1.7.3.d.3.9.1a.7.3m.2.5.9.5.i.5.26|38.2k.3v.5.2.1.b.4.1.b.7.1.p.6.2.6.1.1.1.u.4.3t.9.7.e.8.27|38.2k.3w.1.c.k.12.1.5.3.4.4p.c.6.7.1.5.9.27|39.2k.3v.1.a.n.1e.4o.d.6.d.a.26|3a.2h.3x.3.1.1.4.p.p.4.1.1.d.2.4.4n.e.6.6.d.2.1.27|3b.2g.3w.10.16.2.5.4m.f.1.a.5.1.3.2.2.2b|3d.2b.3z.x.1f.4q.h.1.3.3.2.6.2f|3g.26.3z.11.1d.4q.i.1.1.1.3.4.2.1.2g|3h.24.3y.13.1c.4r.b.1.6.5.1.1.2m|3h.23.3i.1.f.1a.e.3.p.4s.f.1.2.4.2o|3i.21.3y.1e.9.6.o.4t.i.2.2p|3j.1z.3z.1e.9.a.j.4v.f.4.2p|3j.3.4.1r.3z.1h.7.f.5.5.3.4v.39|3k.3.3.1r.3z.1k.4.5n.39|3k.3.3.19.1.1.2.1.4.9.40.78.1.1.39|3l.3.3.z.1.1.2.7.8.1.3.5.3y.39.4.3z.38|3m.4.2.y.8.2.1.1.c.4.3x.2e.1.3.1.q.5.3z.38|3n.3.2.x.q.4.3h.1.d.2j.1.r.5.3x.39|3l.1.2.2.3.t.t.4.3j.1.a.2h.1.u.6.3v.g.1.2t|3m.1.1.3.4.q.t.5.3r.2l.4.r.6.3t.3b|3n.5.3.q.u.5.3p.2n.4.r.7.3r.3b|3q.3.3.p.v.4.3p.2n.4.s.7.3.1.1.2.3h.h.1.2v|3r.2.4.o.v.4.3n.2p.5.r.e.3h.g.1.2w|3s.1.4.p.v.3.3n.2q.5.q.2.1.9.1.2.3g.3d|3s.2.5.m.x.1.3n.2s.4.r.1.1.8.2.9.3.1.1.6.2y.3d|3s.3.5.l.12.1.3i.2s.4.t.6.4.l.2v.5.2.38|3t.3.5.k.13.1.3g.2u.4.t.5.5.l.2t.5.2.39|3v.2.5.j.4j.2v.6.13.k.2r.5.3.39|3w.1.6.h.4k.2v.6.15.j.2o.7.3.39|44.g.s.9.a.1.37.2x.6.15.m.14.1.1c.a.2.3a|45.f.r.2.3.7.3g.2y.5.16.i.6.2.10.2.17.e.1.3a|45.g.t.1.5.5.3d.30.4.15.k.5.1.y.5.14.3s|46.f.f.6.h.4.3b.30.4.14.m.4.1.t.a.v.5.1.3v|1b.1.2t.h.d.7.i.4.3b.2z.5.12.o.1.4.s.b.t.6.1.3v|45.h.d.6.k.7.38.2y.6.10.1.1.s.r.d.r.43|1c.2.2r.i.c.6.s.3.1.2.30.30.7.x.u.p.h.p.7.3.3u|1c.1.2t.i.a.7.t.8.2x.30.7.y.u.o.h.p.5.4.3v|48.g.9.8.u.8.2x.2z.7.w.w.n.j.n.6.4.3v|4a.h.1.c.j.4.5.6.1.1.2.1.3.3.2r.31.6.u.x.m.l.n.t.4.37|4d.r.1a.1.2p.31.7.r.z.l.m.o.s.3.38|4e.p.41.32.7.p.10.j.o.p.r.4.37|4h.m.40.33.7.m.14.i.o.3.1.1.1.k.q.4.37|4j.7.1.c.1h.2.2h.33.8.j.16.f.q.4.3.l.p.3.38|4m.2.5.a.1.8.3r.34.6.j.17.e.y.m.n.3.39|4u.i.3c.1.d.35.6.i.19.c.10.m.m.3.39|4v.i.3o.39.4.d.1d.c.10.m.o.1.39|4w.i.3o.39.3.c.1f.b.10.m.n.2.2.1.36|50.d.3q.39.1.1.1.8.1i.b.10.m.m.1.1.1.1.1.1.3.33|53.1.1.8.18.1.2g.3b.1.5.1m.c.10.3.2.h.m.2.4.1.34|55.8.3p.3c.1.2.1p.a.p.1.b.3.2.h.n.1.39|56.7.n.2.31.3c.1r.a.11.3.5.d.o.1.3.2.1.2.31|57.1.2.3.m.2.34.39.f.1.1d.9.p.1.b.3.6.c.q.1.5.1.31|58.1.1.2.k.4.3.4.2x.3b.a.5.1e.8.11.2.7.c.q.2.1.1.1.2.31|59.4.g.e.e.1.2l.39.3.b.1e.8.10.3.7.a.s.1.1.1.35|58.5.g.7.1.b.3.4.2.1.2l.3n.1e.7.12.1.b.4.p.1.7.2.34|59.1.1.3.f.7.2.j.2o.3l.1f.5.2.1.10.1.c.3.o.1.7.1.2.1.33|5c.3.5.4.4.8.2.k.2n.3k.1g.6.1.2.z.3.a.2.o.1.9.1.4.1.30|5d.8.2.2.2.v.2o.3j.1g.3.4.2.y.4.z.1.e.3.2z|5g.3.4.12.2l.3i.1i.2.4.3.y.4.19.7.2z|5h.3.3.13.2l.p.1.2r.1o.3.z.2.18.1.1.1.1.5.2z|5i.1.5.13.2l.o.1.2q.1p.4.z.2.x.1.9.1.3.3.1.1.2z|5p.13.2l.3d.1q.4.10.3.u.2.d.3.31|5p.14.2m.p.5.2h.1q.3.11.4.s.3.d.3.31|5p.1b.2g.k.a.2g.2v.4.r.5.d.1.31|5p.1e.2e.c.1.4.d.2e.2l.4.7.5.p.8.3d|5p.1f.2f.4.o.2d.2n.5.5.6.m.8.3f|5p.1g.3d.26.2o.5.4.6.l.8.3g|5q.1g.3b.1.1.24.2q.5.4.5.9.1.a.8.3h|5p.1h.3e.1g.1.l.2s.5.4.4.j.9.3h|5o.1i.3e.21.2q.1.3.5.3.4.g.d.3g|5n.1k.3d.1z.2x.5.3.4.e.e.k.1.2v|19.1.4c.1m.3b.1z.2z.6.3.2.b.1.2.e.j.1.2w|5m.1m.3b.1x.2y.1.3.7.d.j.5.1.6.1.5.2.2v|5k.1n.3c.1w.30.1.2.7.d.i.4.9.6.2.2v|5k.1n.1.1.3a.1v.35.6.1.1.b.h.k.1.2w|4x.2.k.1m.2.4.38.19.4.1.1.f.37.7.b.h.4.1.f.1.6.1.2p|4x.1.l.1s.1.2.34.19.5.g.38.7.c.g.4.1.6.1.7.3.6.5.3.1.2g|5i.1s.1.5.32.1a.4.g.35.1.3.8.b.e.5.2.1.3.h.6.2k|5i.1r.1.9.30.18.4.g.3a.8.2.1.8.d.6.5.5.1.a.1.3.4.4.2.1.2.2b|5i.21.30.18.4.f.39.1.2.8.a.d.5.6.l.1.7.6.29|5k.23.2x.1o.3f.a.2.1.4.d.5.3.1.2.k.1.1.3.3.b.25|5k.29.2s.1n.3f.9.c.2.1.5.6.3.1.3.7.2.3.4.4.5.1.e.i.1.1k|5i.2d.2r.10.1.l.3g.8.h.2.1.1.6.2.1.3.8.1.7.1.4.1.1.k.20|5i.2e.2r.z.1.k.3i.7.r.2.2.3.o.k.d.1.1.1.1i|5h.2g.2r.y.1.j.3l.5.r.2.2.1.t.i.c.2.1j|5i.2j.2n.y.2.i.1.1.3k.4.r.2.4.1.t.h.a.2.1k|5i.2k.2m.z.1.i.3p.1.1h.1.2.1.7.h.4.6.6.1.1e|5i.2k.2n.1i.3p.4.1g.1.8.i.4.2.9.1.1d|5k.2i.2n.y.2.i.3o.6.4.2.19.1.9.g.h.1.1c|5l.2h.2o.y.1.i.3q.c.1h.g.k.1.19|5l.2h.2o.1h.3t.1.2.a.n.1.9.1.d.c.2.5.i.1.3.1.16|5m.2g.2p.y.1.h.3z.9.f.4.p.3.2.7.5.4.i.2.18|5m.2g.2p.1g.47.1.1.1.1.3.3.4.6.4.r.6.6.4.o.1.12|5n.2e.2p.1h.4p.3.y.1.8.4.2.1.l.1.11|5n.20.2.b.2q.16.1.a.4g.2.6.3.19.5.k.2.12|5o.2c.2r.15.1.b.4n.1.1e.4.1m|5o.1y.2.a.2t.15.1.c.4l.1.25.1.z|5p.29.2u.14.1.c.51.1.1.1.j.2.22|5q.27.2v.15.1.b.5.1.4t.2.3.2.h.2.22|5q.26.2v.15.1.c.h.1.4j.1.1.8.1.1.9.3.22|5r.25.2u.17.1.b.h.1.4i.c.b.3.21|5r.23.2v.18.1.b.h.2.4g.c.b.4.21|f.1.5c.22.2v.18.1.b.f.4.4g.d.a.4.21|5s.22.2v.18.1.b.f.4.48.3.4.d.1.1.9.4.21|5s.22.2u.1m.d.5.46.6.3.c.c.7.1y|5u.20.2u.1l.d.7.45.6.1.f.b.8.16.1.q|5v.9.2.1o.2u.1l.c.6.1.1.44.o.a.8.1x|5x.8.2.1n.2u.1k.9.b.43.1.1.q.8.8.19.1.m.1|5z.1v.2u.1j.a.a.42.1.1.u.5.9.19.1.k.1.2|61.1t.2t.1h.c.b.41.y.4.a.1w|1p.1.4c.1s.2t.1f.e.b.41.1c.1r.2.3|63.1q.2v.1e.e.b.41.1d.1v|63.1q.2w.1c.f.a.41.1e.1v|63.1q.2w.1a.i.9.41.1f.1u|64.1o.2y.17.k.9.3z.1i.1t|64.1n.2z.17.k.8.i.1.3e.1n.1r|64.1n.30.17.i.9.3s.1t.v.1.4.1.p|64.1m.31.17.h.a.e.1.3c.1u.w.1.t|64.1m.32.17.g.9.3q.1x.w.2.r|64.1l.34.16.g.9.3p.1y.y.1.q|63.1l.35.16.g.9.3n.23.1m|63.1g.3a.16.g.8.3p.22.1m|63.1e.3c.16.g.8.3o.24.1l|63.1b.3f.16.g.8.3o.25.1k|63.1a.3g.15.i.6.3p.26.1.1.1h|63.19.3i.11.m.3.3s.25.1.1.1h|63.18.3j.10.4i.26.1i|63.18.3j.10.4g.1.1.26.1i|62.19.3j.10.4h.27.1i|62.19.3k.z.4i.26.1i|62.19.3k.y.4j.27.1h|62.19.3l.x.4k.19.1.w.1h|61.19.3n.v.4l.19.1.w.1h|61.18.3p.t.4n.25.1h|61.17.3q.s.4o.25.1h|61.14.1.2.3r.r.4o.24.1i|61.14.3u.q.4p.24.1i|61.14.3v.o.4r.23.1i|61.13.3w.n.4s.r.6.16.1i|61.13.3x.l.4t.o.c.12.1j|61.12.3x.k.4v.j.i.10.1k|61.12.3x.j.4w.h.l.6.1.r.1l|60.11.40.f.4y.h.n.4.1.s.1l|60.r.1.9.41.6.56.9.w.2.2.r.1m|60.s.3.4.44.1.5c.5.y.1.3.1.1.p.1m|5z.u.aw.o.19.2.c|5z.u.as.2.3.m.1b.2.b|5y.w.ax.l.1d.1.a|5y.x.ax.k.1d.1.1.1.8|5x.x.ay.k.1d.3.8|5x.w.b0.i.1f.3.2.2.3|5x.v.b3.6.1.5.1i.8.3|5x.s.d0.7.4|5y.l.d5.6.6|5x.n.d5.5.6|5x.m.d7.3.7|5w.n.bi.1.1o.3.7|5w.i.bn.8.1b.2.1.5.8|5x.1.1.f.bo.7.1a.6.b|5w.1.1.j.bm.5.1b.5.c|5w.1.1.g.2.1.bm.5.1a.5.d|5v.2.1.g.bq.2.1a.5.f|7.1.5q.f.d1.8.e|5y.f.cz.7.h|5v.1.1.g.cy.7.i|5w.e.d0.8.i|5x.c.d1.7.j|5u.2.1.c.d2.5.k|5u.g.dq|5v.h.do|5v.1.1.f.do|5u.h.dp|5u.g.dq|5u.f.7l.1.1.1.63|5t.f.ds|5t.1.1.c.dt|5u.c.du|5u.1.1.a.du|5w.a.i.4.d8|5u.1.1.9.1.1.dt|5x.1.1.3.1.4.dt|5y.2.1.1.1.4.dt|5x.2.1.2.2.5.dr|61.1.3.5.1o.1.c1|63.1.1.9.1.1.1j.1.c0|66.1.1.2.dq|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|k0|6t.1.1.3.d2|6m.1.2.3.d8|6j.1.2.4.2.1.d7|6g.2.1.4.dd|6g.4.dg|6f.5.dg|6a.1.2.6.1.1.69.a.2i.9.a.7.x.7.2.2.2g|68.1.2.5.69.1.3.c.1w.10.3.b.f.8.5.n.18.1.x|66.2.1.5.6c.k.1e.1o.3.7.3.1c.1z|6a.3.65.16.v.3h.1.4.1v|6a.4.5z.1j.i.3s.1u|6a.5.1.1.5.1.57.2.d.1m.h.42.1.2.2.3.1e|60.4.6.8.1.1.59.5.9.1o.f.4j.17|5t.1.6.5.2.c.4d.1.x.8.1.1.3.1n.e.4o.14|64.2.2.b.3j.1.5.1.9.1.7.1.5.1.4.1.e.2.8.21.a.4x.12|5u.3.5.5.2.b.34.1.4.2.e.e.1.e.4.3.2.2.7.2a.6.4z.1.a.q|5z.8.2.d.2t.3.3.3.d.3s.6.5e.n|5t.6.1.8.2.c.2r.4e.7.5k.i|4f.7.1.2.1c.1.1.4.3.d.2q.4e.2.1.2.5k.k|4a.1.m.1.4.1.16.e.2k.1.2.4g.2.5o.k|4a.c.3.2.1.5.2.6.3.1.a.3.6.3.1.1.7.g.2.2.2g.4m.1.5j.q|2z.1.5.5.10.4.1.10.2.9.2.u.28.1.9.a4.s|36.4.c.3.3.2.j.27.2a.1.b.a0.u|2g.3.d.8.5.f.5.2.l.22.1.1.2g.a1.2.1.w|28.1r.5.9.6.1x.2j.a0.11|1z.4f.2a.ad.z|1q.5.1.4b.29.al.z|1m.2.1.2.6.3t.a.1.2a.ar.y|18.8.5.1.4.2.5.3u.2f.ax.6.1.q|17.h.1.49.25.b1.5.1.q|1f.3y.1.9.1m.b.g.b5.1.1.1.2.q|x.2.d.41.5.5.i.4.y.a.j.az.1.3.x|v.8.h.3x.k.4.3.2.x.f.d.5.8.al.13|11.5.l.41.i.2.u.g.m.1.1.1.a.ab.14|1n.45.j.1.9.4.c.i.t.ai.16|1q.43.7.3.f.6.b.a.s.aw.13|1a.50.1f.b8.13|1g.4x.1a.be.z|1h.4v.9.2.d.g.5.bh.y|1f.54.b.cf.r|i.b.h.5b.5.cl.p|o.iz.d|w.j3.1|0.o.i.iu|0.k0|0.k0|0.k0|0.k0|0.k0|0.k0|0.k0|0.k0|0.k0|0.k0";
  // ==== EARTH_RLE_720_END ====
  const EARTH_W = 720, EARTH_H = 360;
  let EARTH_LAND = null;   // Uint8Array(720*360) 0/1 海陆位图
  let EARTH_DIST = null;   // Int16Array(720*360)：正=内陆深度，负=离岸距离（1/16 度）

  function initEarthData() {
    if (EARTH_LAND) return;
    const land = new Uint8Array(EARTH_W * EARTH_H);
    const rows = EARTH_RLE_720.split("|");
    let pos = 0;
    for (let r = 0; r < EARTH_H && r < rows.length; r++) {
      const runs = rows[r].split(".");
      let val = 0;
      for (let k = 0; k < runs.length && pos < land.length; k++) {
        const n = parseInt(runs[k], 36) || 0;
        if (val) land.fill(1, pos, Math.min(land.length, pos + n));
        pos += n;
        val ^= 1;
      }
    }
    // Chamfer 8 邻域距离变换（经度方向环绕）：1 步 = 0.5°，对角 ≈ 1.414 步
    const N = EARTH_W * EARTH_H;
    const INF = 30000;
    const mag = new Int16Array(N);
    for (let y = 0; y < EARTH_H; y++) {
      for (let x = 0; x < EARTH_W; x++) {
        const i = y * EARTH_W + x;
        const v = land[i];
        const xl = x === 0 ? EARTH_W - 1 : x - 1;
        const xr = x === EARTH_W - 1 ? 0 : x + 1;
        const diff = (xx, yy) => yy >= 0 && yy < EARTH_H && land[yy * EARTH_W + xx] !== v;
        let d = INF;
        if (diff(xl, y) || diff(xr, y) || diff(x, y - 1) || diff(x, y + 1)) d = 8;
        else if (diff(xl, y - 1) || diff(xr, y - 1) || diff(xl, y + 1) || diff(xr, y + 1)) d = 11;
        mag[i] = d;
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < EARTH_H; y++) {
        for (let x = 0; x < EARTH_W; x++) {
          const i = y * EARTH_W + x;
          let m = mag[i];
          const xl = x === 0 ? EARTH_W - 1 : x - 1;
          const xr = x === EARTH_W - 1 ? 0 : x + 1;
          m = Math.min(m, mag[y * EARTH_W + xl] + 8);
          if (y > 0) {
            const up = (y - 1) * EARTH_W;
            m = Math.min(m, mag[up + x] + 8, mag[up + xl] + 11, mag[up + xr] + 11);
          }
          mag[i] = m;
        }
      }
      for (let y = EARTH_H - 1; y >= 0; y--) {
        for (let x = EARTH_W - 1; x >= 0; x--) {
          const i = y * EARTH_W + x;
          let m = mag[i];
          const xl = x === 0 ? EARTH_W - 1 : x - 1;
          const xr = x === EARTH_W - 1 ? 0 : x + 1;
          m = Math.min(m, mag[y * EARTH_W + xr] + 8);
          if (y < EARTH_H - 1) {
            const dn = (y + 1) * EARTH_W;
            m = Math.min(m, mag[dn + x] + 8, mag[dn + xl] + 11, mag[dn + xr] + 11);
          }
          mag[i] = m;
        }
      }
    }
    const dist = new Int16Array(N);
    for (let i = 0; i < N; i++) dist[i] = land[i] ? mag[i] : -mag[i];
    EARTH_LAND = land;
    EARTH_DIST = dist;
  }

  function earthGeoUV(x, y, z) {
    const geo = vec3ToGeo(x, y, z);
    const lat = geo[0], lon = geo[1];
    return [((lon / TAU) + 0.5) * EARTH_W - 0.5, (0.5 - lat / Math.PI) * EARTH_H - 0.5];
  }

  function earthWrapX(x) { return ((x % EARTH_W) + EARTH_W) % EARTH_W; }
  function earthClampY(y) { return y < 0 ? 0 : y >= EARTH_H ? EARTH_H - 1 : y; }

  // 双线性海陆采样：返回 [0,1]，>=0.5 为陆地（禁止再叠加 fBm 破坏海岸线）
  function sampleEarthLand(x, y, z) {
    initEarthData();
    const uv = earthGeoUV(x, y, z);
    const u = uv[0], v = uv[1];
    const x0 = Math.floor(u), y0 = Math.floor(v);
    const fx = u - x0, fy = v - y0;
    const xa = earthWrapX(x0), xb = earthWrapX(x0 + 1);
    const ya = earthClampY(y0), yb = earthClampY(y0 + 1);
    const c00 = EARTH_LAND[ya * EARTH_W + xa], c10 = EARTH_LAND[ya * EARTH_W + xb];
    const c01 = EARTH_LAND[yb * EARTH_W + xa], c11 = EARTH_LAND[yb * EARTH_W + xb];
    return lerp(lerp(c00, c10, fx), lerp(c01, c11, fx), fy);
  }

  // 有符号海岸距离（度）：正数=内陆深度，负数=离岸距离
  function earthDistDeg(x, y, z) {
    initEarthData();
    const uv = earthGeoUV(x, y, z);
    const xi = earthWrapX(Math.round(uv[0]));
    const yi = earthClampY(Math.round(uv[1]));
    return EARTH_DIST[yi * EARTH_W + xi] / 16;
  }

  function smoothstep(a, b, x) {
    const t = clamp((x - a) / (b - a || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // 纬度环球面：环数 ≈ sqrt(N·π/4)，每环粒子数 ∝ cos(lat)，起始相位按黄金角错开。
  function latRingSphere(N, jitter = 0.15, seed = 1) {
    const out = new Float32Array(N * 3);
    const rand = createSeededRandom(seed);
    const rings = Math.max(1, Math.round(Math.sqrt(N * Math.PI / 4)));
    const weights = new Float32Array(rings);
    const counts = new Int32Array(rings);
    let totalW = 0;
    for (let r = 0; r < rings; r++) {
      const lat = -Math.PI / 2 + (r + 0.5) * Math.PI / rings;
      const w = Math.max(0.02, Math.cos(lat));
      weights[r] = w;
      totalW += w;
    }
    let assigned = 0;
    for (let r = 0; r < rings; r++) {
      const c = Math.max(1, Math.floor(N * weights[r] / totalW));
      counts[r] = c;
      assigned += c;
    }
    let rem = N - assigned;
    for (let r = 0; rem > 0; r = (r + 1) % rings) { counts[r]++; rem--; }
    for (let r = 0; rem < 0; r = (r + 1) % rings) {
      if (counts[r] > 1) { counts[r]--; rem++; }
    }
    let idx = 0;
    const dLat = Math.PI / rings;
    for (let r = 0; r < rings; r++) {
      const lat0 = -Math.PI / 2 + (r + 0.5) * dLat;
      const n = counts[r];
      const dLon = TAU / n;
      const phase = (r * GOLDEN_ANGLE) % TAU;
      for (let j = 0; j < n; j++) {
        const lon = phase + j * dLon + (rand() - 0.5) * jitter * dLon;
        const lat = clamp(lat0 + (rand() - 0.5) * jitter * dLat, -Math.PI / 2, Math.PI / 2);
        const cl = Math.cos(lat);
        out[idx * 3] = cl * Math.sin(lon);
        out[idx * 3 + 1] = -Math.sin(lat);
        out[idx * 3 + 2] = cl * Math.cos(lon);
        idx++;
      }
    }
    return out;
  }

  function sphDir(lat, lon) {
    const cl = Math.cos(lat);
    return [cl * Math.sin(lon), -Math.sin(lat), cl * Math.cos(lon)];
  }

  function tangentFrame(c) {
    let ex = -c[2], ey = 0, ez = c[0];
    let el = Math.hypot(ex, ey, ez);
    if (el < 1e-5) { ex = 1; ey = 0; ez = 0; el = 1; }
    ex /= el; ey /= el; ez /= el;
    // north = c × east
    const nx = c[1] * ez - c[2] * ey;
    const ny = c[2] * ex - c[0] * ez;
    const nz = c[0] * ey - c[1] * ex;
    return { ex, ey, ez, nx, ny, nz };
  }

  function spherePoint(c, frame, rho, theta) {
    const cr = Math.cos(rho), sr = Math.sin(rho);
    const ct = Math.cos(theta), st = Math.sin(theta);
    const tx = ct * frame.ex + st * frame.nx;
    const ty = ct * frame.ey + st * frame.ny;
    const tz = ct * frame.ez + st * frame.nz;
    return [c[0] * cr + tx * sr, c[1] * cr + ty * sr, c[2] * cr + tz * sr];
  }

  // 按权重把 total 精确分配到 n 个桶（每桶至少 minEach），用于 Luna 坑环 / 辐射纹预算切分。
  function allocateCounts(weights, total, minEach = 1) {
    const n = weights.length;
    const counts = new Array(n).fill(0);
    if (!n) return counts;
    let sumW = 0;
    for (let i = 0; i < n; i++) sumW += weights[i];
    if (sumW <= 0) sumW = n;
    let used = 0;
    const frac = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const raw = (total * weights[i]) / sumW;
      const base = Math.max(minEach, Math.floor(raw));
      counts[i] = base;
      used += base;
      frac[i] = raw - Math.floor(raw);
    }
    let guard = 0;
    while (used < total && guard++ < total * 4 + 1000) {
      let best = 0, bestScore = -1;
      for (let i = 0; i < n; i++) {
        const score = ((weights[i] || 1e-6) * (1 + frac[i])) / (counts[i] + 1);
        if (score > bestScore) { bestScore = score; best = i; }
      }
      counts[best]++; used++;
    }
    guard = 0;
    while (used > total && guard++ < total * 4 + 1000) {
      let worst = -1, worstScore = Infinity;
      for (let i = 0; i < n; i++) {
        if (counts[i] <= minEach) continue;
        const score = (weights[i] || 1e-6) / counts[i];
        if (score < worstScore) { worstScore = score; worst = i; }
      }
      if (worst < 0) break;
      counts[worst]--; used--;
    }
    return counts;
  }

  // 3D Sérsic (n≈4) 径向采样表，用于 Astra 核球。
  function makeSersicSampler(n = 4, re = 0.18, rmax = 0.62) {
    const bins = 1024;
    const cdf = new Float64Array(bins + 1);
    const p = 1 - 0.6097 / n + 0.05463 / (n * n);
    const b = 2 * n - 1 / 3 + 4 / (405 * n);
    let sum = 0;
    for (let i = 0; i < bins; i++) {
      const r = ((i + 0.5) / bins) * rmax;
      const rho = Math.pow(r, -p) * Math.exp(-b * Math.pow(r / re, 1 / n));
      sum += rho * r * r;
      cdf[i + 1] = sum;
    }
    for (let i = 1; i <= bins; i++) cdf[i] /= sum;
    return function (u) {
      u = clamp(u, 0, 0.999999);
      let lo = 0, hi = bins;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] <= u) lo = mid; else hi = mid;
      }
      return ((lo + 0.5) / bins) * rmax;
    };
  }

  // 斐波那契球：N 个近似均匀分布的球面点（用于米粒/超米粒中心）。
  function fibSphere(N) {
    const out = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const y = 1 - (i + 0.5) * 2 / N;
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      const th = GOLDEN_ANGLE * i;
      out[i * 3] = Math.cos(th) * rad;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = Math.sin(th) * rad;
    }
    return out;
  }

  // 切平面抖动斐波那契球：破坏机械网格，用于太阳米粒/超米粒的有机 Voronoi 中心。
  function jitteredFibSphere(N, offset, seed) {
    const pts = fibSphere(N);
    const rand = createSeededRandom(seed);
    const out = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const px0 = pts[i * 3], py0 = pts[i * 3 + 1], pz0 = pts[i * 3 + 2];
      const fr = tangentFrame([px0, py0, pz0]);
      const ang = Math.sqrt(rand()) * offset;
      const psi = rand() * TAU;
      const dx = Math.cos(psi), dy = Math.sin(psi);
      let nx = px0 + (fr.ex * dx + fr.nx * dy) * ang;
      let ny = py0 + (fr.ey * dx + fr.ny * dy) * ang;
      let nz = pz0 + (fr.ez * dx + fr.nz * dy) * ang;
      const l = Math.hypot(nx, ny, nz) || 1;
      out[i * 3] = nx / l; out[i * 3 + 1] = ny / l; out[i * 3 + 2] = nz / l;
    }
    return out;
  }

  // 球面点集的 3D 网格加速，用于最近/次近中心查询（d² 返回）。
  function makeNearestGrid(points, cell) {
    const n = points.length / 3;
    const inv = 1 / cell;
    const map = new Map();
    for (let i = 0; i < n; i++) {
      const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
      const k = (Math.floor(x * inv) + 32) + (Math.floor(y * inv) + 32) * 64 + (Math.floor(z * inv) + 32) * 4096;
      let arr = map.get(k);
      if (!arr) { arr = []; map.set(k, arr); }
      arr.push(i);
    }
    return {
      nearest(x, y, z) {
        const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
        let d1 = 1e9, d2 = 1e9;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const arr = map.get((cx + dx + 32) + (cy + dy + 32) * 64 + (cz + dz + 32) * 4096);
              if (!arr) continue;
              for (let a = 0; a < arr.length; a++) {
                const j = arr[a] * 3;
                const ex = points[j] - x, ey = points[j + 1] - y, ez = points[j + 2] - z;
                const dd = ex * ex + ey * ey + ez * ez;
                if (dd < d1) { d2 = d1; d1 = dd; }
                else if (dd < d2) { d2 = dd; }
              }
            }
          }
        }
        return [d1, d2];
      }
    };
  }

  // 与 tiltPt 完全一致的列主序 mat3（预计算常量，避免每帧分配 Float32Array）。
  function tiltMatrix(tiltX, tiltZ) {
    const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
    const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
    return new Float32Array([
      cz, sz, 0,
      -sz * cx, cz * cx, sx,
      sz * sx, -cz * sx, cx
    ]);
  }
  const TILT_OMNI = tiltMatrix(0.96, -0.34);
  const TILT_ASTRA = tiltMatrix(0.92, -0.34);
  const TILT_ID = tiltMatrix(0, 0);


  // Omni 总览稀疏水印库：OpenAI 参与攻关的前沿数学公式 + 前沿物理难题 + 生物/化学极简符号
  const STEM_BANK = [
    { tag: "MATH", color: "#93c5fd", items: [
      "e^(iπ) + 1 = 0", "∫_∂Ω ω = ∫_Ω dω", "ζ(s) = ∑ n^(-s)", "∇×(∇f) = 0",
      "∇·(∇×F) = 0", "det(A - λI) = 0", "A = UΣVᵀ", "f̂(ξ) = ∫ f(x)e^(-2πixξ)dx",
      "ℒ{f}(s) = ∫₀^∞ f(t)e^(-st)dt", "P(A|B) = P(B|A)P(A)/P(B)", "∫_M K dA = 2πχ(M)", "V - E + F = 2",
      "a² + b² = c²", "lim(1+1/n)^n = e", "∑_{k=0}^∞ x^k/k! = e^x", "Γ(n) = (n-1)!",
      "B(x,y) = Γ(x)Γ(y)/Γ(x+y)", "∂u/∂x = ∂v/∂y", "∮_C f(z)dz = 2πi ∑Res", "|f(z)| ≤ M/R^n",
      "d²y/dx² + ω²y = 0", "∇²u = 0", "∂u/∂t = α∇²u", "∂²u/∂t² = c²∇²u",
      "‖x+y‖ ≤ ‖x‖ + ‖y‖", "⟨x,y⟩² ≤ ‖x‖²‖y‖²", "E[X] = ∫ x f(x)dx", "Var(X) = E[X²] - (E[X])²",
      "σ(X+Y) ≤ σ(X)+σ(Y)", "Φ(x) = ½[1+erf(x/√2)]", "X ~ 𝒩(μ, σ²)", "P(X=k) = λ^k e^(-λ)/k!",
      "C(n,k) = n!/(k!(n-k)!)", "F_n = F_{n-1} + F_{n-2}", "φ = (1+√5)/2", "π = 4∑(-1)^k/(2k+1)",
      "∫_{-∞}^∞ e^(-x²)dx = √π", "δ(x) = ∫ e^(2πikx)dk", "ds² = g_{μν}dx^μ dx^ν", "R_{μν} - ½Rg_{μν}",
      "∇_X Y - ∇_Y X = [X,Y]", "π₁(S¹) ≅ ℤ", "H_n(X; ℤ)", "Ker(T) ⊕ Im(T)",
      "dim(V) = null(T)+rank(T)", "tr(AB) = tr(BA)", "det(AB) = det(A)det(B)", "exp(A) = ∑ A^k/k!",
      "d(e^X) = e^X dX", "J_{ij} = ∂f_i/∂x_j", "H_{ij} = ∂²f/∂x_i∂x_j", "∇f(x*) = 0",
      "L(x,λ) = f(x) + λg(x)", "x_{n+1} = x_n - f(x_n)/f'(x_n)", "‖Tx - Ty‖ ≤ k‖x - y‖", "∀ε>0 ∃δ>0",
      "ℝ ≇ ℕ (Cantor)", "ℵ₀ < 2^{ℵ₀}", "G ≅ G/N ⋊ N", "|G| = |H|·[G:H]",
      "a^{p-1} ≡ 1 (mod p)", "φ(n) = n∏(1-1/p)", "gcd(a,b) = ax + by", "x ≡ a_i (mod m_i)",
      "ζ(2) = π²/6", "ζ(4) = π⁴/90", "∑ 1/p = ∞", "π(x) ~ x/ln(x)",
      "sin²θ + cos²θ = 1", "e^(iθ) = cosθ + i sinθ", "sinh²x - cosh²x = -1", "tan(α±β)",
      "κ = |r'×r''|/|r'|³", "τ = (r'×r'')·r'''/|r'×r''|²", "∮ F·dr = ∬ (∇×F)·dS", "∭ (∇·F)dV = ∯ F·dS",
      "∫∫ f(x,y)dxdy", "f(a+h) = ∑ f^(n)(a)h^n/n!", "R_n(x) = f^(n+1)(ξ)h^(n+1)/(n+1)!", "dy/dx + P(x)y = Q(x)",
      "W(y₁,y₂) ≠ 0", "J_ν(x) Bessel", "P_n(x) Legendre", "H_n(x) Hermite",
      "L_n(x) Laguerre", "T_n(cosθ) = cos(nθ)", "σ(A) ⊂ ℂ", "‖A‖₂ = σ_max(A)",
      "κ(A) = ‖A‖‖A⁻¹‖", "A = QR", "A = LDLᵀ", "∇·(D∇u) = ∂u/∂t",
      "I(A) = inf P(ω)", "μ(A∪B) = μ(A)+μ(B)", "L^p(Ω), 1≤p≤∞", "(L^p)* ≅ L^q",
      "‖f*g‖₁ ≤ ‖f‖₁‖g‖₁", "f*g(t) = ∫ f(τ)g(t-τ)dτ", "Cov(X,Y) = E[(X-μ_X)(Y-μ_Y)]", "ρ = Cov(X,Y)/(σ_Xσ_Y)",
      "χ² = ∑(O_i-E_i)²/E_i", "θ̂_MLE = argmax ℓ(θ)", "I(θ) = -E[∂²ℓ/∂θ²]", "Var(θ̂) ≥ 1/I(θ)",
      "p-value < α", "dX_t = μdt + σdW_t", "df = (∂_tf + μ∂_xf + ½σ²∂²_xf)dt + σ∂_xf dW_t", "W_t ~ 𝒩(0,t)",
      "dim_H(F) = ln N / ln(1/r)", "z_{n+1} = z_n² + c", "SL(2,ℝ)", "SU(2) → SO(3)",
      "GL(n,ℂ)"
    ] },
    { tag: "PHYS", color: "#fde68a", items: [
      "G_{μν} + Λg_{μν} = (8πG/c⁴)T_{μν}", "r_s = 2GM/c²", "E = mc²", "E² = (pc)² + (m₀c²)²",
      "iℏ ∂ψ/∂t = Ĥψ", "(iγ^μ∂_μ - m)ψ = 0", "Δx·Δp ≥ ℏ/2", "ΔE·Δt ≥ ℏ/2",
      "E = hν = ℏω", "λ = h/p", "∇·E = ρ/ε₀", "∇·B = 0",
      "∇×E = -∂B/∂t", "∇×B = μ₀J + μ₀ε₀∂E/∂t", "F = q(E + v×B)", "F = Gm₁m₂/r²",
      "T² = (4π²/GM)a³", "v_esc = √(2GM/R)", "v_orb = √(GM/r)", "S = k_B ln Ω",
      "dS ≥ δQ/T", "dU = TdS - PdV", "F = U - TS", "G = H - TS",
      "η_Carnot = 1 - T_c/T_h", "j* = σT⁴", "λ_max·T = b (Wien)", "B_ν(T) = (2hν³/c²)/(e^(hν/kT)-1)",
      "T_H = ℏc³/(8πGMk_B)", "γ = 1/√(1 - v²/c²)", "Δt = γΔt₀", "L = L₀/γ",
      "p = γmv", "ℒ = T - V", "d/dt(∂ℒ/∂q̇) - ∂ℒ/∂q = 0", "δ∫ ℒ dt = 0",
      "q̇ = ∂H/∂p, ṗ = -∂H/∂q", "{f,g}_PB", "[x̂, p̂] = iℏ", "⟨A⟩ = ⟨ψ|Â|ψ⟩",
      "P(x) = |ψ(x)|²", "Ĥ|n⟩ = E_n|n⟩", "E_n = ℏω(n + ½)", "E_n = -13.6 eV / n²",
      "L²|l,m⟩ = ℏ²l(l+1)|l,m⟩", "S_z = ±½ℏ", "ℒ_QED = ψ̄(iγ^μD_μ - m)ψ - ¼F_{μν}F^{μν}", "F_{μν} = ∂_μA_ν - ∂_νA_μ",
      "SU(3)×SU(2)×U(1)", "α = e²/(4πε₀ℏc) ≈ 1/137", "ρ(∂v/∂t + v·∇v) = -∇p + μ∇²v", "P + ½ρv² + ρgh = const",
      "Re = ρvL/μ", "c = 1/√(μ₀ε₀)", "n₁sinθ₁ = n₂sinθ₂", "I = I₀cos²θ",
      "d sinθ = mλ", "θ_R ≈ 1.22 λ/D", "z = Δλ/λ₀", "v = H₀·d",
      "Ω_m + Ω_Λ = 1", "a(t) ~ t^(2/3)", "ρ_c = 3H₀²/(8πG)", "L_Edd = 4πGMm_pc/σ_T",
      "B_eff = μ₀nI", "Φ_B = ∬ B·dA", "ε = -dΦ_B/dt", "V = IR",
      "P = I²R", "Q = CV", "U = ½CV²", "U_L = ½LI²",
      "ω₀ = 1/√(LC)", "Z = R + i(ωL - 1/ωC)", "τ = r × F", "L = Iω",
      "K_rot = ½Iω²", "p = mv", "J = ∫ F dt", "W = ∫ F·dr",
      "P = dW/dt = F·v", "F_s = -kx", "T = 2π√(m/k)", "T_pend = 2π√(L/g)",
      "f' = f(v±v_o)/(v∓v_s)", "β = 10 log₁₀(I/I₀)", "ΔL = αL₀ΔT", "Q = mcΔT",
      "PV = Nk_BT", "v_rms = √(3k_BT/m)", "λ_mfp = 1/(√2 nσ)", "J = -D∇n",
      "q = -k∇T", "σ_E = ne²τ/m", "E_F = (ℏ²/2m)(3π²n)^(2/3)", "f(E) = 1/(e^((E-μ)/kT)+1)",
      "n(E) = 1/(e^(E/kT)-1)", "ΔG_cond = ΔE_gap", "Φ₀ = h/(2e)", "ξ_BCS = ℏv_F/(πΔ)",
      "R_K = h/e²", "K_J = 2e/h", "m_P = √(ℏc/G)", "l_P = √(ℏG/c³)",
      "t_P = √(ℏG/c⁵)", "T_P = √(ℏc⁵/(Gk_B²))", "N_A = 6.022×10²³", "c = 299,792,458 m/s",
      "ℏ = 1.054×10⁻³⁴ J·s", "G = 6.674×10⁻¹¹", "e = 1.602×10⁻¹⁹ C"
    ] },
    { tag: "CHEM", color: "#f9a8d4", items: [
      "PV = nRT", "(P + a(n/V)²)(V - nb) = nRT", "ΔG = ΔH - TΔS", "ΔG° = -RT ln K_eq",
      "ΔG = ΔG° + RT ln Q", "k = A·e^(-E_a/RT)", "ln(k₂/k₁) = (E_a/R)(1/T₁ - 1/T₂)", "E_cell = E° - (RT/nF)ln Q",
      "pH = -log₁₀[H⁺]", "pH + pOH = 14", "pH = pK_a + log([A⁻]/[HA])", "K_w = [H⁺][OH⁻] = 10⁻¹⁴",
      "K_sp = [A^m+]^n [B^n-]^m", "A = ε·l·c", "nλ = 2d sinθ", "m = (Q·M)/(z·F)",
      "π = iMRT", "ΔT_b = iK_b m", "ΔT_f = iK_f m", "P_A = x_A P_A°",
      "C = k_H·P", "t_{1/2} = ln2 / k", "1/[A] = 1/[A]₀ + kt", "ln[A] = ln[A]₀ - kt",
      "ΔH_rxn = ∑ΔH_f°(prod) - ∑ΔH_f°(react)", "μ_i = (∂G/∂n_i)_{T,P}", "F = C - P + 2", "1s² 2s² 2p⁶ 3s² 3p⁶",
      "sp³ (109.5°)", "sp² (120°)", "sp (180°)", "VSEPR: AX₄E₂",
      "C₆H₆ (D₆h 芳香环)", "4n + 2 π 电子 (Hückel)", "R/S 构型 (CIP)", "E/Z 异构",
      "S_N2 (构型翻转)", "S_N1 (碳正离子)", "E1 / E2 消除", "Diels-Alder [4+2]",
      "Wittig: R₂C=O → R₂C=CR'₂", "Grignard: R-MgX", "Friedel-Crafts 酰基化", "Aldol 缩合",
      "Claisen 酯缩合", "Suzuki-Miyaura 偶联", "Heck 反应", "Click: CuAAC 三唑",
      "Na⁺ + Cl⁻ → NaCl", "2H₂ + O₂ → 2H₂O", "N₂ + 3H₂ ⇌ 2NH₃", "CH₄ + 2O₂ → CO₂ + 2H₂O",
      "CaCO₃ ⇌ CaO + CO₂", "Fe₂O₃ + 3CO → 2Fe + 3CO₂", "Cu²⁺ + 2e⁻ → Cu", "MnO₄⁻ + 8H⁺ + 5e⁻",
      "Cr₂O₇²⁻ + 14H⁺ + 6e⁻", "H₂SO₄ / HNO₃ / HCl", "CH₃COOH ⇌ CH₃COO⁻ + H⁺", "NH₃ + H₂O ⇌ NH₄⁺ + OH⁻",
      "EDTA⁴⁻ 六齿螯合", "[Fe(CN)₆]³⁻ / [Fe(CN)₆]⁴⁻", "Δ_o > P (低自旋)", "d²sp³ 八面体杂化",
      "Jahn-Teller 畸变", "HOMO - LUMO 能隙", "σ / π / δ 分子轨道", "BO = ½(n_b - n_a)",
      "ψ = c₁φ₁ + c₂φ₂", "R = 8.314 J/(mol·K)", "F = 96,485 C/mol", "1 mol = 6.022×10²³",
      "K_p = K_c(RT)^Δn", "η_langmuir = KP/(1+KP)", "BET 等温吸附", "Z_eff = Z - S (Slater)",
      "IE₁ < IE₂ < IE₃", "χ_Pauling (F = 3.98)", "pK_a(H₂O) = 15.7", "δ(¹H-NMR) ppm",
      "ν̃ = 1/(2πc)√(k/μ)", "IR: C=O ~1715 cm⁻¹", "IR: O-H ~3300 cm⁻¹", "m/z (质谱分子离子)",
      "R_f = d_spot / d_solv", "T_g / T_m (玻璃化)", "M_w / M_n (PDI)", "ΔS_mix = -nR∑x_i ln x_i",
      "γ = (∂G/∂A)_{T,P}", "ΔP = 2γ/r (Laplace)", "ζ-potential", "CMC 临界胶束浓度",
      "TiO₂ 光催化", "Pt/C 氢析出", "LiFePO₄ / LiCoO₂", "CO₂RR → CH₃OH",
      "MOF-5 / ZIF-8", "Graphene sp² 晶格", "C₆₀ (I_h 对称)", "SiO₂ 四面体网络"
    ] },
    { tag: "BIO", color: "#6ee7b7", items: [
      "DNA → mRNA → Protein", "A ≡ T / G ≡ C", "5' → 3' 聚合方向", "p² + 2pq + q² = 1",
      "v = V_max[S]/(K_m + [S])", "1/v = (K_m/V_max)(1/[S]) + 1/V_max", "dN/dt = rN(1 - N/K)", "dx/dt = αx - βxy",
      "dy/dt = δxy - γy", "6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂", "C₆H₁₂O₆ + 6O₂ → 6CO₂ + 6H₂O + ~32 ATP", "ATP + H₂O → ADP + P_i (ΔG°' = -30.5 kJ/mol)",
      "NAD⁺ + H⁺ + 2e⁻ → NADH", "FAD + 2H⁺ + 2e⁻ → FADH₂", "Δp = Δψ - 59ΔpH", "E_ion = (RT/zF)ln([X]_out/[X]_in)",
      "V_m = (RT/F)ln((P_K[K]o+P_Na[Na]o)/(P_K[K]i+P_Na[Na]i))", "C_m dV/dt = I - ∑g_i(V - E_i)", "3Na⁺(out) / 2K⁺(in)", "Ca²⁺ 突触囊泡融合",
      "AUG (Met 起始密码子)", "UAA / UAG / UGA (终止)", "tRNA 反密码子摆动", "30S + 50S = 70S",
      "40S + 60S = 80S", "CRISPR-Cas9 (sgRNA + PAM)", "PCR: 95°C → 55°C → 72°C", "Taq DNA Polymerase",
      "RNA Pol II (TATA box)", "Spliceosome (GU-AG)", "H3K4me3 / H3K27ac", "5-mC DNA 甲基化",
      "CpG 岛表观调控", "miRNA / siRNA (RISC)", "NF-κB 信号通路", "MAPK / ERK 级联",
      "PI3K / AKT / mTOR", "Wnt / β-catenin", "JAK / STAT 转导", "GPCR → G_αs → cAMP → PKA",
      "IP₃ / DAG → PKC", "RTK 二聚化自磷酸化", "Bcl-2 / Bax → Caspase-3", "p53 → p21 (G1/S 阻滞)",
      "CDK1 / Cyclin B (M 期)", "MHC-I (CD8⁺ T)", "MHC-II (CD4⁺ T)", "IgG / IgM / IgA / IgE",
      "V(D)J 基因重排", "TLR4 → MyD88", "NLRP3 炎性小体", "IFN-γ / TNF-α / IL-6",
      "PD-1 / PD-L1 检查点", "Glycolysis (Hexokinase)", "PFK-1 限速酶", "Pyruvate → Acetyl-CoA",
      "Citrate → Isocitrate (TCA)", "Rubisco (Calvin Cycle)", "RuBP + CO₂ → 2×3-PGA", "PSII (P680) → PSI (P700)",
      "F₀F₁-ATP Synthase", "Cytochrome c 氧化酶", "Hemoglobin S 曲线 (Hill n≈2.8)", "Bohr 效应 (CO₂ / H⁺)",
      "2,3-BPG 变构调节", "Aquaporin 水通道", "GLUT4 胰岛素转位", "Clathrin 网格蛋白内吞",
      "SNARE 膜融合复合体", "Ubiquitin-Proteasome", "Autophagy (LC3-II)", "Mitochondrial mtDNA (16.5 kb)",
      "Telomere (TTAGGG)_n", "Hayflick 极限", "iPSC (OSKM 四因子)", "AlphaFold pLDDT",
      "Ramachandran (φ, ψ)", "α-Helix (3.6 res/turn)", "β-Sheet 氢键网络", "LD₅₀ / EC₅₀ / IC₅₀",
      "K_d = k_off / k_on", "AUC / C_max / t_{1/2}", "R₀ = β·τ·c", "SIR: dS/dt = -βSI",
      "dI/dt = βSI - γI", "dR/dt = γI", "Shannon H' = -∑ p_i ln p_i", "Simpson D = 1 - ∑ p_i²",
      "NPP = GPP - R_a", "10% 营养级能量传递", "C₃ / C₄ / CAM 途径", "CRISPRa / CRISPRi",
      "scRNA-seq (UMAP)", "ATAC-seq 染色质开放", "Hi-C TAD 拓扑域", "GWAS Manhattan (p < 5×10⁻⁸)",
      "eQTL 顺式调控", "F_ST 群体分化", "dN / dS 选择压", "CRISPR-Cas12a",
      "RNA-seq TPM"
    ] },
    { tag: "INFO", color: "#c4b5fd", items: [
      "H(X) = -∑ p(x) log₂ p(x)", "H(X,Y) = H(X) + H(Y|X)", "I(X;Y) = H(X) - H(X|Y)", "D_KL(P‖Q) = ∑ P(x) log(P(x)/Q(x))",
      "C = B log₂(1 + S/N)", "H(X) ≤ log₂|𝒳|", "f_s ≥ 2 f_max (Nyquist)", "X[k] = ∑ x[n]e^(-i2πkn/N)",
      "FFT: O(N log N)", "P =? NP", "NP-Complete (SAT)", "M = (Q, Σ, Γ, δ, q₀, F)",
      "Halting Problem 不可判定", "(λx.M)N → M[x:=N]", "Y = λf.(λx.f(xx))(λx.f(xx))", "Church-Turing 论题",
      "T(n) = aT(n/b) + f(n)", "O(1) < O(log n) < O(n) < O(n log n) < O(n²)", "Quicksort E[O(n log n)]", "Dijkstra: O((V+E)log V)",
      "A*: f(n) = g(n) + h(n)", "Bellman-Ford O(VE)", "Floyd-Warshall O(V³)", "Dinic Max-Flow",
      "KMP Prefix π[i]", "Suffix Automaton (SAM)", "Segment Tree O(log n)", "Fenwick BIT",
      "Union-Find α(n)", "Skip List O(log n)", "B+ Tree 磁盘索引", "LSM-Tree Compaction",
      "Bloom Filter: k = (m/n)ln2", "HyperLogLog", "Count-Min Sketch", "Consistent Hashing",
      "CAP: Consistency / Availability / Partition", "PACELC 定理", "Raft (Leader/Term/Log)", "Paxos Prepare/Promise",
      "2PC / 3PC 事务", "MVCC 快照隔离", "Vector Clock V_i[j]", "CRDT (CvRDT / CmRDT)",
      "Byzantine Fault 3f+1", "RSA: c ≡ m^e mod n", "ed ≡ 1 (mod φ(n))", "ECDSA / Ed25519",
      "Diffie-Hellman g^{ab} mod p", "AES-256-GCM", "SHA-256 (Merkle-Damgård)", "HMAC(K,m)",
      "zk-SNARKs", "Attention(Q,K,V) = softmax(QKᵀ/√d_k)V", "LayerNorm(x + Sublayer(x))", "RoPE 旋转位置编码",
      "FlashAttention IO-Aware", "CrossEntropy = -∑ y_i log ŷ_i", "θ_{t+1} = θ_t - η∇L(θ_t)", "AdamW (m_t, v_t)",
      "LoRA: W₀ + ΔW = W₀ + BA", "MoE Top-k Gating", "KV-Cache PagedAttention", "Backprop: δ^l = ((W^{l+1})ᵀδ^{l+1}) ⊙ σ'(z^l)",
      "BatchNorm(x)", "Dropout(p)", "VAE ELBO = E[log p(x|z)] - D_KL(q‖p)", "DDPM: x_t = √ᾱ_t x₀ + √(1-ᾱ_t)ε",
      "Flow Matching v_θ(x_t, t)", "GAN: min_G max_D V(D,G)", "Q(s,a) ← r + γ max Q(s',a')", "V^π(s) = E[∑ γ^t R_t]",
      "PPO Clip(r_t, 1-ε, 1+ε)Â_t", "DPO Loss", "MCTS UCB1 = Q + c√(ln N/n)", "Kalman Gain K_k = P Hᵀ(H P Hᵀ + R)⁻¹",
      "SVD / PCA 降维", "t-SNE / UMAP", "k-means EM 迭代", "SVM: max 2/‖w‖",
      "XGBoost: L + ∑Ω(f_k)", "TCP Congestion (AIMD)", "QUIC 0-RTT", "HTTP/3 + TLS 1.3",
      "BGP AS-Path", "DNS Recursive Query", "epoll / io_uring", "CAS Compare-And-Swap",
      "Lock-Free RingBuffer", "SIMD AVX-512", "CUDA Warp 32-Thread", "LLVM SSA IR",
      "GC Mark-Sweep / ZGC", "WebGL2 GLSL ES 3.00", "Ray-Marching SDF", "Qubit |ψ⟩ = α|0⟩ + β|1⟩",
      "Shor's Algorithm O((log N)³)", "Grover O(√N)", "Reed-Solomon FEC", "LDPC Parity Check"
    ] }
  ];

  // 四大天体多语种水印：主环绕（中 / 英 / 拉丁） + 弥散微字（日 / 法 / 希等）
  const BODY_INSCRIPTIONS = {
    luna: {
      primary: ["静谧月海", "Mare Tranquillitatis", "Silent Crescent"],
      diffuse: ["静かな月", "Clair de Lune", "Σελήνη", "Selene"],
      phys: ["g_L = 1.62 m/s²", "r_orbit = 384,400 km", "T_sid = 27.32 d"]
    },
    terra: {
      primary: ["蔚蓝家园", "Terra Mater", "Pale Blue Dot"],
      diffuse: ["青い惑星", "Planète Bleue", "Γαῖα", "Gaia"],
      phys: ["v_esc = 11.186 km/s", "ε = 23.44°", "a = 1.000 AU"]
    },
    sun: {
      primary: ["炽热恒星", "Sol Invictus", "Solar Photosphere"],
      diffuse: ["灼熱の太陽", "Soleil", "Ἥλιος", "Helios"],
      phys: ["L_☉ = 3.828×10²⁶ W", "T_eff = 5,772 K", "4¹H → ⁴He + 2e⁺ + 2ν_e"]
    },
    astra: {
      primary: ["仙女座星系", "Nebula Andromedae", "Island Universe"],
      diffuse: ["アンドロメダ", "Galaxie Spirale", "Κόσμος", "Cosmos"],
      phys: ["v(r) ≈ √(GM(<r)/r)", "D ≈ 2.54 Mly", "M_vir ~ 10¹² M_☉"]
    },
    omni: {
      primary: ["万象天球", "Systema Mundi", "Celestial Matrix"],
      diffuse: ["Harmonia Mundi", "宇宙の階層", "Κόσμος"],
      phys: ["T² = (4π² / GM) a³", "ds² = g_{μν} dx^μ dx^ν", "G_{μν} + Λg_{μν} = κT_{μν}"]
    }
  };

  // 左上角物理大题推导演算序列（双击左键展开）
  const DERIVATION_CHAINS = [
    [
      "01  ℒ = ½ m (ṙ² + r² φ̇²) + G M m / r",
      "02  d/dt (∂ℒ/∂φ̇) = 0  ⇒  L = m r² φ̇ = const",
      "03  r̈ - r φ̇² = -G M / r²",
      "04  u = 1/r  ⇒  d²u/dφ² + u = G M m² / L²",
      "05  r(φ) = p / (1 + e cos φ)",
      "06  T² = (4 π² / G M) a³   ∎"
    ],
    [
      "01  ds² = -(1 - r_s/r)c²dt² + (1 - r_s/r)⁻¹dr² + r²dΩ²",
      "02  r_s = 2 G M / c²",
      "03  u = r_s / r  ⇒  d²u/dφ² + u = 3/2 u²",
      "04  b_crit = (3√3 / 2) r_s ≈ 2.598 r_s",
      "05  Δφ_weak ≈ 2 r_s / b = 4 G M / (c² b)   ∎"
    ]
  ];

  const CELESTIAL_PROFILES = {
    luna: {
      id: "luna", name: "Luna", codexModel: "luna",
      spectralClass: "50 km · Stratosphere",
      description: "低延迟局部编辑、快速 diff 与轻量终端循环。",
      scene: "12–30万多阶灰度撞击坑微粒球",
      telemetry: "50 km · #4258B8 · Earthshine",
      distLabel: "50 km",
      bgStops: ["#28356b", "#151c3c", "#060812"],
      bgRGB: [[0.16, 0.21, 0.42], [0.08, 0.11, 0.24], [0.02, 0.03, 0.07]],
      light: { x: -0.82, y: -0.24, z: 0.52 },
      dotColor: "#cbd5e1",
      emissive: false,
      rimColor: [186, 204, 245],
      glowColor: "rgba(165, 180, 252, 0.14)",
      axialTilt: -0.08,
      spinSpeed: 0.08
    },
    terra: {
      id: "terra", name: "Terra", codexModel: "terra",
      spectralClass: "400 km · Low Orbit",
      description: "日常工程主力：重构、测试生成、仓库级改动。",
      scene: "晨昏散射海陆球 + 镜面反光 + 卫星",
      telemetry: "400 km · #174480 · Rayleigh",
      distLabel: "400 km",
      bgStops: ["#123162", "#0b1c3d", "#040814"],
      bgRGB: [[0.07, 0.19, 0.38], [0.04, 0.11, 0.24], [0.015, 0.03, 0.08]],
      light: { x: -0.82, y: -0.30, z: 0.48 },
      dotColor: "#34d399",
      emissive: false,
      rimColor: [96, 215, 185],
      glowColor: "rgba(52, 211, 153, 0.16)",
      axialTilt: -0.30,
      spinSpeed: 0.16
    },
    sun: {
      id: "sun", name: "Sol", codexModel: "sun",
      spectralClass: "G2V · HDR 光球沸腾",
      description: "全谱旗舰综合：高输出、长上下文、日冕级并发节奏。",
      scene: "12–30万实时沸腾光球 + HDR日冕",
      telemetry: "G2V · 5,778 K · ACES HDR",
      distLabel: "1.00 AU",
      bgStops: ["#1c1020", "#0d0914", "#040308"],
      bgRGB: [[0.11, 0.06, 0.12], [0.05, 0.035, 0.08], [0.015, 0.012, 0.03]],
      dotColor: "#fbbf24",
      emissive: true,
      rimColor: [255, 200, 120],
      glowColor: "rgba(255, 180, 72, 0.36)",
      axialTilt: -0.12,
      spinSpeed: 0.12
    },
    astra: {
      id: "astra", name: "Astra", codexModel: "astra",
      spectralClass: "1,344 ly · Orion & Pleiades",
      description: "深层多步推理、架构设计与形式化验证。",
      scene: "12–30万羽化微粒混合星云 · ACES",
      telemetry: "1,344 ly · #5E387E · ACES HDR",
      distLabel: "1,344 ly",
      bgStops: ["#291a4b", "#17143a", "#080814"],
      bgRGB: [[0.16, 0.10, 0.29], [0.09, 0.08, 0.23], [0.03, 0.03, 0.08]],
      dotColor: "#e879f9",
      mode: "cluster",
      emissive: true,
      rimColor: [244, 114, 182],
      glowColor: "rgba(232, 121, 249, 0.18)",
      axialTilt: 0.20,
      spinSpeed: 0.018
    },
    omni: {
      id: "omni",
      name: "Omni",
      subtitle: "万象混元坐标系 · 525 学科符号",
      scene: "双尺度太阳系 + M31 远景 + 数理化生信全息",
      sceneKey: "omni",
      mode: "omni",
      telemetry: "525 STEM · KEPLERIAN",
      spectralClass: "Multi-Scale Coordinate Matrix",
      accentRGB: "125, 211, 252",
      accentHex: "#7dd3fc",
      dotColor: "#7dd3fc",
      bgRGB: [[0.05, 0.08, 0.16], [0.03, 0.04, 0.09], [0.01, 0.01, 0.03]],
      emissive: true,
      rimColor: [125, 211, 252],
      glowColor: "rgba(125, 211, 252, 0.16)",
      axialTilt: 0.22,
      spinSpeed: 0.06
    }
  };

  const QUALITY_PRESETS = {
    low:    { bgStars: 900,  bodyCount: 120000, clusterCount: 120000, dprCap: 1.0,  frameMs: 1000 / 60, bokeh: 0.5 },
    medium: { bgStars: 1300, bodyCount: 160000, clusterCount: 160000, dprCap: 1.15, frameMs: 1000 / 60,  bokeh: 0.8 },
    high:   { bgStars: 1800, bodyCount: 195000, clusterCount: 195000, dprCap: 1.25, frameMs: 1000 / 60,  bokeh: 1.0 },
    ultra:  { bgStars: 3200, bodyCount: 300000, clusterCount: 300000, dprCap: 1.5,  frameMs: 1000 / 60,  bokeh: 1.2 }
  };

  /* ------------------------------ WebGL 着色器 ------------------------------ */

  const PARTICLE_VS = `#version 300 es
precision highp float;
in vec3 aPos;
    in vec3 aCol;
    in vec4 aMeta; // x=alpha, y=size, z=layer, w=flag(0=land/gas, 1=ocean/dust, 2=city/star, 3=heroStar)
    in vec4 aOrbit; // x=a, y=e (negative = pattern-locked dust), z=theta0, w=M0; x==0 => legacy path

    uniform float uYaw;
    uniform float uPitch;
    uniform float uCloudSpin;
    uniform float uTime;
    uniform float uFocus;
    uniform float uRadius;
    uniform vec2  uAnchor;
    uniform vec2  uRes;
    uniform vec4  uBh;
    uniform vec4  uBhParams;
    uniform float uPointScale;
    uniform float uBhTime;
    uniform float uRainbow;
    uniform float uCluster;
    uniform float uEggTime;
    uniform vec3  uLight;
    uniform float uLunaOpp; // 月球冲日增亮（离满月相位角越近越亮）
    uniform float uLunaMineral; // 0=阴灰白月色（默认）, 1=NASA 增强色矿物彩蛋
    uniform int   uMode; // 0=astra, 1=sun, 2=terra, 3=luna
    uniform vec2 uTaskNebula; // independent mix and time
    uniform vec4 uCrown; // envelope, orbital time, device scale, flare age
    uniform float uLayerPass; // 0=solid/gas pass, 1=dust/additive, 2=stars/aurora, 3=heroStars, -1=all
    uniform mat3  uTilt;
    uniform float uOrbitV0;
    uniform float uPatternSpeed;
    uniform vec2  uTransit; // x=转场进度 p；y=0 无 / 1 旧星体消融 / 2 新星体凝形

    out vec3  vCol;
    out float vAlpha;
    out float vSoft;
    out float vStarSpike;

    float hash31(vec3 p) {
      return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
    }

    // 倾斜椭圆轨道（Lin–Shu 密度波）：平坦自转曲线 + 恒定图案转速。
    // e < 0 表示随图案一起转动的尘埃带，不自行公转。
    vec3 orbitPos(float oa, float eSigned, float th0, float M0, float time, out float Eout) {
      float e = abs(eSigned);
      float omega = eSigned < 0.0 ? 0.0 : uOrbitV0 / max(oa, 0.05);
      float M = M0 + omega * time;
      float E = M;
      for (int i = 0; i < 3; i++) {
        E -= (E - e * sin(E) - M) / max(0.08, 1.0 - e * cos(E));
      }
      Eout = E;
      float ex = oa * cos(E);
      float ey = oa * (1.0 - e) * sin(E);
      float ang = th0 + uPatternSpeed * time;
      float ca = cos(ang), sa = sin(ang);
      float gx = ex * ca - ey * sa;
      float gz = ex * sa + ey * ca;
      float seed = hash31(vec3(oa * 13.0, M0 * 7.0, e * 3.0));
      float gy = (seed - 0.5) * 0.035 * (0.35 + oa * 0.55);
      if (eSigned < 0.0) gy *= 0.45;
      return uTilt * vec3(gx, gy, gz);
    }

    // A partial, inclined ring. Deterministic seeds keep the filaments coherent
    // as stars orbit through the crest, without another particle buffer.
    float crownSeed(uint x) {
      x ^= x >> 16u; x *= 0x7feb352du;
      x ^= x >> 15u; x *= 0x846ca68bu;
      x ^= x >> 16u;
      return float(x) * (1.0 / 4294967296.0);
    }

    void drawCrown() {
      uint id = uint(gl_VertexID) * 7u;
      float t = uCrown.y;
      float a = crownSeed(id), b = crownSeed(id+1u), c = crownSeed(id+2u);
      float l = crownSeed(id+3u), type = crownSeed(id+4u);
      float phase = crownSeed(id+5u)*6.2831853;
      float size = clamp(min(uRes.x/1150.0, uRes.y/630.0),.78,1.8);
      float apex = max(0.218*uRes.y, min(114.0, uRes.y*.29));
      vec2 screen = vec2(uRes.x*.5,apex);
      if (gl_VertexID == 0) {
        // Anamorphic four-point flare just above the horizon.
        screen.y -= 18.0*size;
        vCol = vec3(1.0,1.8,3.0);
        vAlpha = uCrown.x*(1.0 + .18*sin(2.4*t) + .55*exp(-5.0*abs(uCrown.w-1.2)));
        vStarSpike = 2.0;
        gl_PointSize = clamp(154.0*size*uCrown.z,84.0,280.0);
      } else {
        // Recycle stars outside the viewport so the arc never drifts off screen.
        float angle = mod(a*2.45 + (t-4.5)*(.009+.011*b),2.45)-1.225;
        float radius = max(.64*uRes.x,.76*uRes.y);
        float cs = cos(angle), sn = sin(angle);
        float density = exp(-2.15*angle*angle);
        float width = (type < .65 ? 10.0 : (type < .91 ? 29.0 : 88.0))*size;
        float sigma = sqrt(-2.0*log(max(.00001,c)));
        float z = sigma*cos(phase+t*.09)*width;
        float dy = sigma*sin(phase+t*.09)*width;
        float filament = sin(angle*19.0-t*.35+floor(b*4.0)*1.56);
        float perspective = 1.0 + z/(radius*2.2);
        screen.x += sn*radius*perspective;
        screen.y += (.89*uRes.y*(1.0-cs)+dy+filament*size*4.2)*perspective;
        float pulse = 1.0+.27*sin(t*(1.0+b*2.2)+phase);
        float wave = exp(-9.0*abs(abs(angle)-(uCrown.w-1.2)*.43));
        float hot = clamp(.54*density+.84*b-.23-.16*abs(dy)/width,0.0,1.0);
        vec3 ice = mix(vec3(.045,.17,.82),vec3(.98,1.16,1.42),hot*hot);
        ice = mix(ice,vec3(1.45,.78,.34),step(.974,b));
        vCol = ice * (.52+.65*density);
        float gain = (.23+.77*density)*pulse*(1.0+.5*wave);
        vAlpha = uCrown.x*gain*(.086+1.02*pow(l,4.0));
        vStarSpike = 0.0;
        float diameter = (1.24+2.36*pow(l,4.0))*perspective*size;
        if (type > .9984) {
          diameter = (5.5+11.0*l)*size;
          vStarSpike = 1.0;
          vAlpha = uCrown.x*(.32+l)*pulse;
        }
        gl_PointSize = clamp(diameter*uCrown.z,1.0,42.0);
      }
      vSoft = .72;
      gl_Position = vec4((screen/uRes-.5)*vec2(2.0,-2.0),0,1);
    }

    // Independent emission pass for all five bodies, including the crown.
    void drawTaskNebula() {
      uint seed = uint(gl_VertexID)*5u+1u;
      float t = uTaskNebula.y, amount = uTaskNebula.x;
      float r = pow(crownSeed(seed),.69);
      float a = crownSeed(seed+1u)*6.2831853;
      float dust = crownSeed(seed+2u);
      float z = crownSeed(seed+3u)-.5;
      float theta = a + 2.8*r + .115*t/(.46+r) + .22*sin(3.0*a+2.0*r);
      float drift = .085*sin(3.0*theta+t*.41+6.0*r);
      vec2 p = vec2(cos(theta),.53*sin(theta))*(r+drift);
      p.y += .21*sin(p.x*3.8+.24*t)+z*.22-.29*p.x;
      float size = min(uRes.x*.165,uRes.y*.245);
      vec2 scr = vec2(.796,.285)*uRes + p*size*mix(.32,1.0,amount);
      float hue = fract(.46*r + .17*sin(2.8*theta+.43*t) + .12*z + .043*t + .35);
      vec3 palette[5] = vec3[5](vec3(.10,.64,1.),vec3(.51,.24,1.),
        vec3(1.,.23,.55),vec3(1.,.61,.12),vec3(.12,.94,.74));
      float band = hue*5.0;
      int i = int(floor(band));
      vCol = mix(palette[i],palette[(i+1)%5],smoothstep(.08,.92,fract(band)));
      float w = (1.0-smoothstep(.55,1.0,r))*(.65+.35*cos(a*4.0+r*10.0));
      bool star = dust>.952;
      vSoft = star ? .68 : 1.65;
      vStarSpike = 0.0;
      vAlpha = amount*w*(star ? .82 : .058)*(.88+.12*sin(t+a*7.0));
      gl_PointSize = clamp((star ? 1.65 : 3.2+dust*6.5)*uCrown.z*size/185.0,1.0,17.0);
      gl_Position = vec4((scr/uRes-.5)*vec2(2.0,-2.0),0,1);
    }

    void main() {
      if (uLayerPass == 5.0) { drawTaskNebula(); return; }
      if (uLayerPass == 4.0) { drawCrown(); return; }
      float layer = aMeta.z;
      if (uLayerPass >= 0.0 && abs(layer - uLayerPass) > 0.4) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        return;
      }

      vec3 p = aPos;
      float orbE = 0.0;
      float clRipple = 0.0;
      if (uMode == 2 && layer > 0.5 && layer < 1.5) {
        // 云层按纬度环流带相对表面漂移：信风 -1、西风 +1.6、极地东风 -0.6
        float clat = asin(clamp(-aPos.y, -1.0, 1.0));
        float alat = abs(clat);
        float band = mix(-1.0, 1.6, smoothstep(0.52, 0.60, alat));
        band = mix(band, -0.6, smoothstep(0.98, 1.06, alat));
        float ang = uTime * 0.025 * band;
        float cs = cos(ang), sn = sin(ang);
        p.xz = vec2(p.x * cs + p.z * sn, p.z * cs - p.x * sn);
      } else if (uMode == 2 && layer > 1.5) {
        // 极光帘幕的缓慢呼吸由亮度与轻微形变承担，不改变轨道。
        float ang = atan(p.z, p.x);
        float wave = 0.5 * (sin(ang * 6.0 - uTime * 1.7 + p.y * 5.0) + cos(ang * 3.0 + uTime * 1.1));
        p.y += wave * 0.004;
      } else if (uMode == 0) {
        if (aOrbit.x > 0.0) {
          p = orbitPos(aOrbit.x, aOrbit.y, aOrbit.z, aOrbit.w, uTime, orbE);
        } else {
          // 兼容旧路径：无轨道数据的核球/主星保持差动旋转
          const float cxT = 0.605820, sxT = 0.795601; // cos(0.92), sin(0.92)
          const float czT = 0.942755, szT = -0.333487; // cos(-0.34), sin(-0.34)
          float gx = p.x * czT + p.y * szT;
          float y1 = p.y * czT - p.x * szT;
          float gy = y1 * cxT + p.z * sxT;
          float gz = p.z * cxT - y1 * sxT;

          float rDisk = length(vec2(gx, gz));
          float pHash = hash31(aPos * 17.3);
          float diffOmega = (0.12 / (0.30 + rDisk)) + (pHash - 0.5) * 0.052;
          float dAng = uTime * diffOmega;
          float cd = cos(dAng), sd = sin(dAng);
          vec2 rotXZ = vec2(gx * cd - gz * sd, gz * cd + gx * sd);
          float rJit = 1.0 + cos(uTime * 0.52 + pHash * 6.2831) * 0.022;
          gx = rotXZ.x * rJit;
          gz = rotXZ.y * rJit;
          gy += sin(uTime * 0.65 + pHash * 6.2831 + rDisk * 3.1) * (0.012 + rDisk * 0.026);
          if (uCluster > 0.5) {
            float thCl = atan(gz, gx);
            float angWarp = 0.12 * smoothstep(0.20, 0.70, rDisk) * sin(thCl * 3.0 - uTime * 0.25);
            float wPhase = rDisk * 11.5 - uTime * 1.45 + angWarp;
            float rip1 = sin(wPhase);
            float rip2 = sin(rDisk * 22.0 - uTime * 2.25 + 0.9);
            float ripEnv = exp(-rDisk * 0.24) * smoothstep(0.02, 0.14, rDisk);
            float ripW = (rip1 * 0.76 + rip2 * 0.24) * ripEnv;
            vec2 rDir2 = vec2(gx, gz) / max(rDisk, 1e-4);
            gx += rDir2.x * ripW * 0.036;
            gz += rDir2.y * ripW * 0.036;
            gy += ripW * 0.070;
            clRipple = clamp(0.5 + 0.5 * rip1, 0.0, 1.0) * (0.45 + 0.55 * smoothstep(0.02, 0.16, rDisk)) * exp(-rDisk * 0.16);
          }

          float ry1 = gy * cxT - gz * sxT;
          float rz1 = gz * cxT + gy * sxT;
          p = vec3(gx * czT - ry1 * szT, ry1 * czT + gx * szT, rz1);
        }
      } else if (uMode == 1) {
        // Sol 差速自转：ω(φ) 比例 14.71 : −2.39 : −1.78，赤道约 90 秒一圈。
        // 正立坐标系 x=cl·sin(lon), z=cl·cos(lon)：lon' = lon + ang => x' = x·cs + z·sn, z' = z·cs − x·sn
        float slat = asin(clamp(-aPos.y, -1.0, 1.0));
        float s2 = sin(slat); s2 *= s2;
        float omega = 1.0 - 0.1625 * s2 - 0.1210 * s2 * s2;
        float ang = uTime * (6.2831853 / 90.0) * omega;
        float cs = cos(ang), sn = sin(ang);
        p.xz = vec2(p.x * cs + p.z * sn, p.z * cs - p.x * sn);
        if (layer > 0.5) {
          float pulse = 1.0 + 0.035 * sin(uTime * 1.2 + dot(p, vec3(4.0, 5.0, 3.0)));
          p *= pulse;
        }
      }

      float cy = cos(uYaw), sy = sin(uYaw);
      float cp = cos(uPitch), sp = sin(uPitch);
      float x1 = p.x * cy - p.z * sy;
      float z1 = p.z * cy + p.x * sy;
      float y2 = p.y * cp - z1 * sp;
      float z2 = z1 * cp + p.y * sp;

      if (uMode != 0 && layer < 0.5 && z2 < -0.02) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        return;
      }
      if (uMode == 2 && layer > 0.5 && layer < 1.5 && z2 < -0.04) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        return;
      }
      if (uMode == 2 && layer > 1.5 && aMeta.w > 1.5 && aMeta.w < 3.0 && z2 < -0.01) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        return;
      }

      float camD = 3.2;
      float persp = camD / max(0.4, camD - z2);
      vec2 scr = uAnchor + vec2(x1, y2) * uRadius * persp;
      float bhHeat = 0.0;
      float bhVisibility = 1.0;
      if (uBh.z > 0.01) {
        vec2 center = uBh.xy*uRes;
        vec2 offset = (scr/uRes-uBh.xy)*uRes;
        float distancePx = length(offset);
        float rsPx = 11.5*uBh.z*max(0.4, uBhParams.x);
        float field = uBh.z*clamp(uBhParams.y, 0.25, 2.5)*pow((rsPx*3.2)/(distancePx+rsPx*2.6), 0.72);
        float swirl = field*(0.42+0.12*sin(uBhTime*0.35-distancePx/(rsPx*3.5)));
        mat2 rot = mat2(cos(swirl), sin(swirl), -sin(swirl), cos(swirl));
        vec2 pulled = rot*offset*(1.0-clamp(field*0.26, 0.0, 0.55));
        vec2 viewXY = (center+pulled-uAnchor)/max(uRadius*persp, 0.001);
        x1 = viewXY.x;
        y2 = viewXY.y;
        scr = uAnchor+vec2(x1, y2)*uRadius*persp;
        float accretion = 1.0-smoothstep(rsPx*1.8, rsPx*6.0, length(pulled));
        bhHeat = field*accretion*0.42*max(0.1, uBhParams.z);
        bhVisibility = mix(1.0, smoothstep(rsPx*1.8, rsPx*2.8, length(pulled)), uBh.z);
      }
      if (uTransit.y > 0.5) {
        vec2 txRel = scr - uAnchor;
        float txLen = max(length(txRel), 1.0);
        vec2 txDir = txRel / txLen;
        vec2 txTan = vec2(-txDir.y, txDir.x);
        float txHash = hash31(aPos * 5.1);
        float rowSnapY = (floor(scr.y / 12.6) + 0.5) * 12.6 - scr.y;
        if (uTransit.y < 1.5) {
          // 离场元素和谐分解：轻微外散切向旋流 + 贴齐水平源码行纹
          float dp = smoothstep(0.02, 0.44, uTransit.x);
          float dpE = dp * dp * (3.0 - 2.0 * dp);
          float strata = smoothstep(0.12, 0.44, uTransit.x);
          scr += (txDir * uRadius * 0.10 + txTan * uRadius * 0.085 * (txHash - 0.5)) * dpE
               + vec2((txHash - 0.46) * uRadius * 0.52, rowSnapY * 0.82) * strata;
        } else {
          // 入场元素从源码行纹与涟漪态错峰 Hermite 收敛入精确晶格
          float conv = smoothstep(0.48 + 0.10 * txHash, 0.82 + 0.08 * txHash, uTransit.x);
          conv = conv * conv * (3.0 - 2.0 * conv);
          float invC = 1.0 - conv;
          float rl = length(txRel) / max(uRadius, 1.0);
          float wave = sin(rl * 8.0 - uTransit.x * 22.0 + txHash * 6.2831853);
          scr += (txDir * uRadius * (0.08 + 0.04 * wave) + txTan * uRadius * 0.07 * (txHash - 0.5)) * invC * (0.45 + 0.55 * txHash)
               + vec2((txHash - 0.5) * uRadius * 0.36, rowSnapY * 0.68) * (invC * invC);
        }
      }
      vec2 ndc = (scr / uRes) * 2.0 - 1.0;
      ndc.y = -ndc.y;

      float depthZ = clamp((1.5 - z2) / 3.5, 0.0, 1.0);
      gl_Position = vec4(ndc, depthZ, 1.0);

      vec3 col = aCol;
      float alpha = aMeta.x * (1.0 - uFocus * 0.18);
      float ptSize = aMeta.y * persp * (1.0 + uFocus * 0.55) * max(0.5, uPointScale);
      vSoft = 1.0;
      vStarSpike = 0.0;

      if (uMode == 0) {
        // Astra M31 倾斜旋涡星系：分辨率自适应羽化 + 微分开普勒旋转
        float dprScale = clamp(min(uRes.x, uRes.y) / 760.0, 1.0, 2.2);
        float flag = aMeta.w;
        // 2.5 密度波实时着色：恒星进入旋臂压缩区（crest 高）时变蓝发亮，离开后恢复暖黄/淡银蓝
        if (aOrbit.x > 0.0 && aOrbit.y > 0.0 && (layer < 0.5 || (layer > 1.5 && layer < 2.5))) {
          float crest = clamp(-sin(2.0 * orbE), 0.0, 1.0);
          float shock = smoothstep(0.25, 0.78, crest);
          float armW = smoothstep(0.10, 0.16, abs(aOrbit.y));
          // H-II 玫瑰结沿旋臂周期性成团（随轨道相位移动），其余为炽蓝年轻星族
          float hii = smoothstep(0.60, 0.88, 0.5 + 0.5 * sin(orbE * 2.0 + aOrbit.x * 19.0 + aOrbit.z * 7.0));
          vec3 young = mix(vec3(0.14, 0.42, 1.0), vec3(1.0, 0.24, 0.56), hii);
          col = mix(col, young, clamp(shock * armW * 1.35, 0.0, 1.0));
          alpha *= mix(1.0, 0.20 + 1.22 * pow(crest, 1.6), armW);
        }
        if (flag > 2.5) {
          vSoft = 1.65;
          vStarSpike = 1.0;
          ptSize *= dprScale * (1.0 + 0.06 * sin(uTime * 1.7 + aPos.x * 11.0));
        } else if (flag > 1.5) {
          vSoft = 0.80;
          ptSize *= clamp(dprScale * 0.85, 1.0, 1.65);
          alpha *= (0.86 + 0.14 * sin(uTime * 2.0 + aPos.x * 17.0 + aPos.z * 13.0));
          if (uCluster > 0.5) {
            vSoft = 0.42;
            float crest = pow(clRipple, 1.55);
            col = mix(col * 0.90, vec3(0.99, 0.995, 1.0), crest * 0.72);
            alpha *= (0.56 + 1.05 * crest);
            ptSize *= (0.88 + 0.36 * crest);
          }
        } else if (layer > 0.5 && layer < 1.5) {
          vSoft = 2.6;
          ptSize *= dprScale;
        } else {
          float dof = abs(z2) * 0.28 + uFocus * 0.45;
          ptSize *= dprScale * (1.0 + dof * 0.32);
          alpha *= (1.0 - clamp(dof * 0.12, 0.0, 0.34));
          vSoft = 3.0;
        }
      } else if (uMode == 1) {
        // Sol: 物理临边昏暗 I(μ)=1-u(1-μ)，炽白金内核 + 边缘偏红 + 米粒呼吸
        if (layer < 0.5) {
          float mu = clamp(z2, 0.0, 1.0);
          float limb = 1.0 - 0.65 * (1.0 - mu);
          float granPulse = 1.0 + 0.08 * sin(uTime * 0.3 + hash31(aPos) * 6.2831853);
          float gain = limb * granPulse * 1.24;
          vec3 hotCore = mix(col, vec3(1.16, 1.06, 0.88), pow(mu, 1.8) * 0.42);
          col = vec3(
            min(1.55, hotCore.r * gain),
            min(1.38, hotCore.g * gain * (0.82 + 0.18 * mu)),
            min(1.26, hotCore.b * gain * (0.58 + 0.42 * mu))
          );
          alpha = 0.98;
        } else {
          vSoft = 1.75;
        }
      } else if (uMode == 2 && layer < 0.5) {
        // Terra 地表：晨昏线暖橙散射 + 海面 Blinn-Phong 镜面反光
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float lit = max(0.0, ndl);
        col *= 0.07 + lit * 0.98;
        float term = exp(-pow(ndl * 9.0, 2.0)) * (0.4 + 0.6 * (1.0 - clamp(z2, 0.0, 1.0)));
        col += vec3(0.95, 0.42, 0.14) * term * 0.20;
        if (aMeta.w > 0.5 && aMeta.w < 1.5 && lit > 0.02) {
          vec3 H = normalize(uLight + vec3(0.0, 0.0, 1.0));
          float spec = pow(max(0.0, dot(N, H)), 42.0);
          col += vec3(0.75, 0.88, 1.0) * spec * 0.65;
        }
      } else if (uMode == 2 && layer > 0.5 && layer < 1.5) {
        // Terra 云层：独立光照分支（昼白 0.95 / 晨昏暖金 / 夜面低 alpha 压暗不发光）
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float day = smoothstep(-0.08, 0.14, ndl);
        float lit = clamp(ndl, 0.0, 1.0);
        vec3 cloudDay = vec3(0.95, 0.96, 0.98) * (0.30 + 0.70 * lit);
        float duskW = exp(-pow((ndl - 0.03) / 0.11, 2.0));
        vec3 cloudCol = mix(cloudDay, vec3(1.0, 0.62, 0.36), duskW * 0.75);
        cloudCol = mix(vec3(0.055, 0.065, 0.09), cloudCol, day);
        col = cloudCol;
        alpha *= mix(0.22, 1.0, day);
      } else if (uMode == 2 && layer > 1.5) {
        // Terra 夜灯 / 极光 / 大气薄壳与气辉
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float flag = aMeta.w;
        if (flag > 1.5 && flag < 3.0) {
          // 城市群 / 城际光带 / 城镇暗灯：黄昏逐盏亮起 + 缓慢呼吸
          float h = hash31(aPos * 19.7);
          float night = smoothstep(0.05 + h * 0.08, -0.11 + h * 0.08, ndl);
          vec3 lc = flag < 2.2 ? vec3(1.12, 0.82, 0.46) : (flag < 2.6 ? vec3(0.98, 0.87, 0.66) : vec3(0.88, 0.82, 0.70));
          col = lc;
          float breathe = 1.0 + 0.06 * sin(uTime * 0.42 + h * 6.2831853);
          alpha = clamp(aMeta.x * 1.28, 0.0, 1.0) * night * breathe;
          vSoft = 0.72;
        } else if (flag > 3.5) {
          float night = smoothstep(0.05, -0.18, ndl);
          float h = clamp((length(aPos) - 1.01) / 0.04, 0.0, 1.0);
          vec3 aur = mix(vec3(0.25, 1.0, 0.62), vec3(0.72, 0.28, 0.95), smoothstep(0.15, 0.85, h));
          float wave = 0.72 + 0.28 * sin(uTime * 0.8 + aPos.x * 6.0 + aPos.z * 4.0);
          col = aur;
          alpha = aMeta.x * night * wave * (0.72 + 0.28 * h);
          vSoft = 1.55;
        } else {
          float rproj = length(vec2(x1, y2));
          float path = 1.0 / sqrt(max(0.045, 1.0 - rproj * rproj));
          float limb = min(3.2, path);
          float term = exp(-pow(ndl * 4.5, 2.0));
          vec3 blue = vec3(0.38, 0.66, 1.0);
          vec3 orange = vec3(1.0, 0.58, 0.28);
          float nightF = smoothstep(0.05, -0.15, ndl);
          col = mix(blue, orange, clamp(term * 0.85, 0.0, 1.0));
          col += vec3(0.30, 0.88, 0.52) * 0.035 * nightF; // 夜面翡翠绿气辉
          alpha = aMeta.x * limb * (0.65 + 0.55 * max(0.0, ndl)) * 1.6;
          vSoft = 2.2;
        }
      } else if (uMode == 3 && layer < 0.5) {
        // Luna: Lommel–Seeliger 月面反射 + 柔和晨昏线 + 坑沿低角度阳光高光 + 冷灰蓝地照暗面
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float mu0 = max(0.0, ndl);
        float mu = max(0.0, z2);
        float ls = (2.0 * mu0) / (mu0 + mu + 1e-3);
        float term = smoothstep(-0.06, 0.10, ndl);
        float rimHi = 1.0;
        if (aMeta.w > 0.5) {
          // 仅在低角度晨昏带 [-0.02, 0.20] 柔和提亮坑沿 1.32×；满月几乎不显白圈
          float rimWin = smoothstep(-0.02, 0.01, ndl) * (1.0 - smoothstep(0.14, 0.20, ndl));
          rimHi = 1.0 + 0.32 * exp(-pow((ndl - 0.05) / 0.07, 2.0)) * rimWin;
        }
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 silverCol = mix(vec3(luma) * vec3(0.95, 0.98, 1.04), col, 0.05);
        vec3 baseCol = mix(silverCol, col, uLunaMineral);
        vec3 earthshine = mix(vec3(luma), baseCol, 0.15) * 0.055 + vec3(0.018, 0.026, 0.046);
        vec3 dayCol = baseCol * (0.10 + 0.68 * ls) * (1.0 + 0.14 * (uLunaOpp - 1.0)) * rimHi;
        col = mix(earthshine, dayCol, term);
        alpha = 1.0;
      } else if (uMode == 3 && layer > 1.5) {
        // Luna 粉末溅射：独立加性层，低透明度随日照柔和浮现，不覆盖月面本体
        vec3 Nd = normalize(vec3(x1, y2, z2));
        float ndlD = dot(Nd, uLight);
        float dayD = smoothstep(-0.12, 0.16, ndlD);
        float lumaD = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 silverD = vec3(lumaD) * vec3(0.95, 0.98, 1.04);
        col = mix(silverD, col, uLunaMineral);
        col *= dayD * (0.55 + 0.45 * max(0.0, ndlD));
        alpha = aMeta.x * dayD;
        vSoft = 1.2;
      }

      // Heating follows the displaced particles for all four celestial families.
      col = mix(col,vec3(1.65,0.88,0.28),bhHeat*0.30)+vec3(1.1,0.83,0.52)*bhHeat*0.38;
      alpha *= bhVisibility;
      ptSize *= 1.0+bhHeat*0.24;
      if (uMode != 0 && layer < 0.5) {
        // 表面有序网点：点径随球面半径自适应，常规视图致密、星图放大可数
        vSoft = 1.35;
        float surfMul = (uMode == 2) ? clamp(aMeta.y * 1.18, 0.82, 1.28) : (uMode == 3 ? 1.22 : (uMode == 1 ? 1.18 : 1.0));
        gl_PointSize = clamp(uRadius / 82.0, 1.35, 3.2) * persp * max(0.65, uPointScale) * surfMul;
      } else {
        gl_PointSize = clamp(ptSize, 1.1, uMode == 0 ? 48.0 : 7.5);
      }
      if (uRainbow > 0.01 && uMode == 0) {
        float angP = atan(aPos.z, aPos.x);
        float radP = length(aPos.xz);
        float turb = sin(aPos.x * 3.3 + aPos.z * 2.7 + uEggTime * 0.38) * 0.65
                   + cos(aPos.z * 4.1 - aPos.y * 5.2 - uEggTime * 0.27) * 0.45
                   + (hash31(aPos * 3.7) - 0.5) * 0.85;
        float t5 = fract((radP * 0.62 - angP * 0.15915 + turb * 0.22 + uEggTime * 0.055));
        vec3 c0 = vec3(0.22, 0.74, 0.97); // 宝石蓝 Sapphire
        vec3 c1 = vec3(0.66, 0.33, 0.97); // 紫晶 Amethyst
        vec3 c2 = vec3(0.96, 0.45, 0.71); // 玫瑰粉 Rose
        vec3 c3 = vec3(0.98, 0.75, 0.14); // 琥珀金 Amber
        vec3 c4 = vec3(0.18, 0.83, 0.75); // 翠青 Emerald
        float seg = t5 * 5.0;
        vec3 neb5 = c0;
        if (seg < 1.0) neb5 = mix(c0, c1, smoothstep(0.0, 1.0, seg));
        else if (seg < 2.0) neb5 = mix(c1, c2, smoothstep(0.0, 1.0, seg - 1.0));
        else if (seg < 3.0) neb5 = mix(c2, c3, smoothstep(0.0, 1.0, seg - 2.0));
        else if (seg < 4.0) neb5 = mix(c3, c4, smoothstep(0.0, 1.0, seg - 3.0));
        else neb5 = mix(c4, c0, smoothstep(0.0, 1.0, seg - 4.0));
        float coreGuard = smoothstep(0.10, 0.48, radP);
        float mixAmt = clamp(uRainbow, 0.0, 1.0) * (layer < 1.5 ? (0.52 + 0.44 * coreGuard) : 0.64);
        vec3 tinted = mix(col, neb5 * (0.64 + 0.36 * length(col)), mixAmt);
        col = mix(col, tinted, clamp(uRainbow, 0.0, 1.0));
        if (layer < 0.5) alpha *= mix(1.0, 1.18, clamp(uRainbow, 0.0, 1.0));
        else if (layer >= 2.0) alpha *= (1.0 + 0.24 * clamp(uRainbow, 0.0, 1.0));
      }
      if (uTransit.y > 0.5) {
        float txHashA = hash31(aPos * 5.1);
        if (uTransit.y < 1.5) {
          float dfade = 1.0 - smoothstep(0.10 + 0.16 * txHashA, 0.28 + 0.17 * txHashA, uTransit.x);
          col = mix(col, vec3(0.92, 0.95, 1.0), smoothstep(0.02, 0.18, uTransit.x) * 0.78);
          alpha *= dfade;
        } else {
          alpha *= smoothstep(0.48 + 0.06 * txHashA, 0.66 + 0.08 * txHashA, uTransit.x);
          float breath = 1.0 + 0.026 * sin(smoothstep(0.80, 0.99, uTransit.x) * 3.14159265);
          scr = uAnchor + (scr - uAnchor) * breath;
        }
      }
      vCol = col;
      vAlpha = alpha * (1.0 - uCrown.x);
    }
  `;

  const PARTICLE_FS = `#version 300 es
precision highp float;
    out vec4 fragColor;
    in vec3  vCol;
    in float vAlpha;
    in float vSoft;
    in float vStarSpike;

    void main() {
      if (vAlpha <= 0.00005) discard;
      vec2 d = gl_PointCoord - vec2(0.5);
      float r2 = dot(d, d) * 4.0;
      if (r2 > 1.0) discard;
      if (vStarSpike > 1.5) {
        vec2 q = abs(d);
        float core = 4.5*exp(-r2*720.0) + .65*exp(-r2*55.0);
        float rays = exp(-q.x*330.0-q.y*6.2) + exp(-q.y*400.0-q.x*7.0);
        float haze = .19*exp(-r2*6.0);
        fragColor = vec4(vCol*(core+haze+2.6*rays)*(1.0-r2),vAlpha);
      } else if (vStarSpike > 0.5) {
        float core = exp(-r2 * 20.0);
        float halo = 0.26 * exp(-r2 * 3.6) * (1.0 - r2);
        float sx = exp(-abs(d.x) * 30.0) * exp(-abs(d.y) * 5.4);
        float sy = exp(-abs(d.y) * 30.0) * exp(-abs(d.x) * 5.4);
        float falloff = clamp(core + halo + (sx + sy) * 0.55 * (1.0 - r2), 0.0, 1.25);
        fragColor = vec4(vCol, vAlpha * falloff);
      } else if (vSoft > 1.2 && vSoft < 1.6) {
        // 表面网点：硬边圆点，羽化宽度约 0.28 个点径
        float rr = sqrt(r2);
        float falloff = 1.0 - smoothstep(0.62, 0.96, rr);
        fragColor = vec4(vCol, vAlpha * falloff);
      } else {
        float falloff = exp(-r2 * (2.2 / max(0.32, vSoft))) * (1.0 - r2);
        fragColor = vec4(vCol, vAlpha * falloff);
      }
    }
  `;

  const QUAD_VS = `#version 300 es
precision highp float;
in vec2 aQuad;
    out vec2 vUv;
    void main() {
      vUv = aQuad * 0.5 + 0.5;
      gl_Position = vec4(aQuad, 0.0, 1.0);
    }
  `;

  const BG_FS = `#version 300 es
precision highp float;
    out vec4 fragColor;
    in vec2 vUv;
    uniform vec2 uAnchorNorm;
    uniform float uCrownMix;
    uniform vec3 uC0;
    uniform vec3 uC1;
    uniform vec3 uC2;
    void main() {
      vec2 p = vec2(vUv.x, 1.0 - vUv.y);
      float d = length(p - uAnchorNorm) * 1.15;
      vec3 c = d < 0.45 ? mix(uC0, uC1, d / 0.45) : mix(uC1, uC2, clamp((d - 0.45) / 0.55, 0.0, 1.0));
      vec3 night = mix(vec3(.002,.014,.023),vec3(.003,.063,.085),p.y);
      c = mix(c,night,uCrownMix);
      fragColor = vec4(c, 1.0);
    }
  `;

  const THRESH_FS = `#version 300 es
precision highp float;
    out vec4 fragColor;
    in vec2 vUv;
    uniform sampler2D uTex;
    void main() {
      vec4 c = texture(uTex, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      float k = smoothstep(0.48, 0.92, l);
      fragColor = vec4(c.rgb * k, 1.0);
    }
  `;

  const BLUR_FS = `#version 300 es
precision highp float;
    out vec4 fragColor;
    in vec2 vUv;
    uniform sampler2D uTex;
    uniform vec2 uDir;
    void main() {
      vec4 s = texture(uTex, vUv) * 0.227027;
      s += texture(uTex, vUv + uDir * 1.384615) * 0.316216;
      s += texture(uTex, vUv - uDir * 1.384615) * 0.316216;
      s += texture(uTex, vUv + uDir * 3.230769) * 0.070270;
      s += texture(uTex, vUv - uDir * 3.230769) * 0.070270;
      fragColor = s;
    }
  `;

  const DETAIL_FS = `#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uDetail;
    out vec4 fragColor;
    void main() {
      fragColor = texture(uDetail, vec2(vUv.x, 1.0-vUv.y));
    }
  `;

  // 球体几何深度遮罩 (2.0R)：用解析球面精确写入深度并铺一层暗色底衬，
  // 消除层 0 半透明点互相写深度造成的黑麻点、陆地穿孔漏星与背面粒子漏出。
  const SPHERE_OCCLUDER_FS = `#version 300 es
precision highp float;
    in vec2 vUv;
    out vec4 fragColor;
    uniform vec2  uRes;
    uniform vec2  uAnchor;
    uniform float uRadius;
    uniform vec3  uLight;
    uniform int   uMode;      // 1=Sun, 2=Terra, 3=Luna
    uniform float uOccAlpha;  // 1.0 - uCrown.x，轨道迁移 flight 期间按 reveal 淡出

    void main() {
      if (uOccAlpha <= 0.01) discard;
      // vUv.y 在 WebGL FBO 中 0 在底部；换算到与 PARTICLE_VS 一致的屏幕顶向下像素坐标
      vec2 scr = vec2(vUv.x * uRes.x, (1.0 - vUv.y) * uRes.y);
      float camD = 3.2;
      float R = uRadius * 0.992;
      vec2 q = (scr - uAnchor) / max(1.0, R * camD);
      float q2 = dot(q, q);
      float disc = 1.0 - (camD * camD - 1.0) * q2;
      if (disc < 0.0) discard;

      float z2 = (camD * q2 + sqrt(disc)) / (1.0 + q2);
      vec2 xy = q * (camD - z2);
      vec3 N = normalize(vec3(xy, z2));
      float ndl = dot(N, uLight);

      // 深度略向后偏置 +0.018：所有正面 layer 0 粒子 100% 通过 GL_LEQUAL，
      // 所有球体背后的日冕/极光/大气粒子 100% 被球体遮挡
      // 粒子 gl_Position.z=depthZ 是裁剪空间 z，窗口深度为 (depthZ+1)/2；gl_FragDepth 需写窗口深度
      gl_FragDepth = (clamp((1.5 - z2 + 0.018) / 3.5, 0.0, 1.0) + 1.0) * 0.5;

      vec3 base = vec3(0.0);
      if (uMode == 1) {
        float mu = clamp(z2, 0.0, 1.0);
        base = vec3(0.24, 0.075, 0.012) * (0.45 + 0.55 * mu); // 太阳深层暗金红光球底衬
      } else if (uMode == 2) {
        float lit = max(0.0, ndl);
        base = vec3(0.010, 0.026, 0.062) * (0.16 + 0.84 * lit); // 地球深海暗蓝底衬
      } else {
        float term = smoothstep(-0.06, 0.10, ndl);
        base = mix(vec3(0.016, 0.020, 0.032), vec3(0.042, 0.042, 0.046), term); // 月球暗岩底衬
      }
      fragColor = vec4(base, uOccAlpha);
    }
  `;

  const COMP_FS = `#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform sampler2D uBloom;
    uniform float uBloomK;
    // xy: top-left viewport UV; z: expansion; w: ripple radius / CSS height.
    uniform vec4 uBh;
    uniform vec4 uBhParams;
    uniform vec2 uRes;
    uniform float uBhPulse;
    uniform float uBhTime;
    out vec4 fragColor;

    // One narrow luminous annulus. Its two lensed arcs are produced by the
    // geodesic crossings below rather than by painting concentric bands.
    vec3 evalDiskSample(vec3 hitPos, vec3 rayDir, float t, float diskGlow) {
      float r = length(hitPos.xz);
      if (r < 2.35 || r > 8.0) return vec3(0.0);
      float phi = atan(hitPos.z, hitPos.x);
      float d = r - 4.95;
      float core = exp(-d*d*7.2);
      float veil = exp(-d*d*1.5);
      vec3 tangent = vec3(-hitPos.z,0.0,hitPos.x)/r;
      float doppler = 1.0/(1.0-.31*dot(tangent,-rayDir));
      float light = (.94+.06*cos(phi-t*.42))*doppler*doppler;
      vec3 gold = mix(vec3(.85,.54,.27),vec3(1.0,.90,.73),core);
      return gold * (.46*core+.024*veil) * light * diskGlow;
    }

    vec3 aces(vec3 x) {
      return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
    }

    // ---------- 2.8 隙光四拍转场 ----------
    uniform float uTransit;       // p ∈ [0,1]；<0 表示未在转场
    uniform float uTransitFast;   // 1.0=快速版（跳过代码墙）, 0.0=完整版
    uniform float uLunaMineral;   // 0.0=阴灰白月色, 1.0=NASA 矿物彩蛋
    uniform vec2  uCompileCenter; // 编译行中心归一化 UV（用于周围留白呼吸区）
    uniform int   uColorMode;     // 0 Luna,1 Terra,2 Sol,3 Astra M31,4 Cluster,5 Rainbow,6 Crown,7 Omni
    uniform sampler2D uCodeTex;   // 源码矩阵纹理（白字透明底，取 alpha 作亮度）
    uniform vec2  uRippleOrigin;  // 水波主波源（顶向下 uv）
    uniform vec2  uRippleOrigin2; // 第二相干波源（x<0 表示单波源）
    uniform vec4  uGeo;           // xy: 目标锚点(顶向下 uv)；z: 半径/h
    uniform vec4  uGeo2;          // xy: 屏幕光向（L.x, L.y 归一化，y 向下）
    uniform mat2  uDiskInv;       // 屏幕偏移(半径单位) → 银盘平面坐标

    vec3 prismWheel(float t) {
      t = fract(t) * 5.0;
      vec3 c0 = vec3(0.22, 0.74, 0.97), c1 = vec3(0.66, 0.33, 0.97), c2 = vec3(0.96, 0.45, 0.71);
      vec3 c3 = vec3(0.98, 0.75, 0.14), c4 = vec3(0.18, 0.83, 0.75);
      if (t < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, t));
      if (t < 2.0) return mix(c1, c2, smoothstep(0.0, 1.0, t - 1.0));
      if (t < 3.0) return mix(c2, c3, smoothstep(0.0, 1.0, t - 2.0));
      if (t < 4.0) return mix(c3, c4, smoothstep(0.0, 1.0, t - 3.0));
      return mix(c4, c0, smoothstep(0.0, 1.0, t - 4.0));
    }

    void main() {
      vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
      vec2 aspect = vec2(uRes.x / max(uRes.y, 1.0), 1.0);
      vec2 delta = (uv - uBh.xy) * aspect;
      float rScreen = length(delta);
      vec2 radial = delta / max(rScreen, 0.000001);

      float expan = clamp(uBh.z, 0.0, 1.0);
      float bhScale = max(0.4, uBhParams.x);
      float lensStrength = max(0.25, uBhParams.y);
      float diskGlow = max(0.1, uBhParams.z);
      float rsScreen = (10.5 / max(uRes.y, 1.0)) * expan * bhScale;

      vec2 sampleUv = uv;
      vec2 secUv = uv;
      float secMix = 0.0;
      vec3 diskAccum = vec3(0.0);
      float shadowMask = 1.0;

      if (rsScreen > 0.00005 && rScreen < rsScreen * 18.0) {
        float roll = -0.155;
        float cr = cos(roll), sr = sin(roll);
        vec2 rDelta = mat2(cr, sr, -sr, cr) * delta;

        float camDist = 14.0;
        float incl = 0.081;
        vec3 camPos = vec3(0.0, camDist * sin(incl), -camDist * cos(incl));
        vec3 fwd = normalize(-camPos);
        vec3 right = vec3(1.0, 0.0, 0.0);
        vec3 up = normalize(cross(right, fwd));

        vec2 skyOff = rDelta / rsScreen;
        vec3 rayDir = normalize(fwd * camDist + right * skyOff.x - up * skyOff.y);

        vec3 e1 = normalize(camPos);
        vec3 hVec = cross(camPos, rayDir);
        float hLen = length(hVec);
        vec3 n = hLen > 1e-5 ? (hVec / hLen) : up;
        vec3 e2 = cross(n, e1);

        float r0 = length(camPos);
        float u = 1.0 / r0;
        float b = max(hLen, 1e-4);
        float du = -dot(camPos, rayDir) / (b * r0);

        float phi = 0.0;
        vec3 prevP = camPos;
        bool absorbed = false;
        float gravFactor = 1.5 * lensStrength;
        float transmit = 1.0;

        for (int step = 0; step < 84; step++) {
          float dPhi = clamp(0.11 - 0.075 * clamp(u * 2.0, 0.0, 1.0), 0.022, 0.11);
          float ddu0 = -u + gravFactor * u * u;
          float uNext = u + du * dPhi + 0.5 * ddu0 * dPhi * dPhi;
          float ddu1 = -uNext + gravFactor * uNext * uNext;
          float duNext = du + 0.5 * (ddu0 + ddu1) * dPhi;

          phi += dPhi;
          u = uNext;
          du = duNext;

          if (u >= 0.96) {
            absorbed = true;
            break;
          }

          float rCur = 1.0 / max(u, 1e-4);
          vec3 curP = rCur * (cos(phi) * e1 + sin(phi) * e2);

          if ((prevP.y > 0.0 && curP.y <= 0.0) || (prevP.y < 0.0 && curP.y >= 0.0)) {
            float frac = abs(prevP.y) / max(abs(prevP.y) + abs(curP.y), 1e-5);
            vec3 hitP = mix(prevP, curP, frac);
            vec3 localDir = normalize(curP - prevP);
            vec3 emit = evalDiskSample(hitP, localDir, uBhTime, diskGlow);
            float emitLum = clamp(dot(emit, vec3(0.3, 0.6, 0.1)), 0.0, 0.92);
            // Let the near edge lead, keeping the far arc and higher images faint.
            float facing = smoothstep(-.5,.5,hitP.z);
            diskAccum += emit * transmit * mix(1.0,.19,facing);
            transmit *= (1.0 - emitLum * 0.78);
          }

          prevP = curP;
          if (rCur > camDist * 1.15 && du < 0.0) {
            break;
          }
        }

        // Taper the underside into the sky, leaving one clear arch and a fine rim.
        float underside = smoothstep(.08,1.08,skyOff.y);
        float taper = 1.0-smoothstep(3.65,6.7,abs(skyOff.x));
        diskAccum *= (1.0-underside)*taper;
        float rShadow = rsScreen * (2.93 + .95*(lensStrength-1.0));
        float rimDist = (rScreen-rShadow)*uRes.y;
        float rim = exp(-rimDist*rimDist/.56);
        float glint = .63+.37*dot(radial,vec2(-.8,-.6));
        diskAccum *= smoothstep(-1.2,2.0,rimDist);
        diskAccum += vec3(1.0,.86,.66)*glint*diskGlow*(.78*rim+.027*exp(-abs(rimDist)*.37));
        if (absorbed) {
          shadowMask = 0.0;
        } else {
          shadowMask = smoothstep(-.85,1.35,rimDist);
          // Secondary mirrored sky image strictly outside shadow & behind disk
          secMix = exp(-pow((rScreen - rShadow * 1.16) / (rsScreen * 0.36), 2.0)) * 0.18 * expan * shadowMask * transmit;
          float secR = rShadow * 1.48 + (rsScreen * rsScreen * 12.0 * lensStrength) / max(rScreen, rShadow * 0.92) * 0.22;
          secUv = uBh.xy - radial * secR / aspect;

        }

        float diskEdge = 1.0 - smoothstep(rsScreen * 13.5, rsScreen * 17.8, rScreen);
        secMix *= diskEdge;
        diskAccum *= diskEdge * expan;
        shadowMask = mix(1.0, shadowMask, diskEdge);
      }

      // Full-screen continuous gravitational lensing across the entire viewport
      if (rsScreen > 0.00005 && shadowMask > 0.001) {
        float rE = rsScreen * 4.6 * sqrt(lensStrength);
        float push = (rE * rE) / max(rScreen, rsScreen * 2.2);
        float primaryR = max(0.0, rScreen - push * 0.56);
        sampleUv = uBh.xy + radial * primaryR / aspect;
      }

      if (abs(uBhPulse) > 0.0001 && uBh.w > 0.0) {
        float distancePx = (rScreen - uBh.w) * uRes.y;
        float wave = sin(distancePx * 0.19) * exp(-pow(distancePx / 14.0, 2.0));
        sampleUv += radial * wave * uBhPulse * (4.0 / max(uRes.y, 1.0)) / aspect;
      }

      vec2 finalUv = clamp(vec2(sampleUv.x, 1.0 - sampleUv.y), 0.0, 1.0);
      vec3 scene = texture(uScene, finalUv).rgb;
      vec3 bloom = texture(uBloom, finalUv).rgb;
      if (secMix > 0.001) {
        vec2 sUv = clamp(vec2(secUv.x, 1.0 - secUv.y), 0.0, 1.0);
        scene = mix(scene, texture(uScene, sUv).rgb, secMix);
        bloom = mix(bloom, texture(uBloom, sUv).rgb, secMix);
      }
      vec3 hdr = (scene + bloom * uBloomK) * shadowMask + diskAccum;
      vec3 fullColor = aces(hdr * 1.08);
      if (uTransit < 0.0) { fragColor = vec4(fullColor, 1.0); return; }
      float tp = clamp(uTransit, 0.0, 1.0);
      bool isFast = uTransitFast > 0.5;
      vec2 aspectT = vec2(uRes.x / max(uRes.y, 1.0), 1.0);
      // 引力水波包：完整版 p∈[0.46,0.84]，快速版 p∈[0.18,0.74]（1 道主波峰 + 2 道衰减余波）
      vec2 txDv = (uv - uRippleOrigin) * aspectT;
      float txDist = length(txDv);
      vec2 txDir = txDv / max(txDist, 1e-5);
      float ripLo = isFast ? 0.18 : 0.46;
      float ripHi = isFast ? 0.74 : 0.84;
      float txWave = smoothstep(ripLo, ripHi, tp) * 1.45;
      float txEnv = exp(-pow((txDist - txWave) / 0.085, 2.0)) * smoothstep(ripLo - 0.02, ripLo + 0.08, tp) * (1.0 - smoothstep(ripHi - 0.06, ripHi + 0.10, tp));
      float txRip = (sin((txDist - txWave) * 56.0) + 0.45 * sin((txDist - txWave) * 108.0 + 0.8)) * txEnv;
      if (uRippleOrigin2.x >= 0.0) {
        vec2 txDv2 = (uv - uRippleOrigin2) * aspectT;
        float txD2 = length(txDv2);
        float txW2 = smoothstep(ripLo - 0.04, ripHi - 0.04, tp) * 1.28;
        float txE2 = exp(-pow((txD2 - txW2) / 0.085, 2.0)) * smoothstep(ripLo - 0.02, ripLo + 0.08, tp) * (1.0 - smoothstep(ripHi - 0.06, ripHi + 0.10, tp));
        txRip += 0.85 * (sin((txD2 - txW2) * 56.0) + 0.45 * sin((txD2 - txW2) * 108.0 + 0.8)) * txE2;
      }
      vec2 txCodeUv = uv + txDir * txRip * 0.024 / aspectT;
      // 第一拍：极简黑白（S 型对比，纯黑 #040507 与冷银白）
      float txMono = smoothstep(0.0, isFast ? 0.22 : 0.15, tp);
      float txLuma = dot(fullColor, vec3(0.2126, 0.7152, 0.0722));
      float txS = smoothstep(0.04, 0.94, txLuma);
      vec3 txMonoRgb = mix(vec3(0.0157, 0.0196, 0.0275), vec3(0.97, 0.98, 1.0), txS);
      // 第二~三拍：源码墙分栏视差流动 + 自上而下错峰级联显影（快速版跳过）
      float txCodeA = isFast ? 0.0 : smoothstep(0.08, 0.22, tp) * (1.0 - smoothstep(0.64, 0.86, tp));
      float colBand = (txCodeUv.x < 0.3422) ? 0.0 : ((txCodeUv.x < 0.675) ? 1.0 : 2.0);
      float colDrift = (colBand == 1.0) ? -0.024 : 0.034;
      float easeTp = tp * tp * (3.0 - 2.0 * tp);
      vec2 txWallUv = vec2(txCodeUv.x, txCodeUv.y + easeTp * colDrift);
      float txCodeL = texture(uCodeTex, txWallUv).a;
      float rowId = floor(txWallUv.y * 62.0);
      float lineSeed = fract(sin(rowId * 12.9898 + colBand * 78.233) * 43758.5453);
      float cascade = clamp(uv.y * 0.55 + colBand * 0.09 + lineSeed * 0.20, 0.0, 1.0);
      float lineReveal = smoothstep(0.07 + cascade * 0.19, 0.17 + cascade * 0.19, tp);
      float txWallDim = mix(1.0, 0.24, smoothstep(0.30, 0.43, tp));
      // 编译行周围留出柔和空白呼吸区，让公式清晰可读
      float compDist = length((uv - uCompileCenter) * vec2(aspectT.x * 0.40, 1.0));
      float compileClear = mix(1.0, smoothstep(0.055, 0.22, compDist), smoothstep(0.28, 0.40, tp));
      // 中央柔和暗角，让代码墙与编译行成为主角
      float centerVig = 1.0 - 0.35 * txCodeA * (1.0 - smoothstep(0.18, 0.65, length((uv - vec2(0.5)) * aspectT)));
      // 凝形复色：完整版 p∈[0.68,1.0]，快速版 p∈[0.54,1.0]
      float txC = smoothstep(isFast ? 0.54 : 0.68, 0.99, tp);
      vec2 txP = (uv - uGeo.xy) * aspectT;
      float txR = max(uGeo.z, 0.008);
      float txRr = length(txP) / txR;
      float txTh = atan(txP.y, txP.x);
      float txMask = 0.0;
      vec3 txEdge = vec3(1.0);
      float txEdgeGain = 1.0;
      if (uColorMode == 0) {
        // Luna：银白破晓弦弧横扫（沿光照轴自亮侧向暗侧横推；仅矿物彩蛋态带蓝橙边锋，无外圈色差环）
        float ax = dot(txP, -uGeo2.xy) / txR;
        float m0 = clamp(ax * 0.5 + 0.5, 0.0, 1.0) * 0.76 + clamp(length(txP) / (txR * 2.0), 0.0, 1.0) * 0.24;
        float tL = txC * 1.48;
        float sweepFront = 1.0 - smoothstep(tL - 0.06, tL + 0.06, m0);
        float diskClip = 1.0 - smoothstep(0.98, 1.08, txRr);
        float diskSweep = sweepFront * diskClip;
        float spaceLuna = smoothstep(0.76, 0.97, txC) * smoothstep(1.02, 1.24, txRr);
        txMask = clamp(max(diskSweep, spaceLuna), 0.0, 1.0);
        vec3 silverEdge = vec3(0.88, 0.92, 0.98);
        vec3 mineralEdge = mix(vec3(0.82, 0.48, 0.26), vec3(0.28, 0.44, 0.86), smoothstep(-0.2, 0.4, ax));
        txEdge = mix(silverEdge, mineralEdge, uLunaMineral);
        txEdgeGain = 4.0 * sweepFront * (1.0 - sweepFront) * diskClip * 0.52;
      } else if (uColorMode == 1) {
        // Terra：大气临边环抱 → 向心浸润
        float cRing = smoothstep(0.0, 0.85, txC);
        float cFill = smoothstep(0.35, 1.0, txC);
        float a0 = atan(uGeo2.y, uGeo2.x);
        float da = abs(mod(txTh - a0 + 3.14159265, 6.2831853) - 3.14159265) / 3.14159265;
        float ringBand = 1.0 - smoothstep(0.055, 0.11, abs(txRr - 1.035));
        float ringArc = 1.0 - smoothstep(cRing * 1.05 - 0.12, cRing * 1.05 + 0.12, da);
        float ringMask = ringBand * ringArc * smoothstep(0.0, 0.10, txC);
        float tFill = 1.10 - cFill * 1.22;
        float fillMask = smoothstep(tFill - 0.07, tFill + 0.07, txRr) * (1.0 - smoothstep(1.13, 1.20, txRr)) * step(0.02, cFill);
        float spaceMask = smoothstep(0.78, 0.96, cFill) * smoothstep(1.10, 1.25, txRr);
        txMask = clamp(max(ringMask, max(fillMask, spaceMask)), 0.0, 1.0);
        txEdge = mix(vec3(0.22, 0.64, 0.98), vec3(0.20, 0.78, 0.52), smoothstep(0.55, 1.0, txRr));
      } else if (uColorMode == 2) {
        // Sol：日核聚变点火径向爆发（带日冕射线角度调制）
        float rayMod = 1.0 + 0.08 * sin(14.0 * txTh);
        float tS = txC * 2.45;
        txMask = 1.0 - smoothstep(tS - 0.07, tS + 0.07, txRr * rayMod);
        txEdge = mix(vec3(0.96, 0.34, 0.14), vec3(1.0, 0.97, 0.88), smoothstep(0.9, 0.2, txRr * rayMod));
      } else if (uColorMode == 3) {
        // Astra M31：银心点火 + 双对数旋臂螺旋旋出
        vec2 g = uDiskInv * (txP / txR);
        float gr = length(g);
        float gth = atan(g.y, g.x);
        float wv = gr * 1.15 + 0.55 * mod(gth - 2.65 * log(1.0 + gr * 3.2), 3.14159265);
        float tA = txC * 3.5;
        txMask = 1.0 - smoothstep(tA - 0.14, tA + 0.14, wv);
        vec3 gold = vec3(1.0, 0.84, 0.60);
        vec3 ice = vec3(0.45, 0.72, 1.0);
        vec3 rose = vec3(0.94, 0.42, 0.66);
        txEdge = mix(mix(gold, ice, smoothstep(0.12, 0.55, gr)), rose, smoothstep(0.50, 0.9, gr) * (0.5 + 0.5 * sin(gth * 2.0 + 0.6)));
      } else if (uColorMode == 4) {
        // Astra Cluster：宽域水波星簇涟漪扩散（纯净同心圆波，极克制银白波锋）
        float ripRing = 0.026 * sin(txRr * 18.0 - txC * 15.0);
        float mC = txRr * 0.90 + ripRing;
        float tC = txC * 2.85;
        txMask = 1.0 - smoothstep(tC - 0.14, tC + 0.14, mC);
        float ringCrest = 0.5 + 0.5 * sin((txRr - txC * 2.2) * 20.0);
        txEdge = mix(vec3(0.86, 0.89, 0.94), vec3(1.0, 1.0, 1.0), ringCrest);
        txEdgeGain = 0.28;
      } else if (uColorMode == 5) {
        // Astra Rainbow：棱镜扇形扫掠（自 theta=-0.4 顺时针一周）
        float thR = mod(txTh + 0.4, 6.2831853) / 6.2831853;
        float tR = txC * 1.10;
        txMask = 1.0 - smoothstep(tR - 0.05, tR + 0.05, thR);
        txEdge = prismWheel(thR * 1.35 + 0.18);
      } else if (uColorMode == 6) {
        // Astra Crown：天顶破光 · 双翼天弧向左右流淌，随后自天弧向下浸染深空夜色
        float dxc = abs(txP.x);
        float arcSag = 0.42 * dxc * dxc;
        float below = max(0.0, txP.y - arcSag);
        float above = max(0.0, arcSag - txP.y);
        float late = smoothstep(0.50, 0.95, txC);
        float wingField = dxc * 1.05 + above * 0.70 + below * mix(3.40, 0.75, late);
        float tCr = txC * 2.0;
        txMask = 1.0 - smoothstep(tCr - 0.10, tCr + 0.10, wingField);
        txEdge = mix(vec3(0.85, 0.96, 1.0), vec3(0.14, 0.42, 0.96), smoothstep(0.1, 0.8, dxc));
        // 色锋辉光仅贴近天弧，避免在深空下半屏与天顶两角拉出硬边光束
        txEdgeGain = (1.0 - smoothstep(0.10, 0.26, below)) * (1.0 - smoothstep(0.06, 0.16, above));
      } else {
        // Omni：双焦点全息网格共振（右上银心 + 左下主星）
        vec2 d1v = (uv - vec2(0.72, 0.28)) * aspectT;
        vec2 d2v = (uv - vec2(0.35, 0.62)) * aspectT;
        float d1 = length(d1v), d2 = length(d2v);
        float gridMod = 0.035 * (abs(fract(uv.x * 36.0) - 0.5) + abs(fract(uv.y * 22.5) - 0.5));
        float mO = min(d1, d2) + gridMod;
        float tO = txC * 2.6;
        txMask = 1.0 - smoothstep(tO - 0.09, tO + 0.09, mO);
        float w2 = clamp(d2 / (d1 + d2 + 1e-4), 0.0, 1.0);
        txEdge = mix(mix(vec3(0.49, 0.83, 0.99), vec3(0.77, 0.71, 0.99), w2), vec3(0.43, 0.91, 0.72), smoothstep(0.2, 0.6, w2 * (1.0 - w2) * 4.0));
      }
      txMask = clamp(max(txMask, smoothstep(0.93, 1.0, txC)), 0.0, 1.0);
      float txFront = (uColorMode == 0) ? txEdgeGain : (4.0 * txMask * (1.0 - txMask) * txEdgeGain);
      vec3 outCol = mix(fullColor, txMonoRgb * centerVig, txMono);
      outCol = mix(outCol, fullColor, txMask);
      outCol += txEdge * txFront * 0.38;
      // 源码墙：极简银白字符逐行显影 + 聚焦编译行时沉暗 + 呼吸留白
      outCol += vec3(0.84, 0.88, 0.96) * txCodeL * txCodeA * txWallDim * lineReveal * compileClear * (1.0 - 0.25 * txMask);
      // 水波波峰银白镜面反光脊
      outCol += vec3(0.20) * max(0.0, txRip) * (0.55 + 0.45 * txMono);
      fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    }
  `;

  /* ------------------------- 2.8 转场源码矩阵纹理库 -------------------------
     五套天体专属源码内容：`// ` 开头为物理注释，`## ` 开头为核心方程高亮，其余为着色器代码。 */
  const TRANSIT_CODE_BANKS = {
    luna: [
      "// luna.glsl — Lommel-Seeliger 月面反射光度模型",
      "## L_r(mu0, mu) = (2*mu0)/(mu0 + mu) * F(alpha) * A_geo",
      "// 正立球坐标系 (2.0R)：N = normalize(vec3(x1, y2, z2))",
      "float ndl = dot(N, uLight);",
      "float mu0 = max(0.0, ndl);",
      "float mu  = max(0.0, z2);",
      "float ls  = (2.0 * mu0) / (mu0 + mu + 1e-3);",
      "float term = smoothstep(-0.06, 0.10, ndl);",
      "// 月相角 phi(t) = 2*PI*t/120 + 0.68*PI；冲日增亮",
      "float lunaOpp = 1.0 + 0.24 * exp(-oppAngle / 0.14);",
      "vec3 earthshine = mix(vec3(luma), col, 0.15) * 0.055",
      "                + vec3(0.018, 0.026, 0.046);",
      "vec3 dayCol = col * (0.14 + 0.94 * ls) * uLunaOpp * rimHi;",
      "col = mix(earthshine, dayCol, term);",
      "// 晨昏带 [-0.03, 0.22] 坑沿环低角度阳光高光",
      "float rimWin = smoothstep(-0.03, 0.0, ndl) * (1.0 - smoothstep(0.18, 0.24, ndl));",
      "rimHi = 1.0 + 0.48 * exp(-pow((ndl - 0.06) / 0.08, 2.0)) * rimWin;",
      "// 开普勒二体轨道：M = E - e*sin(E)，牛顿迭代 3 次",
      "float E = M; for (int i = 0; i < 3; i++) E -= (E - e*sin(E) - M) / max(0.08, 1.0 - e*cos(E));",
      "float ex = oa * cos(E), ey = oa * (1.0 - e) * sin(E);",
      "// NASA 增强色矿物分区：静海富钛宝石蓝 / 雨海琥珀铜橙",
      "maria( 16.0, -54.0, 24.0, 18.0, vec3( 84.0, 116.0, 198.0)); // 风暴洋",
      "maria( 33.0, -16.0, 16.0, 18.0, vec3(192.0, 120.0,  70.0)); // 雨海",
      "maria(  8.5,  31.4, 11.0, 14.0, vec3( 72.0, 108.0, 206.0)); // 静海",
      "// 第谷 / 哥白尼 / 开普勒 辐射纹：羽状断续 + 双频 fBm 团簇",
      "float cl = fbm3(pt * 8.6 + seed * 0.31, 3, 911);",
      "float alpha = clamp((0.07 + 0.50 * fade) * (0.08 + 0.92 * clump), 0.02, 0.60);",
      "// 黄金角斐波那契球：86% 晶格 / 10% 坑环 / 4% 辐射纹",
      "float phi = acos(clamp(1.0 - 2.0 * (i + 0.5) / n, -1.0, 1.0));",
      "float theta = GOLDEN_ANGLE * i;",
      "pt = spherePoint(phi, theta) * 1.002;"
    ],
    terra: [
      "// terra.glsl — 瑞利大气路径散射与三圈环流",
      "## I(theta) = I0*(1+cos^2 theta)/2 * beta_R/sigma_s * (1 - e^(-tau/mu))",
      "float rproj = length(vec2(x1, y2));",
      "float path = 1.0 / sqrt(max(0.045, 1.0 - rproj * rproj));",
      "float limb = min(3.2, path);",
      "float term = exp(-pow(ndl * 4.5, 2.0));",
      "vec3 blue = vec3(0.38, 0.66, 1.0);",
      "vec3 orange = vec3(1.0, 0.58, 0.28);",
      "col = mix(blue, orange, clamp(term * 0.85, 0.0, 1.0));",
      "alpha = aMeta.x * limb * (0.65 + 0.55 * max(0.0, ndl)) * 1.6;",
      "// 云层按纬度环流带相对表面漂移：信风 -1 / 西风 +1.6 / 极地东风 -0.6",
      "float band = mix(-1.0, 1.6, smoothstep(0.52, 0.60, alat));",
      "band = mix(band, -0.6, smoothstep(0.98, 1.06, alat));",
      "float ang = uTime * 0.025 * band;",
      "p.xz = vec2(p.x * cs + p.z * sn, p.z * cs - p.x * sn);",
      "// 海面 Blinn-Phong 镜面反光：H = normalize(L + V)",
      "vec3 H = normalize(uLight + vec3(0.0, 0.0, 1.0));",
      "float spec = pow(max(dot(N, H), 0.0), 96.0);",
      "// 720x360 真实海岸线：RLE 生态色带 + 陆地生机翠绿",
      "float texel = coastRle[((iy * 720 + ix) >> 1)];",
      "vec3 land = mix(vec3(0.20, 0.50, 0.22), vec3(0.62, 0.52, 0.32), arid);",
      "// 60 城夜灯：night = smoothstep(0.05, -0.18, ndl)",
      "float night = smoothstep(0.05 + h * 0.08, -0.11 + h * 0.08, ndl);",
      "vec3 lc = vec3(1.05, 0.78, 0.44);",
      "// 大圆测地线：球面距离 delta = acos(sin p1 sin p2 + cos p1 cos p2 cos dL)",
      "float d = acos(clamp(sin(lat1)*sin(lat2) + cos(lat1)*cos(lat2)*cos(lon1-lon2), -1.0, 1.0));",
      "// 极光帘幕：夜面高纬环形激发 + 波动呼吸",
      "vec3 aur = mix(vec3(0.25, 1.0, 0.62), vec3(0.72, 0.28, 0.95), smoothstep(0.15, 0.85, h));",
      "// 球面有序晶格：正面半球深度 LEQUAL 剔除背面粒子",
      "if (z2 < -0.02) { gl_Position = vec4(2.0); return; }",
      "gl_PointSize = clamp(uRadius / 82.0, 1.35, 3.2) * persp * uPointScale;"
    ],
    sun: [
      "// sol.glsl — 差速自转、Voronoi 米粒与偶极冕盔流线",
      "## omega(phi) = 2*PI/T * (1 - 0.1625 sin^2 phi - 0.1210 sin^4 phi)",
      "float s2 = sin(slat); s2 *= s2;",
      "float omega = 1.0 - 0.1625 * s2 - 0.1210 * s2 * s2;",
      "float ang = uTime * (6.2831853 / 90.0) * omega;",
      "p.xz = vec2(p.x * cs + p.z * sn, p.z * cs - p.x * sn);",
      "// 物理临边昏暗 I(mu) = 1 - u(1 - mu)，u = 0.6，边缘偏红",
      "float mu = clamp(z2, 0.0, 1.0);",
      "float limb = 1.0 - 0.6 * (1.0 - mu);",
      "float granPulse = 1.0 + 0.08 * sin(uTime * 0.3 + hash31(aPos) * 6.2831853);",
      "float gain = limb * granPulse * 1.12;",
      "// 双极黑子群：B = B0 * (1 - 3cos^2 theta) * r_hat 偶极磁力线",
      "## r = L * cos^2(lambda)   (冕盔盔流线 / helmet streamer)",
      "// Voronoi 对流米粒：F1 距离场 + 边缘亮环",
      "float f1 = 8.0; vec2 mr = vec2(0.0);",
      "for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {",
      "  vec2 g = vec2(float(i), float(j));",
      "  vec2 o = hash22(cell + g);",
      "  vec2 r = g + o - f;",
      "  float d = dot(r, r);",
      "  if (d < f1) { f1 = d; mr = r; }",
      "}",
      "float gran = smoothstep(0.0, 0.55, f1);",
      "col *= 0.78 + 0.34 * gran;",
      "// 日冕流束：冕盔尖点外径向拉伸 + 耀斑脉冲",
      "float pulse = 1.0 + 0.035 * sin(uTime * 1.2 + dot(p, vec3(4.0, 5.0, 3.0)));",
      "p *= pulse;",
      "gl_PointSize = clamp(ptSize, 1.1, 7.5);"
    ],
    astra: [
      "// astra.glsl — Lin-Shu 密度波椭圆轨道 + Sersic 核球 + 史瓦西测地线",
      "## M = E - e*sin(E) ;  theta0(a) = armBase + 2.55 * ln(1 + 3.1a)",
      "float omega = eSigned < 0.0 ? 0.0 : uOrbitV0 / max(oa, 0.05);",
      "float M = M0 + omega * time;",
      "float E = M;",
      "for (int i = 0; i < 3; i++) E -= (E - e * sin(E) - M) / max(0.08, 1.0 - e * cos(E));",
      "float ex = oa * cos(E);",
      "float ey = oa * (1.0 - e) * sin(E);",
      "float ang = th0 + uPatternSpeed * time;",
      "float gx = ex * ca - ey * sa;",
      "float gz = ex * sa + ey * ca;",
      "return uTilt * vec3(gx, gy, gz);",
      "// 密度波实时着色：进入旋臂压缩区（crest 高）变蓝发亮",
      "float crest = clamp(-sin(2.0 * orbE), 0.0, 1.0);",
      "float shock = smoothstep(0.25, 0.78, crest);",
      "vec3 young = mix(vec3(0.14, 0.42, 1.0), vec3(1.0, 0.24, 0.56), hii);",
      "col = mix(col, young, clamp(shock * armW * 1.35, 0.0, 1.0));",
      "// Sersic 核球 n~4：p(a) ~ a*exp(-a/0.66)，扁椭球 1.16 / 0.42",
      "const sersic = makeSersicSampler(4, 0.16, 0.48);",
      "// 暗尘埃带：落在旋臂内侧（峰位之后 0.26 rad）+ fBm 团块镂空",
      "float Ed = 0.75 * Math.PI + armSide - 0.26 + (rand() - 0.5) * 0.56;",
      "// 史瓦西黑洞：零测地线 u'' + u = (3/2) r_s u^2",
      "## d2u/dphi2 + u = (3/2) r_s u^2",
      "float ddu0 = -u + gravFactor * u * u;",
      "float uNext = u + du * dPhi + 0.5 * ddu0 * dPhi * dPhi;",
      "if (u >= 0.96) { absorbed = true; break; }",
      "float rShadow = rsScreen * (2.93 + .95 * (lensStrength - 1.0));",
      "// HDR 场景缓冲 RGBA16F：低 alpha 加性粒子线性累积",
      "vec3 hdr = (scene + bloom * uBloomK) * shadowMask + diskAccum;",
      "fragColor = vec4(aces(hdr * 1.08), 1.0);",
      "// 开普勒迭代与 2D 回退首帧完全一致：orbitInit(oa, e, th0, M0)",
      "float seed = hash31(vec3(oa * 13.0, M0 * 7.0, e * 3.0));"
    ],
    omni: [
      "// omni.glsl — 万象混元坐标系 · 525 学科符号矩阵",
      "## G_{mu nu} + Lambda g_{mu nu} = kappa T_{mu nu}   (Einstein field equations)",
      "## i hbar dpsi/dt = H psi   ·   [x_hat, p_hat] = i hbar",
      "## F(omega) = integral f(t) e^{-i omega t} dt   (Fourier transform)",
      "## H(X) = -sum p(x) log2 p(x)   (Shannon entropy)",
      "## du/dt = D lap(u) + f(u)   (reaction-diffusion)",
      "## e^{i PI} + 1 = 0   ·   zeta(s) = sum n^{-s}",
      "## curl B = mu0 J + mu0 eps0 dE/dt   (Maxwell-Ampere)",
      "## ds^2 = -c^2 dt^2 + a(t)^2 (dr^2/(1-kr^2) + r^2 dOmega^2)",
      "## div G = -4 PI G rho   ·   div E = rho/eps0",
      "// 开普勒双尺度：内太阳系 + 外行星轨道",
      "float r = 4.0 / (3.2 - z2);",
      "vec2 scr = uAnchor + vec2(x1, y2) * uRadius * persp;",
      "// 右上远景 M31：Sersic 核球 + 双主旋臂 + H-II 星云结",
      "col = mix(col, young, clamp(shock * armW * 1.35, 0.0, 1.0));",
      "// 左下开普勒主星：日核炽金 + 冕盔流线",
      "float omega = 1.0 - 0.1625 * s2 - 0.1210 * s2 * s2;",
      "// 任务星云：uLayerPass == 5 独立混合与时间",
      "if (uLayerPass == 5.0) { drawTaskNebula(); return; }",
      "// 轨道尘埃：uLayerPass == 6 极坐标环带扰动",
      "if (uLayerPass == 6.0) { orbitalDust(); return; }",
      "// 公式符号场：525 学科标签随视差漂移",
      "const STEM_BANK = 525;",
      "for (let i = 0; i < bank.items.length; i++) drawTag(bank.items[i]);",
      "// 双焦点共振：右上银心 (0.72, 0.28) · 左下主星 (0.35, 0.62)",
      "vec2 d1 = (uv - vec2(0.72, 0.28)) * aspect;",
      "vec2 d2 = (uv - vec2(0.35, 0.62)) * aspect;",
      "float m = min(length(d1), length(d2));",
      "// 全息网格切角调制：0.035*(|fract(36u)-.5| + |fract(22.5v)-.5|)",
      "float gridMod = 0.035 * (abs(fract(uv.x * 36.0) - 0.5) + abs(fract(uv.y * 22.5) - 0.5));",
      "vec3 c = mix(vec3(0.49, 0.83, 0.99), vec3(0.77, 0.71, 0.99), w);",
      "c = mix(c, vec3(0.43, 0.91, 0.72), smoothstep(0.2, 0.6, w * (1.0 - w) * 4.0));",
      "gl_FragColor = vec4(c, 1.0);"
    ]
  };

  /* ------------------------------ 引擎 ------------------------------ */

  class MirageAstrophysicsEngine {
    constructor(canvas, options) {
      this.canvas = canvas;
      // Only fine stars/annotations use a 2D source; the visible canvas is WebGL2.
      this._detailCanvas = document.createElement("canvas");
      this.ctx = this._detailCanvas.getContext("2d", { alpha: true });
      this.opts = options || {};
      // 2.6 冻结验收模式：提前确定，供卫星/全息铭文使用确定性随机源
      this._frozen = this.opts.freezeTime !== undefined ? Number(this.opts.freezeTime) : null;
      this._frozenRng = this._frozen !== null ? createSeededRandom(20261217) : null;
      this.activeBody = "astra";
      this.quality = "high";
      this.atlasMode = false;
      this.opticsEnabled = true;
      this.focusPull = 0;
      this.focusPullTarget = 0;
      this.blackHole = new Float32Array(4);
      this.blackHolePulse = 0;
      this.blackHoleTime = 0;
      this.astraStyle = "m31"; // m31 | cluster | rainbow | crown
      this.satelliteCount = null; // null => random 1-5
      this._satFleet = [];
      this._rebuildSatellites();
      this._omniGlyphs = [];
      this._omniNextSpawn = 0;
      this.formulaCascadeActive = false;
      this.formulaCascadeAt = 0;
      this._cascadeChainIdx = 0;
      this.rainbowEgg = false;
      this.longTask = false;
      this._rainbowMix = 0;
      this._taskTime = 0;
      this.taskRunning = false;
      this.motionClock = 0;
      this.motionHeld = false;
      this._eggTime = 0;
      const sp = typeof global.location !== "undefined" ? new URLSearchParams(global.location.search || "") : null;
      this.lunaMineralEgg = !!(sp && (sp.get("mineral") === "1" || sp.get("egg") === "luna"));
      this._lunaMineralForced = this.lunaMineralEgg;
      this.visualTuning = { bloom: 1.0, motionSpeed: 1.0, pointScale: 1.0, dprScale: 1.0 };
      this.bhParams = { scale: 1.0, lensing: 1.0, diskGlow: 1.0, driftSpeed: 1.0 };
      this._simTime = 0;
      this.crownTime = this.crownFlare = this.crownMix = 0;
      this._simLastAt = performance.now();

      this.yaw = 0.45;
      this.pitch = 0.18;
      this.zoom = 1;
      this.spinPhase = 0;
      this.lastFrameAt = -1;
      this.lastActivityAt = performance.now();
      this.sleeping = false;
      this.fps = 0;
      this._fpsFrames = 0;
      this._fpsAt = performance.now();
      this.idleTimeoutMs = 5500;
      this.rafId = null;
      this.pointer = { x: 0.5, y: 0.35, tx: 0.5, ty: 0.35 };
      this.reducedMotion = !!(global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches);
      // 2.6：冻结验收模式下所有辅助时钟一并钉死，保证同一 URL 两次刷新像素完全一致
      if (this._frozen !== null) this.motionClock = 60000;
      // 2.8 转场定格钩子：?transit=<0..1>&from=<bodyA>（配合 ?body=<bodyB> 精确截取任意一拍）
      this._transit = null;
      this._lastTransitAt = -Infinity;
      this._compileGlyphCache = {};
      this._compileCenter = [0.5, 0.5];
      this._compileBufX = new Float32Array(4096);
      this._compileBufY = new Float32Array(4096);
      this._diskInvBuf = new Float32Array([1, 0, 0, 1]);
      this._prewarmTimer = null;
      this._prewarmIdleId = null;
      this._prewarmGen = null;
      this._prewarmKey = null;
      this._prewarmQuality = null;
      this._prewarmDone = false;
      this._transitHook = this.opts.transit && isFinite(Number(this.opts.transit.p))
        ? { p: clamp(Number(this.opts.transit.p), 0, 1), from: String(this.opts.transit.from || "") }
        : null;

      this._bodyClouds = {};
      this._bgStars = [];
      this._glCanvas = canvas;
      this._gl = null;
      this._glLost = false;
      this._vbos = {};
      // Probe shader compilation on a scratch context first, so a driver that
      // exposes WebGL2 but rejects our programs can still fall back to 2D.
      if (this._probeWebGL()) {
        try { this._initWebGL(); } catch (error) {
          this._gl = null;
          this._glRes = null;
          if (global.console && console.warn) console.warn("Mirage WebGL2 初始化失败，已降级：", (error && error.message) || error);
        }
      } else {
        this._use2DCanvas();
      }
      if (this._glCanvas && this._gl) {
        this._glCanvas.addEventListener("webglcontextlost", (ev) => {
          ev.preventDefault();
          this._glLost = true;
        });
        this._glCanvas.addEventListener("webglcontextrestored", () => {
          this._glLost = false;
          this._glRes = null;
          this._vbos = {};
          this._bodyClouds = {};
          this._orbit=null;
          this._initWebGL();
          this.resize();
          this.wake();
        });
      }

      this._buildBgStars();
      this.resize();
    }

    _use2DCanvas() {
      this._detailCanvas = this.canvas;
      this.ctx = this.canvas.getContext("2d", { alpha: true });
      this._glCanvas = document.createElement("canvas");
    }

    _probeWebGL() {
      try {
        const probe = document.createElement("canvas");
        const gl = probe.getContext("webgl2");
        if (!gl) return false;
        const compiles = (type, src) => {
          const sh = gl.createShader(type);
          if (!sh) return false;
          gl.shaderSource(sh, src);
          gl.compileShader(sh);
          const ok = !!gl.getShaderParameter(sh, gl.COMPILE_STATUS);
          gl.deleteShader(sh);
          return ok;
        };
        return compiles(gl.VERTEX_SHADER, PARTICLE_VS) && compiles(gl.FRAGMENT_SHADER, PARTICLE_FS) &&
          compiles(gl.FRAGMENT_SHADER, SPHERE_OCCLUDER_FS);
      } catch (_) {
        return false;
      }
    }

    _initWebGL() {
      try {
        const gl = this._glCanvas.getContext("webgl2", { alpha: false, antialias: false, depth: true, preserveDrawingBuffer: false });
        if (!gl) {
          this._use2DCanvas();
          return;
        }

        const compile = (type, src) => {
          const sh = gl.createShader(type);
          gl.shaderSource(sh, src);
          gl.compileShader(sh);
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(sh) || "shader error");
          }
          return sh;
        };
        const link = (vsSrc, fsSrc) => {
          const prg = gl.createProgram();
          gl.attachShader(prg, compile(gl.VERTEX_SHADER, vsSrc));
          gl.attachShader(prg, compile(gl.FRAGMENT_SHADER, fsSrc));
          gl.linkProgram(prg);
          if (!gl.getProgramParameter(prg, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(prg) || "link error");
          }
          return prg;
        };

        const pProg = link(PARTICLE_VS, PARTICLE_FS);
        const bgProg = link(QUAD_VS, BG_FS);
        const thProg = link(QUAD_VS, THRESH_FS);
        const blProg = link(QUAD_VS, BLUR_FS);
        const detailProg = link(QUAD_VS, DETAIL_FS);
        const cpProg = link(QUAD_VS, COMP_FS);
        const occProg = link(QUAD_VS, SPHERE_OCCLUDER_FS);

        const detailTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, detailTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        const quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        const hdrScene = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
        this._gl = gl;
        this._glRes = {
          pProg, bgProg, thProg, blProg, detailProg, detailTex, cpProg, occProg, quadBuf,
          hdrScene, fbos: null, uCache: new Map(), aCache: new Map()
        };
      } catch (error) {
        this._gl = null;
        throw new Error("Mirage WebGL2: " + (error.message || error));
      }
    }

    _ensureFBOs(pw, ph) {
      const gl = this._gl;
      if (!gl || !this._glRes) return;
      const bw = Math.max(64, pw >> 2), bh = Math.max(64, ph >> 2);
      const cur = this._glRes.fbos;
      if (cur && cur.pw === pw && cur.ph === ph) return;
      if (cur) for (const key of ["scene","b0","b1"]) {
        const old=cur[key];
        gl.deleteFramebuffer(old.fbo);gl.deleteTexture(old.tex);
        if(old.depth)gl.deleteRenderbuffer(old.depth);
      }

      const makeFBO = (w, h, withDepth, hdr) => {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        let rb = null;
        if (withDepth) {
          rb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
        }
        return { fbo, tex, w, h, depth: rb };
      };

      // 场景 FBO 优先 RGBA16F：低 alpha 加性粒子（如丝绒核球）可线性累积，不被 8bit 量化吞掉
      let scene = makeFBO(pw, ph, true, !!this._glRes.hdrScene);
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      if (this._glRes.hdrScene && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(scene.fbo); gl.deleteTexture(scene.tex);
        if (scene.depth) gl.deleteRenderbuffer(scene.depth);
        this._glRes.hdrScene = false;
        scene = makeFBO(pw, ph, true, false);
      }
      this._glRes.fbos = {
        pw, ph, bw, bh,
        scene,
        b0: makeFBO(bw, bh, false, false),
        b1: makeFBO(bw, bh, false, false)
      };
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _makeGlowSprite(size) {
      const c = document.createElement("canvas");
      c.width = c.height = size;
      const g = c.getContext("2d");
      const h = size / 2;
      const grd = g.createRadialGradient(h, h, 0, h, h, h);
      grd.addColorStop(0, "rgba(255,255,255,0.95)");
      grd.addColorStop(0.22, "rgba(255,255,255,0.32)");
      grd.addColorStop(0.58, "rgba(255,255,255,0.05)");
      grd.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grd;
      g.beginPath();
      g.arc(h, h, h, 0, TAU);
      g.fill();
      return c;
    }

    // 3.0 转场源码墙：1280×800 透明底离屏画布，三栏各取不同片段且起始行错开，避免重复
    _buildCodeCanvas(key) {
      const c = document.createElement("canvas");
      c.width = 1280; c.height = 800;
      const g = c.getContext("2d");
      const allKeys = Object.keys(TRANSIT_CODE_BANKS);
      const others = allKeys.filter((k) => k !== key);
      const colBanks = [
        TRANSIT_CODE_BANKS[key] || TRANSIT_CODE_BANKS.astra,
        TRANSIT_CODE_BANKS[others[0 % others.length]] || TRANSIT_CODE_BANKS.astra,
        TRANSIT_CODE_BANKS[others[1 % others.length]] || TRANSIT_CODE_BANKS.omni
      ];
      const colOffsets = [0, 9, 17];
      const cols = 3, colW = 426, x0 = 24, y0 = 16, lh = 12.6;
      const rows = Math.floor((800 - y0 * 2) / lh);
      g.textBaseline = "top";
      g.font = '11px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
      for (let col = 0; col < cols; col++) {
        const cx = x0 + col * colW;
        const bank = colBanks[col];
        const off = colOffsets[col];
        for (let r = 0; r < rows; r++) {
          const li = (off + r) % bank.length;
          const raw = bank[li];
          const y = y0 + r * lh;
          g.fillStyle = "rgba(255,255,255,0.15)";
          g.fillText(String(100 + col * 149 + r).padStart(3, " "), cx, y);
          let text = raw, alpha = 0.56;
          if (raw.startsWith("// ")) { text = raw; alpha = 0.28; }
          else if (raw.startsWith("## ")) { text = raw.slice(3); alpha = 0.84; }
          if (r % 31 === 14 && alpha < 0.8) alpha = 0.80;
          g.fillStyle = "rgba(255,255,255," + alpha.toFixed(2) + ")";
          g.fillText(text.slice(0, 52), cx + 26, y);
        }
      }
      g.fillStyle = "rgba(255,255,255,0.07)";
      for (let col = 1; col < cols; col++) g.fillRect(x0 + col * colW - 12, 0, 1, 800);
      return c;
    }

    _getCompileGlyphs(mode) {
      const formulas = [
        "L_r(mu0, mu) = 2 * mu0 / (mu0 + mu)",
        "ocean = sample(coast720x360, phi, lam)",
        "r = L * cos(lambda) * cos(lambda)",
        "theta = ln(r / r0) / tan(psi)",
        "rho(r) = rho0 * pow(1 + r*r/(a*a), -2.5)",
        "hue = fract(r * 0.62 - theta / TAU)",
        "E = M + e * sin(E)  // Kepler",
        "G_uv + Lambda*g_uv = (8*pi*G/c^4) T_uv"
      ];
      const text = formulas[mode] || formulas[7];
      const qTarget = ({ low: 1800, medium: 2400, high: 3200, ultra: 4000 })[this.quality] || 3200;
      const cacheKey = mode + "@" + qTarget;
      if (this._compileGlyphCache[cacheKey]) return this._compileGlyphCache[cacheKey];
      const cw = 780, ch = 72;
      const cv = document.createElement("canvas");
      cv.width = cw; cv.height = ch;
      const g = cv.getContext("2d");
      g.textAlign = "center"; g.textBaseline = "middle";
      g.font = '600 22px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
      g.fillStyle = "#fff";
      g.fillText(text, cw * 0.5, ch * 0.5);
      const img = g.getImageData(0, 0, cw, ch).data;
      const hits = [];
      for (let y = 0; y < ch; y += 2) {
        for (let x = 0; x < cw; x += 2) {
          if (img[(y * cw + x) * 4 + 3] > 96) hits.push([x - cw * 0.5, y - ch * 0.5]);
        }
      }
      const pts = [];
      const step = Math.max(1, hits.length / qTarget);
      for (let f = 0; f < hits.length && pts.length < qTarget; f += step) {
        const idx = Math.floor(f);
        const [dx, dy] = hits[idx];
        const s1 = Math.sin(idx * 12.9898 + mode * 78.233) * 43758.5453;
        const s2 = Math.sin(idx * 39.346 + mode * 19.17) * 24634.6345;
        const h1 = s1 - Math.floor(s1);
        const h2 = s2 - Math.floor(s2);
        pts.push({ dx, dy, h1, h2 });
      }
      const res = { text, pts };
      this._compileGlyphCache[cacheKey] = res;
      return res;
    }

    _renderCompileLine(ctx, w, h, anchorX, anchorY, radius) {
      const trn = this._transit;
      if (!trn || !trn.active || trn.fast) {
        this._compileCenter[0] = 0.5; this._compileCenter[1] = 0.5;
        return;
      }
      const p = trn.p;
      const mode = trn.mode;
      const isOmni = trn.body === "omni";
      const isCrown = trn.body === "astra" && trn.style === "crown";
      const targX = isOmni ? w * 0.72 : (isCrown ? w * 0.50 : anchorX);
      const targY = isOmni ? h * 0.28 : (isCrown ? Math.max(82, h * 0.22) : anchorY);
      const targR = isOmni ? radius * 1.42 : radius;
      const cx = isCrown ? w * 0.50 : lerp(w * 0.50, targX, 0.42);
      const cy = isCrown ? Math.max(124, h * 0.28) : lerp(h * 0.50, targY, 0.42);
      this._compileCenter[0] = cx / Math.max(w, 1);
      this._compileCenter[1] = cy / Math.max(h, 1);
      if (p < 0.28 || p > 0.89) return;
      const glyph = this._getCompileGlyphs(mode);

      // 1) 聚焦编译行：p ∈ [0.28, 0.54] 轻浮渐显、清晰定格，再逐字交棒给碎裂粒子
      const textAlpha = smoothstep(0.28, 0.37, p) * (1.0 - smoothstep(0.47, 0.55, p));
      if (textAlpha > 0.01) {
        const scale = lerp(0.95, 1.04, smoothstep(0.30, 0.46, p));
        const cyText = cy + (1.0 - smoothstep(0.28, 0.42, p)) * 6.0;
        ctx.save();
        ctx.translate(cx, cyText);
        ctx.scale(scale, scale);
        ctx.globalAlpha = textAlpha;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '600 21px "JetBrains Mono", "Cascadia Code", Consolas, monospace';
        ctx.shadowColor = isCrown ? "rgba(184, 228, 255, 0.82)" : "rgba(232, 240, 255, 0.72)";
        ctx.shadowBlur = isCrown ? 16 : 14;
        ctx.fillStyle = "#f4f7fc";
        ctx.fillText(glyph.text, 0, 0);
        ctx.restore();
      }

      // 2) 编译行逐字符错峰剥落 → 二次贝塞尔旋轨重组 → 汇入新星体：p ∈ [0.46, 0.88]
      if (p >= 0.46 && p <= 0.88) {
        const pAlpha = smoothstep(0.46, 0.51, p) * (1.0 - smoothstep(0.79, 0.88, p));
        if (pAlpha <= 0.01) return;
        const tintColors = [
          [220, 228, 240], [92, 184, 255], [255, 210, 125], [244, 184, 208],
          [242, 246, 252], [210, 232, 255], [184, 228, 255], [156, 224, 255]
        ];
        const tc = tintColors[mode] || tintColors[7];
        const tintMix = smoothstep(0.66, 0.86, p);
        const baseR = Math.round(lerp(238, tc[0], tintMix));
        const baseG = Math.round(lerp(243, tc[1], tintMix));
        const baseB = Math.round(lerp(251, tc[2], tintMix));
        const pts = glyph.pts;
        const n = Math.min(pts.length, this._compileBufX.length);
        const bxArr = this._compileBufX, byArr = this._compileBufY;
        const halfW = Math.max(w * 0.36, 1), crownSpanX = Math.min(w * 0.36, 460);
        const centerOut = mode === 6 || mode === 2 || mode === 7;

        for (let i = 0; i < n; i++) {
          const pt = pts[i];
          const sx = cx + pt.dx, sy = cy + pt.dy;
          const peel = centerOut ? clamp(Math.abs(pt.dx) / 240, 0, 1) : clamp((pt.dx + 240) / 480, 0, 1);
          const tOn = 0.46 + peel * 0.09;
          if (p < tOn - 0.02) {
            bxArr[i] = -9999; byArr[i] = -9999;
            continue;
          }
          const lp = clamp((p - tOn) / 0.33, 0, 1);
          const e = lp * lp * (3 - 2 * lp);
          let bx = 0, by = 0, tx = targX, ty = targY;
          const ang = pt.h1 * TAU;
          const rr = Math.sqrt(pt.h2) * targR * 0.92;
          if (mode === 0) {
            bx = (pt.h1 - 0.35) * 160; by = (pt.h2 - 0.5) * 70;
            tx = targX + Math.cos(ang) * rr; ty = targY + Math.sin(ang) * rr;
          } else if (mode === 1) {
            const latSign = pt.h2 < 0.5 ? -1 : 1;
            bx = (pt.h1 - 0.5) * 140; by = latSign * (40 + pt.h2 * 90);
            tx = targX + Math.cos(ang) * rr; ty = targY + Math.sin(ang) * rr;
          } else if (mode === 2) {
            bx = Math.cos(ang) * (60 + pt.h2 * 130); by = Math.sin(ang) * (60 + pt.h2 * 130);
            tx = targX + Math.cos(ang) * rr; ty = targY + Math.sin(ang) * rr;
          } else if (mode === 3) {
            const arm = (i & 1) * Math.PI + pt.h2 * 2.4;
            bx = Math.cos(arm) * (50 + pt.h2 * 120); by = Math.sin(arm) * (35 + pt.h2 * 70);
            tx = targX + Math.cos(arm) * rr * 1.15; ty = targY + Math.sin(arm) * rr * 0.55;
          } else if (mode === 4) {
            const clR = (0.18 + 0.82 * Math.sqrt(pt.h2)) * targR * 1.32 * (1.0 + 0.08 * Math.sin(pt.h2 * 18.0));
            bx = Math.cos(ang) * (45 + pt.h2 * 135); by = Math.sin(ang) * (45 + pt.h2 * 135);
            tx = targX + Math.cos(ang) * clR; ty = targY + Math.sin(ang) * clR;
          } else if (mode === 5) {
            const fanA = -0.4 + pt.h1 * TAU;
            bx = Math.cos(fanA) * (55 + pt.h2 * 140); by = Math.sin(fanA) * (55 + pt.h2 * 140);
            tx = targX + Math.cos(fanA) * rr; ty = targY + Math.sin(fanA) * rr;
          } else if (mode === 6) {
            const side = pt.dx < 0 ? -1 : 1;
            const span = 0.12 + 0.88 * pt.h2;
            bx = side * (95 + span * 210);
            by = -36 - Math.sin(span * Math.PI * 0.75) * 68;
            const arcX = side * span * crownSpanX;
            tx = w * 0.50 + arcX;
            ty = targY + (arcX / halfW) * (arcX / halfW) * 68;
          } else {
            const f2 = (i & 1) === 1;
            const fx = f2 ? w * 0.35 : w * 0.72, fy = f2 ? h * 0.62 : h * 0.28;
            bx = (fx - cx) * 0.35 + (pt.h1 - 0.5) * 70; by = (fy - cy) * 0.35 + (pt.h2 - 0.5) * 70;
            tx = fx + Math.cos(ang) * rr * 0.75; ty = fy + Math.sin(ang) * rr * 0.75;
          }
          const inv = 1 - e;
          const cpx = (sx + tx) * 0.5 + bx, cpy = (sy + ty) * 0.5 + by;
          bxArr[i] = inv * inv * sx + 2 * inv * e * cpx + e * e * tx;
          byArr[i] = inv * inv * sy + 2 * inv * e * cpy + e * e * ty;
        }

        ctx.save();
        if (mode === 5 && tintMix > 0.15) {
          const hues = ["hsl(0,88%,74%)","hsl(30,88%,74%)","hsl(60,88%,74%)","hsl(90,88%,74%)","hsl(120,88%,74%)","hsl(150,88%,74%)","hsl(180,88%,74%)","hsl(210,88%,74%)","hsl(240,88%,74%)","hsl(270,88%,74%)","hsl(300,88%,74%)","hsl(330,88%,74%)"];
          ctx.globalAlpha = pAlpha * 0.82;
          for (let b = 0; b < 12; b++) {
            ctx.fillStyle = hues[b];
            ctx.beginPath();
            for (let i = 0; i < n; i++) {
              if (bxArr[i] > -9000 && ((pts[i].h1 * 12) | 0) % 12 === b) ctx.rect(bxArr[i] - 0.9, byArr[i] - 0.9, 1.8, 1.8);
            }
            ctx.fill();
          }
        } else {
          ctx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
          const aMul = [0.42, 0.65, 0.84, 1.0];
          for (let b = 0; b < 4; b++) {
            const tw = mode === 4 ? (0.45 + 0.55 * Math.abs(Math.sin(p * 22.0 + b * 1.57))) : 1.0;
            ctx.globalAlpha = pAlpha * aMul[b] * tw;
            ctx.beginPath();
            for (let i = b; i < n; i += 4) {
              if (bxArr[i] > -9000) ctx.rect(bxArr[i] - 0.9, byArr[i] - 0.9, 1.8, 1.8);
            }
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    _getCodeTexture(key) {
      const gl = this._gl, res = this._glRes;
      if (!gl || !res) return null;
      res.codeTex = res.codeTex || {};
      if (res.codeTex[key]) return res.codeTex[key];
      const canvas = this._buildCodeCanvas(key);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      res.codeTex[key] = tex;
      return tex;
    }

    _buildBgStars() {
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.high;
      const rand = createSeededRandom(170170);
      const tints = ["#ffffff", "#dbeafe", "#fef3c7", "#e9d5ff", "#bae6fd"];
      this._bgStars = [];
      for (let i = 0; i < preset.bgStars; i++) {
        const theta = rand() * TAU;
        const u = rand() * 2 - 1;
        const phi = Math.acos(u);
        const radius = 0.45 + rand() * 0.72;
        const bright = Math.pow(rand(), 3.1);
        this._bgStars.push({
          x: Math.sin(phi) * Math.cos(theta) * radius,
          y: Math.cos(phi) * radius,
          z: Math.sin(phi) * Math.sin(theta) * radius,
          mag: 0.22 + bright * 1.45,
          phase: rand() * TAU,
          depth: 0.4 + rand() * 0.9,
          tint: tints[Math.floor(rand() * tints.length)],
          spike: bright > 0.94
        });
      }
    }

    /* ---- 为指定天体构建 10万~20万粒子缓冲 & GPU VBO ---- */
    _getBodyCloud(bodyKey) {
      const cached=this._bodyClouds[bodyKey+"@"+this.quality];
      if(cached)return cached;
      const gen=this._buildBodyCloud(bodyKey);
      let item;
      do{item=gen.next();}while(!item.done);
      return item.value;
    }

    // Astra 旋涡星系（astra / astra-omni）：倾斜椭圆轨道（Lin–Shu 密度波）+ Sérsic 核球。
    // 每条椭圆上粒子按平近点角均匀等距排列，旋臂由椭圆族拥挤自然形成（m=2 主旋臂）。
    *_fillSpiralGalaxy(o) {
      const { count, rand, px, py, pz, pr, pg, pb, pa, psize, player, pflag, orbit, links, hubs } = o;
      const tiltPt = o.tiltPt;
      const dScale = o.dScale;
      const heroCount = o.heroCoords.length;
      const coreCount = Math.floor(count * o.coreFrac);
      const armCount = Math.floor(count * o.armFrac);
      const dustCount = Math.floor(count * o.dustFrac);
      const starCount = count - coreCount - armCount - dustCount - heroCount;
      const spiralK = o.spiralK !== undefined ? o.spiralK : 2.55;
      const spiralB = o.spiralB !== undefined ? o.spiralB : 3.1;
      const aMin = 0.12, aMax = 1.5;
      const fract = (x) => x - Math.floor(x);
      const hash31 = (x, y, z) => fract(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453);
      // 与顶点着色器 orbitPos(t=0) 完全一致的初始位置（2D 回退与首帧一致）
      const orbitInit = (oa, eSigned, th0, M0) => {
        const e = Math.abs(eSigned);
        let E = M0;
        for (let it = 0; it < 3; it++) E -= (E - e * Math.sin(E) - M0) / Math.max(0.08, 1 - e * Math.cos(E));
        const ex = oa * Math.cos(E);
        const ey = oa * (1 - e) * Math.sin(E);
        const ca = Math.cos(th0), sa = Math.sin(th0);
        const gx = ex * ca - ey * sa;
        const gz = ex * sa + ey * ca;
        const seed = hash31(oa * 13.0, M0 * 7.0, e * 3.0);
        let gy = (seed - 0.5) * 0.035 * (0.35 + oa * 0.55);
        if (eSigned < 0) gy *= 0.45;
        return tiltPt(gx, gy, gz);
      };
      // 2.5 真对数螺线 th0(a) = armBase + K·ln(1 + B·a)：局部螺距系数 a·th0'(a) = a·K·B/(1+B·a)
      const kAt = (a) => (spiralK * spiralB * a) / (1 + spiralB * a);
      // 扁率 e(a)：b = a(1-e)，椭圆族不相交且拥挤度适中（kAt·e(2-e)/2 ≤ 0.60(1-e)，对比度 ≤ 4:1）
      // 解析上限保证 e(a) 连续，旋臂轨迹不出现折点
      const eOf = (a) => {
        const eRaw = Math.min(0.30, o.eBase + o.eGrow * smoothstep(0.10, 1.0, a));
        const qa = 0.5 * kAt(a); // A = qa·e(2-e)
        const bb = 2 * qa + 0.60;
        const disc = Math.max(0, bb * bb - 4 * qa * 0.60);
        const eMax = qa > 1e-6 ? (bb - Math.sqrt(disc)) / (2 * qa) : 0.30;
        return Math.min(eRaw, eMax);
      };
      const th0Of = (a) => o.armBase + spiralK * Math.log(1.0 + a * spiralB);
      // 2.5 盘面基底色：老年盘星暖黄 / 淡银蓝（旋臂蓝粉由顶点着色器按实时密度波相位动态赋予）
      const oldWarm = [[255, 190, 112], [250, 172, 92], [245, 158, 84], [255, 206, 140]];
      const oldBlue = [[96, 148, 252], [70, 122, 242], [128, 176, 252]];
      const bulgeCols = [[255, 170, 82], [255, 186, 100], [255, 200, 122]];
      // 指数盘采样表：p(a) ∝ a·exp(-a/0.66)，内缘截断避免中心堆积
      const cdfN = 256, aCdf = new Float64Array(cdfN + 1);
      let aSum = 0;
      for (let i = 0; i < cdfN; i++) {
        const a = aMin + ((i + 0.5) / cdfN) * (aMax - aMin);
        aSum += a * Math.exp(-a / 0.66) * (1 - Math.exp(-Math.pow(a / 0.20, 3)));
        aCdf[i + 1] = aSum;
      }
      for (let i = 1; i <= cdfN; i++) aCdf[i] /= aSum;
      const sampleA = (u) => {
        u = clamp(u, 0, 0.999999);
        let lo = 0, hi = cdfN;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (aCdf[mid] <= u) lo = mid; else hi = mid;
        }
        return aMin + ((lo + 0.5) / cdfN) * (aMax - aMin);
      };

      let idx = 0;
      // 1. 核球：Sérsic n≈4，扁椭球 1.16 / 0.42，丝绒暖金低 alpha（告别死白大饼）
      const sersic = makeSersicSampler(4, 0.16, 0.48);
      for (let i = 0; i < coreCount; i++) {
        if ((i & 511) === 0) yield;
        const r = sersic(rand());
        const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
        const gx = Math.sin(ph) * Math.cos(th) * r * 1.16;
        const gy = Math.cos(ph) * r * 0.42;
        const gz = Math.sin(ph) * Math.sin(th) * r * 1.16;
        const p = tiltPt(gx, gy, gz);
        const col = bulgeCols[Math.floor(rand() * bulgeCols.length)];
        const fall = Math.exp(-r * 4.0);
        px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
        pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
        pa[idx] = clamp((0.00046 + fall * 0.0011) * dScale, 0.00038, 0.0015);
        psize[idx] = 11.0 + fall * 14.0;
        player[idx] = 0; pflag[idx] = 0;
        idx++;
      }
      // 椭圆轨道族
      const nOrb = Math.max(96, Math.round(armCount / 150));
      const armA = new Float64Array(nOrb), armE = new Float64Array(nOrb), armTh = new Float64Array(nOrb);
      const armPhi = new Float64Array(nOrb), armCap = new Float64Array(nOrb);
      for (let j = 0; j < nOrb; j++) {
        const a = sampleA((j + 0.5) / nOrb);
        const e = eOf(a);
        armA[j] = a; armE[j] = e; armTh[j] = th0Of(a);
        armPhi[j] = 0;
        armCap[j] = 0.5 * kAt(a) * e * (2 - e); // A = kAt·e(2-e)/2，J ∝ |b + A·sin 2E|
      }
      // 2. 旋臂弥散盘：M0 有序等距；长轴叠加本轮径向舒张 a_j = a·(1+0.11·gauss)，
      //    20% 为低偏心率宽幅弥散盘星（e∈[0.08,0.14]，随机朝向）填满臂间与外盘晕，打破管道硬边
      for (let j = 0; j < nOrb; j++) {
        if ((j & 7) === 0) yield;
        const a = armA[j], e = armE[j], th0 = armTh[j];
        const nPer = Math.floor(armCount / nOrb) + (j < armCount % nOrb ? 1 : 0);
        for (let s = 0; s < nPer && idx < count; s++) {
          const M0 = (s + 0.1 * (rand() - 0.5)) * TAU / nPer;
          const gauss = (rand() + rand() + rand() + rand() - 2.0) * 1.732;
          const aj = clamp(a * (1 + 0.11 * gauss), aMin * 0.55, aMax * 1.12);
          const diffuse = rand() < 0.16;
          const ej = diffuse ? 0.08 + rand() * 0.06 : e;
          const thj = diffuse ? rand() * TAU : th0;
          const p = orbitInit(aj, ej, thj, M0);
          const noise = fbm3(p.x * 2.1 + 2.1, p.y * 2.1, p.z * 2.1 - 1.7, 3, 91);
          let col, baseA, size;
          if (aj < 0.40 && !diffuse) {
            col = rand() < 0.80 ? bulgeCols[Math.floor(rand() * bulgeCols.length)] : oldBlue[Math.floor(rand() * oldBlue.length)];
            baseA = 0.0016; size = 10 + rand() * 8;
          } else if (diffuse) {
            const blueish = (aj > 0.85 && rand() < 0.55) || rand() < 0.35;
            col = blueish ? oldBlue[Math.floor(rand() * oldBlue.length)] : oldWarm[Math.floor(rand() * oldWarm.length)];
            baseA = 0.0009; size = 9 + rand() * 8;
          } else {
            const blueish = aj > 1.05 ? rand() < 0.55 : rand() < 0.30;
            col = blueish ? oldBlue[Math.floor(rand() * oldBlue.length)] : oldWarm[Math.floor(rand() * oldWarm.length)];
            baseA = 0.0052; size = 9 + rand() * 9 + noise * 4;
          }
          const mask = 0.68 + 0.32 * Math.pow(clamp((noise - 0.10) / 0.90, 0.0, 1.0), 1.1);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(baseA * mask * dScale, 0.0008, 0.0075);
          psize[idx] = size;
          player[idx] = 0; pflag[idx] = 0;
          orbit[idx * 4] = aj; orbit[idx * 4 + 1] = ej; orbit[idx * 4 + 2] = thj; orbit[idx * 4 + 3] = M0;
          idx++;
        }
      }
      // 3. 暗尘埃带（layer 1）：避开核球 a ≥ 0.40，横向相位散开 ±0.28 rad + fBm 团块镂空
      const dustOrb = [];
      for (let j = 0; j < nOrb; j++) if (armA[j] >= 0.40) dustOrb.push(j);
      const dn = Math.max(1, dustOrb.length);
      for (let di = 0; di < dn; di++) {
        if ((di & 7) === 0) yield;
        const j = dustOrb[di];
        const a = armA[j], e = armE[j], th0 = armTh[j];
        const aFade = smoothstep(0.40, 0.58, a);
        const nPer = Math.floor(dustCount / dn) + (di < dustCount % dn ? 1 : 0);
        for (let s = 0; s < nPer && idx < count; s++) {
          // 旋臂峰位于 E = 3π/4 与 7π/4；尘埃落在旋臂内侧（峰位之后约 0.26 rad），宽幅散开
          const armSide = (s & 1) === 0 ? 0 : Math.PI;
          const Ed = 0.75 * Math.PI + armSide - 0.26 + 0.12 * Math.sin(s * 2.3 + j) + (rand() - 0.5) * 0.56;
          const M0 = Ed - e * Math.sin(Ed);
          const p = orbitInit(a, -e, th0, M0);
          const nDust = fbm3(p.x * 3.0, p.y * 3.0, p.z * 3.0, 3, 47);
          const clump = smoothstep(0.26, 0.72, nDust);
          const col = o.dustDark[Math.floor(rand() * o.dustDark.length)];
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp((0.0008 + clump * 0.0026) * aFade * dScale, 0.0004, 0.0040);
          psize[idx] = 14.0 + rand() * 12.0;
          player[idx] = 1; pflag[idx] = 1;
          orbit[idx * 4] = a; orbit[idx * 4 + 1] = -e; orbit[idx * 4 + 2] = th0; orbit[idx * 4 + 3] = M0;
          idx++;
        }
      }
      // 4. 针尖恒星盘（layer 2）：沿椭圆轨道有序排列，基底为老年暖黄/淡银蓝（蓝粉由着色器实时赋予）
      for (let j = 0; j < nOrb && idx < count; j++) {
        if ((j & 7) === 0) yield;
        const a = armA[j], e = armE[j], th0 = armTh[j];
        const nPer = Math.floor(starCount / nOrb) + (j < starCount % nOrb ? 1 : 0);
        const phase0 = rand() * TAU;
        for (let s = 0; s < nPer && idx < count; s++) {
          const M0 = phase0 + (s + 0.1 * (rand() - 0.5)) * TAU / nPer;
          const gauss = (rand() + rand() + rand() + rand() - 2.0) * 1.732;
          const aj = clamp(a * (1 + 0.09 * gauss), aMin * 0.55, aMax * 1.12);
          const p = orbitInit(aj, e, th0, M0);
          const br = Math.pow(rand(), o.starBrightPow);
          const temp = rand();
          let col;
          if (temp < 0.22) col = [246, 248, 255];
          else if (temp < 0.22 + (aj > 1.0 ? 0.45 : 0.26)) col = oldBlue[Math.floor(rand() * oldBlue.length)];
          else col = oldWarm[Math.floor(rand() * oldWarm.length)];
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(0.16 + br * 0.74, 0.10, 0.92);
          psize[idx] = 1.05 + br * 1.30;
          player[idx] = 2; pflag[idx] = 2;
          orbit[idx * 4] = aj; orbit[idx * 4 + 1] = e; orbit[idx * 4 + 2] = th0; orbit[idx * 4 + 3] = M0;
          if (br > 0.84 && hubs.length < 30) hubs.push({ x: p.x, y: p.y, z: p.z });
          idx++;
        }
      }
      // 5. 前景与核周十字衍射主星（layer 3，不参与轨道）
      for (let k2 = 0; k2 < heroCount && idx < count; k2++) {
        const h = o.heroCoords[k2];
        px[idx] = h[0]; py[idx] = h[1]; pz[idx] = h[2];
        pr[idx] = h[3][0]; pg[idx] = h[3][1]; pb[idx] = h[3][2];
        pa[idx] = 0.92; psize[idx] = h[4];
        player[idx] = 3; pflag[idx] = 3;
        hubs.push({ x: h[0], y: h[1], z: h[2] });
        idx++;
      }
      while (idx < count) {
        px[idx] = 0; py[idx] = 0; pz[idx] = 0;
        pr[idx] = 0; pg[idx] = 0; pb[idx] = 0;
        pa[idx] = 0; psize[idx] = 0; player[idx] = 0;
        idx++;
      }
      for (let i = 0; i < hubs.length && links.length < 38; i++) {
        for (let j = i + 1; j < hubs.length && links.length < 38; j++) {
          if (Math.hypot(hubs[i].x - hubs[j].x, hubs[i].y - hubs[j].y, hubs[i].z - hubs[j].z) < 0.56) {
            links.push([hubs[i], hubs[j]]);
          }
        }
      }
    }

    // Yield only while preparing an uncached destination. The old sky keeps
    // rendering instead of stalling midway through the orbit.
    *_buildBodyCloud(bodyKey) {
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.high;
      const cacheKey = bodyKey + "@" + this.quality;
      if (this._bodyClouds[cacheKey]) return this._bodyClouds[cacheKey];

      const count = bodyKey === "astra" ? preset.clusterCount : preset.bodyCount;
      const px = new Float32Array(count);
      const py = new Float32Array(count);
      const pz = new Float32Array(count);
      const pr = new Uint8Array(count);
      const pg = new Uint8Array(count);
      const pb = new Uint8Array(count);
      const pa = new Float32Array(count);
      const psize = new Float32Array(count);
      const player = new Uint8Array(count);
      const pcity = new Uint8Array(count);
      const pflag = new Float32Array(count); // 0=land/default, 1=ocean, 2=city
      const heroes = [];
      const links = [];
      let orbit = null; // 仅 Astra 星系云使用：vec4(a, eSigned, theta0, M0)

      if (bodyKey === "astra") {
        const rand = createSeededRandom(31337);
        const hubs = [];
        const dScale = Math.sqrt(265000 / Math.max(120000, count));
        orbit = new Float32Array(count * 4);
        const tiltX = 0.92, tiltZ = -0.34;
        const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
        const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
        const tiltPt = (gx, gy, gz) => {
          const y1 = gy * cx - gz * sx;
          const z1 = gz * cx + gy * sx;
          return { x: gx * cz - y1 * sz, y: y1 * cz + gx * sz, z: z1 };
        };
        const heroCoords = [
          [ 0.02,  0.01,  0.04, [255, 240, 212], 26],
          [ 0.44,  0.12,  0.14, [205, 234, 255], 24],
          [-0.48, -0.10, -0.12, [195, 228, 255], 24],
          [ 0.70, -0.08,  0.18, [235, 246, 255], 21],
          [-0.66,  0.14, -0.16, [255, 230, 194], 21],
          [ 0.24, -0.20,  0.20, [185, 224, 255], 19],
          [-0.22,  0.22, -0.18, [225, 242, 255], 19],
          [ 0.90,  0.05,  0.10, [190, 226, 255], 18],
          [-0.88, -0.04, -0.08, [255, 234, 200], 18],
          [ 0.12,  0.30,  0.06, [215, 238, 255], 17],
          [-0.18, -0.28,  0.08, [235, 246, 255], 17],
          [ 0.56,  0.22, -0.08, [195, 228, 255], 16]
        ];
        yield* this._fillSpiralGalaxy({
          count, rand, px, py, pz, pr, pg, pb, pa, psize, player, pflag, orbit, links, hubs,
          tiltPt, dScale, heroCoords,
          coreFrac: 0.22, armFrac: 0.56, dustFrac: 0.12,
          armBase: 0, spiralK: 2.55, spiralB: 3.1, eBase: 0.22, eGrow: 0.08, starBrightPow: 3.2,
          coreWarm: [[255, 226, 176], [255, 198, 138], [246, 168, 118], [255, 240, 210]],
          armBlue: [[124, 188, 255], [84, 152, 242], [168, 214, 255], [102, 170, 248]],
          armRose: [[240, 108, 168], [218, 82, 154], [246, 142, 184]],
          outerInd: [[90, 64, 186], [64, 46, 154], [48, 34, 126]],
          dustDark: [[26, 16, 11], [34, 22, 15]]
        });
      } else if (bodyKey === "astra-omni") {
        // 真实深空 HDR 紫蓝旋涡星系：Sérsic 暖金核球 + 密度波双主旋臂 + H-II 星云结 + 暗尘埃缝
        const rand = createSeededRandom(31337);
        const hubs = [];
        const dScale = Math.sqrt(265000 / Math.max(120000, count));
        orbit = new Float32Array(count * 4);
        const tiltX = 0.96, tiltZ = -0.34;
        const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
        const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
        const tiltPt = (gx, gy, gz) => {
          const y1 = gy * cx - gz * sx;
          const z1 = gz * cx + gy * sx;
          return { x: gx * cz - y1 * sz, y: y1 * cz + gx * sz, z: z1 };
        };
        const heroCoords = [
          [ 0.02,  0.01,  0.04, [255, 240, 212], 26],
          [ 0.44,  0.12,  0.14, [205, 234, 255], 24],
          [-0.48, -0.10, -0.12, [195, 228, 255], 24],
          [ 0.70, -0.08,  0.18, [235, 246, 255], 21],
          [-0.66,  0.14, -0.16, [255, 230, 194], 21],
          [ 0.24, -0.20,  0.20, [185, 224, 255], 19],
          [-0.22,  0.22, -0.18, [225, 242, 255], 19],
          [ 0.90,  0.05,  0.10, [190, 226, 255], 18],
          [-0.88, -0.04, -0.08, [255, 234, 200], 18],
          [ 0.12,  0.30,  0.06, [215, 238, 255], 17],
          [-0.18, -0.28,  0.08, [235, 246, 255], 17],
          [ 0.56,  0.22, -0.08, [195, 228, 255], 16],
          [-0.36,  0.28,  0.12, [244, 182, 224], 16],
          [ 0.34, -0.26, -0.10, [196, 181, 253], 16]
        ];
        yield* this._fillSpiralGalaxy({
          count, rand, px, py, pz, pr, pg, pb, pa, psize, player, pflag, orbit, links, hubs,
          tiltPt, dScale, heroCoords,
          coreFrac: 0.24, armFrac: 0.54, dustFrac: 0.09,
          armBase: 0.35, spiralK: 2.55, spiralB: 3.1, eBase: 0.23, eGrow: 0.08, starBrightPow: 2.9,
          coreWarm: [[255, 240, 208], [255, 214, 158], [255, 248, 232]],
          armBlue: [[96, 165, 250], [125, 211, 252], [147, 197, 253]],
          armRose: [[244, 114, 182], [232, 121, 249], [251, 113, 133]],
          outerInd: [[99, 102, 241], [79, 70, 229], [67, 56, 202]],
          dustDark: [[24, 15, 11], [32, 21, 16]]
        });
      } else if (bodyKey === "astra-cluster") {
        // 纯白水波星团（astra-cluster）：去除糊芯厚雾，3D 倾角水面同心波纹环 + 尖锐针尖星点
        const rand = createSeededRandom(51501);
        const cxT = 0.605820, sxT = 0.795601, czT = 0.942755, szT = -0.333487;
        let idx = 0;
        const writeClusterPt = (lx, ly, lz, rgb, a, sz, lyr, flg) => {
          const ry1 = ly * cxT - lz * sxT;
          const rz1 = lz * cxT + ly * sxT;
          px[idx] = lx * czT - ry1 * szT;
          py[idx] = ry1 * czT + lx * szT;
          pz[idx] = rz1;
          pr[idx] = rgb[0]; pg[idx] = rgb[1]; pb[idx] = rgb[2];
          pa[idx] = a; psize[idx] = sz; player[idx] = lyr; pflag[idx] = flg;
          idx++;
        };
        const pureW = [[252, 253, 255], [244, 247, 252], [236, 241, 248]];
        const pearlW = [[224, 230, 240], [212, 220, 232], [198, 206, 220]];

        const heroCount = 40;
        const nebCount = Math.floor(count * 0.04);
        const ringCount = Math.floor(count * 0.52);
        const filCount = Math.floor(count * 0.30);
        const jewelCount = count - nebCount - ringCount - filCount - heroCount;

        // 1. 4% 极淡银白薄雾（微弱星心柔辉，不糊中心）
        for (let k = 0; k < nebCount; k++) {
          if ((k & 511) === 0) yield;
          const r = 0.04 + Math.pow(rand(), 1.25) * 2.20;
          const th = rand() * TAU;
          const ly = (rand() - 0.5) * 0.20 * (1 + r * 0.4);
          const col = pearlW[Math.floor(rand() * pearlW.length)];
          const a = clamp(0.00014 + Math.exp(-r * 1.65) * 0.00042, 0.00010, 0.00056);
          writeClusterPt(Math.cos(th) * r, ly, Math.sin(th) * r, col, a, 12.0 + rand() * 14.0, 0, 0);
        }

        // 2. 52% 有序同心水波环（18 层同心驻波环 + 黄金角分布 + 内 3 环柔化避免死板靶心）
        const RINGS = 18;
        for (let k = 0; k < ringCount; k++) {
          if ((k & 511) === 0) yield;
          const ringIdx = Math.floor((k / ringCount) * RINGS);
          const rBase = 0.012 + Math.pow((ringIdx + 0.45) / RINGS, 1.18) * 2.28;
          const th = k * GOLDEN_ANGLE + (rand() - 0.5) * 0.08;
          const angAmp = 0.016 * smoothstep(0.18, 0.65, rBase);
          const innerSoft = ringIdx < 3 ? (rand() - 0.5) * 0.075 * (1 - ringIdx / 3) : 0;
          const rMod = Math.max(0.004, rBase + innerSoft + angAmp * Math.sin(th * 3 + ringIdx * 1.1) + (rand() - 0.5) * (0.016 + 0.016 * rBase));
          const ly = (rand() - 0.5) * (0.035 + 0.085 * rMod) + Math.sin(rMod * 11.5) * 0.025;
          const innerAtt = smoothstep(0.02, 0.34, rMod) * 0.52 + 0.48;
          const pa0 = clamp((0.085 + Math.pow(rand(), 2.0) * 0.34) * innerAtt, 0.06, 0.44);
          const sz = 0.78 + Math.pow(rand(), 2.4) * 0.85;
          const col = rand() < 0.52 ? pureW[Math.floor(rand() * pureW.length)] : pearlW[Math.floor(rand() * pearlW.length)];
          writeClusterPt(Math.cos(th) * rMod, ly, Math.sin(th) * rMod, col, pa0, sz, 2, 2);
        }

        // 3. 30% 精微干涉丝缕与外围稀疏星尘（打破死板几何环，营造水波干涉质感）
        for (let k = 0; k < filCount; k++) {
          if ((k & 511) === 0) yield;
          const r = 0.015 + Math.pow(rand(), 0.96) * 2.68;
          let th = rand() * TAU;
          th += 0.18 * Math.sin(th * 5 + r * 4.2);
          const ly = (rand() - 0.5) * (0.24 + 0.52 * r);
          const pa0 = clamp((0.055 + Math.pow(rand(), 2.3) * 0.28) * (0.45 + 0.55 * Math.exp(-r * 0.42)), 0.045, 0.36);
          const sz = 0.72 + Math.pow(rand(), 2.3) * 0.70;
          const col = pearlW[Math.floor(rand() * pearlW.length)];
          writeClusterPt(Math.cos(th) * r, ly, Math.sin(th) * r, col, pa0, sz, 2, 2);
        }

        // 4. 14% 针尖碎钻亮星（分布于各水波波峰区，颗颗分明）
        for (let k = 0; k < jewelCount; k++) {
          if ((k & 511) === 0) yield;
          const r = 0.04 + Math.pow(rand(), 0.88) * 2.42;
          const th = rand() * TAU;
          const ly = (rand() - 0.5) * (0.08 + 0.20 * r);
          const pa0 = 0.40 + Math.pow(rand(), 1.7) * 0.54;
          const sz = 1.25 + Math.pow(rand(), 2.1) * 1.05;
          const col = pureW[Math.floor(rand() * pureW.length)];
          writeClusterPt(Math.cos(th) * r, ly, Math.sin(th) * r, col, clamp(pa0, 0.34, 0.94), sz, 2, 2);
        }

        // 5. 40 颗纯白主星（分布在多个波纹环上，带十字衍射微芒）
        for (let k = 0; k < heroCount && idx < count; k++) {
          const r = 0.04 + Math.pow((k + 0.5) / heroCount, 0.95) * 1.88;
          const th = k * GOLDEN_ANGLE * 3.0;
          const ly = (rand() - 0.5) * 0.16;
          writeClusterPt(Math.cos(th) * r, ly, Math.sin(th) * r, [252, 253, 255], 0.58 + rand() * 0.34, 6.5 + rand() * 7.5, 3, 3);
        }
      } else if (bodyKey === "sun") {
        const rand = createSeededRandom(10101);
        const DEG = Math.PI / 180;
        const layer0 = Math.floor(count * 0.78);

        // 2.1R 真实双极黑子群：北纬 +16° 与南纬 -21° 各一组（前导大黑子 + 尾随小黑子，经度相距 7°~10°）
        const spotSpecs = [
          { lat: 16 * DEG, lon: 0.20, r: 0.042 },
          { lat: 16 * DEG, lon: 0.20 - 8.6 * DEG, r: 0.024 },
          { lat: -21 * DEG, lon: 1.12, r: 0.040 },
          { lat: -21 * DEG, lon: 1.12 - 7.8 * DEG, r: 0.022 }
        ];
        const spots = spotSpecs.map((sp) => {
          const c = geoToVec3(sp.lat, sp.lon);
          return { c, frame: tangentFrame(c), r: sp.r, lat: sp.lat, lon: sp.lon };
        });
        // 半影：每个黑子 20~28 条清晰分离的径向细丝，每条 7 粒，rho ∈ [1.00r, 1.75r]
        const PEN_PER = 7;
        let penTotal = 0;
        for (const sp of spots) {
          sp.nFil = 20 + Math.floor(rand() * 5);
          sp.filPhase = rand() * TAU;
          penTotal += sp.nFil * PEN_PER;
        }
        const latticeCount = Math.max(0, layer0 - penTotal);

        // 米粒/超米粒中心：切平面确定性抖动（种子 5778），光球粒子仍为低抖动斐波那契有序晶格
        const GRAN_N = 2600, SUPER_N = 320;
        const granSpacing = Math.sqrt(4 * Math.PI / GRAN_N);
        const superSpacing = Math.sqrt(4 * Math.PI / SUPER_N);
        const granPts = jitteredFibSphere(GRAN_N, 0.36 * granSpacing, 5778);
        const superPts = jitteredFibSphere(SUPER_N, 0.36 * superSpacing, 5781);
        const granGrid = makeNearestGrid(granPts, granSpacing * 1.35);
        const superGrid = makeNearestGrid(superPts, superSpacing * 1.35);

        let idx = 0;
        for (let i = 0; i < latticeCount; i++) {
          if ((i & 511) === 0) yield;
          const y = clamp(1 - (i / Math.max(1, latticeCount - 1)) * 2 + (rand() - 0.5) * 0.006, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + (rand() - 0.5) * 0.007;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          // 米粒：中心亮、边界暗，对比约 25%
          const g = granGrid.nearest(x, y, z);
          const d1 = Math.sqrt(g[0]), d2 = Math.sqrt(g[1]);
          const edge = clamp((d2 - d1) / (granSpacing * 0.55), 0, 1);
          let gain = 0.75 + 0.25 * smoothstep(0.0, 1.0, edge);
          // 超米粒调制 ±5%
          const sg = superGrid.nearest(x, y, z);
          const s1 = Math.sqrt(sg[0]), s2 = Math.sqrt(sg[1]);
          const sedge = clamp((s2 - s1) / (superSpacing * 0.6), 0, 1);
          gain *= 0.95 + 0.10 * smoothstep(0.0, 1.0, sedge);
          const hot = clamp((gain - 0.70) / 0.36, 0, 1);
          let r = Math.round(lerp(232, 255, hot));
          let gg = Math.round(lerp(108, 238, hot));
          let b = Math.round(lerp(22, 180, hot * hot));
          let a = 1.0;
          let size = 2.35;
          for (let s = 0; s < spots.length; s++) {
            const sp = spots[s];
            const ca = x * sp.c[0] + y * sp.c[1] + z * sp.c[2];
            if (ca < 0.88) continue;
            const ang = Math.acos(clamp(ca, -1, 1));
            if (ang < sp.r) {
              const k = clamp(ang / sp.r, 0, 1);
              r = Math.round(lerp(32, 95, k));
              gg = Math.round(lerp(10, 32, k));
              b = Math.round(lerp(3, 8, k));
              a = 0.98;
              size = 2.1;
              break;
            }
          }
          px[idx] = x; py[idx] = y; pz[idx] = z;
          pr[idx] = r; pg[idx] = gg; pb[idx] = b;
          pa[idx] = a; psize[idx] = size; player[idx] = 0;
          idx++;
        }
        // 半影细丝（r_sphere = 1.001 紧贴光球）
        for (let s = 0; s < spots.length; s++) {
          const sp = spots[s];
          for (let f = 0; f < sp.nFil; f++) {
            if ((f & 31) === 0) yield;
            const psi = sp.filPhase + (f / sp.nFil) * TAU + (rand() - 0.5) * 0.04;
            for (let m = 0; m < PEN_PER; m++) {
              const t = m / (PEN_PER - 1);
              const rho = sp.r * (1.0 + 0.75 * t) + (rand() - 0.5) * sp.r * 0.015;
              const pt = spherePoint(sp.c, sp.frame, rho, psi + (rand() - 0.5) * 0.02);
              px[idx] = pt[0] * 1.001; py[idx] = pt[1] * 1.001; pz[idx] = pt[2] * 1.001;
              pr[idx] = Math.round(lerp(112, 236, t));
              pg[idx] = Math.round(lerp(38, 148, t));
              pb[idx] = Math.round(lerp(10, 60, t));
              pa[idx] = 0.88; psize[idx] = 1.5; player[idx] = 0;
              idx++;
            }
          }
        }

        // 日冕：活动区磁拱 40 条 + 全球冕盔闭合磁拱 110 条 + 极区/冕盔尖顶开放流束 80 条 + 内冕弥散辉光
        let cIdx = layer0;
        // 磁轴：相对地理自转轴倾斜 8°
        const mAxis = geoToVec3(Math.PI / 2 - 8 * DEG, 0.65);
        let e1x = mAxis[1] * 1 - mAxis[2] * 0, e1y = mAxis[2] * 0 - mAxis[0] * 1, e1z = 0;
        {
          // cross(mAxis, [0,0,1])
          e1x = mAxis[1]; e1y = -mAxis[0]; e1z = 0;
          const l = Math.hypot(e1x, e1y, e1z) || 1;
          e1x /= l; e1y /= l; e1z /= l;
        }
        const e2x = mAxis[1] * e1z - mAxis[2] * e1y;
        const e2y = mAxis[2] * e1x - mAxis[0] * e1z;
        const e2z = mAxis[0] * e1y - mAxis[1] * e1x;
        const magDir = (latMag, lonMag) => {
          const cl = Math.cos(latMag), sl = Math.sin(latMag);
          const c = Math.cos(lonMag), s = Math.sin(lonMag);
          return [
            cl * (c * e1x + s * e2x) + sl * mAxis[0],
            cl * (c * e1y + s * e2y) + sl * mAxis[1],
            cl * (c * e1z + s * e2z) + sl * mAxis[2]
          ];
        };
        const normalize3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

        // (a) 活动区局部磁拱 40 条：连接两组双极黑子正负极；前 4 条为 Hα 瑰红日珥
        const ARCH_COUNT = 40;
        for (let i = 0; i < ARCH_COUNT && cIdx < count; i++) {
          if ((i & 7) === 0) yield;
          const grp = i % 2;
          const spA = spots[grp * 2], spB = spots[grp * 2 + 1];
          const spreadA = 0.010 + (i % 5) * 0.012;
          const offA = (rand() - 0.5) * 2 * spreadA;
          const offB = (rand() - 0.5) * 2 * spreadA;
          const fa = spA.frame, fb = spB.frame;
          const A = normalize3([
            spA.c[0] + fa.ex * offA + fa.nx * (rand() - 0.5) * 0.02,
            spA.c[1] + fa.ey * offA + fa.ny * (rand() - 0.5) * 0.02,
            spA.c[2] + fa.ez * offA + fa.nz * (rand() - 0.5) * 0.02
          ]);
          const B = normalize3([
            spB.c[0] + fb.ex * offB + fb.nx * (rand() - 0.5) * 0.02,
            spB.c[1] + fb.ey * offB + fb.ny * (rand() - 0.5) * 0.02,
            spB.c[2] + fb.ez * offB + fb.nz * (rand() - 0.5) * 0.02
          ]);
          const halpha = i < 4;
          const apex = halpha ? 1.03 + rand() * 0.035 : 1.04 + rand() * 0.24;
          const n = 60 + Math.floor(rand() * 31);
          const omega = Math.acos(clamp(A[0] * B[0] + A[1] * B[1] + A[2] * B[2], -1, 1));
          const so = Math.sin(omega) || 1e-6;
          for (let k = 0; k < n && cIdx < count; k++) {
            const s = (k + 0.5) / n;
            const sa = omega > 1e-3 ? Math.sin((1 - s) * omega) / so : 1 - s;
            const sb = omega > 1e-3 ? Math.sin(s * omega) / so : s;
            const dir = normalize3([A[0] * sa + B[0] * sb, A[1] * sa + B[1] * sb, A[2] * sa + B[2] * sb]);
            const rr = 1.002 + (apex - 1.002) * Math.sin(Math.PI * s);
            px[cIdx] = dir[0] * rr; py[cIdx] = dir[1] * rr; pz[cIdx] = dir[2] * rr;
            if (halpha) {
              pr[cIdx] = 255; pg[cIdx] = 44; pb[cIdx] = 66;
              pa[cIdx] = 0.10 + 0.16 * Math.pow(Math.sin(Math.PI * s), 0.7);
            } else {
              const kk = clamp((rr - 1.0) / 0.28, 0, 1);
              pr[cIdx] = 255;
              pg[cIdx] = Math.round(lerp(240, 188, kk));
              pb[cIdx] = Math.round(lerp(212, 118, kk));
              pa[cIdx] = 0.045 + 0.10 * Math.pow(Math.sin(Math.PI * s), 0.8);
            }
            psize[cIdx] = 1.4; player[cIdx] = 1;
            cIdx++;
          }
        }
        // (b) 全球冕盔闭合磁拱 110 条：L ∈ [1.04, 1.58]，磁轴倾 8°，黄金角落点，alpha 按拱顶高度平滑渐隐
        const HELMET_COUNT = 110;
        for (let i = 0; i < HELMET_COUNT && cIdx < count; i++) {
          if ((i & 7) === 0) yield;
          const L = 1.04 + 0.54 * ((i * 0.61803398875) % 1);
          const footLon = (i * GOLDEN_ANGLE) % TAU;
          const lamMax = Math.acos(clamp(1 / Math.sqrt(L), -1, 1));
          const n = 70 + Math.floor(rand() * 41);
          for (let k = 0; k < n && cIdx < count; k++) {
            const lam = -lamMax + (2 * lamMax) * ((k + 0.5) / n);
            const cl = Math.cos(lam);
            const rr = Math.max(1.001, L * cl * cl);
            const dir = magDir(lam, footLon);
            px[cIdx] = dir[0] * rr; py[cIdx] = dir[1] * rr; pz[cIdx] = dir[2] * rr;
            const kk = clamp((rr - 1.0) / 0.58, 0, 1);
            pr[cIdx] = 255;
            pg[cIdx] = Math.round(lerp(244, 182, kk));
            pb[cIdx] = Math.round(lerp(224, 104, kk));
            pa[cIdx] = 0.44 * Math.pow(clamp((1.62 - rr) / 0.58, 0, 1), 1.8);
            psize[cIdx] = 1.35; player[cIdx] = 1;
            cIdx++;
          }
        }
        // (c) 极区开放流束（磁纬 > 62°）与赤道冕盔尖端，准径向延伸至 r = 1.85
        const STREAM_COUNT = 80;
        for (let i = 0; i < STREAM_COUNT && cIdx < count; i++) {
          if ((i & 7) === 0) yield;
          const polar = i < 56;
          const hemi = (i & 1) === 0 ? 1 : -1;
          const lat0 = polar ? hemi * (62 + rand() * 22) * DEG : (rand() - 0.5) * 10 * DEG;
          const lon0 = rand() * TAU;
          const rStart = polar ? 1.012 : 1.03;
          const n = 40 + Math.floor(rand() * 21);
          for (let k = 0; k < n && cIdx < count; k++) {
            const t = (k + 0.5) / n;
            const rr = rStart + t * (1.85 - rStart);
            const latEff = lat0 * (1 - 0.34 * t);
            const dir = magDir(latEff, lon0);
            px[cIdx] = dir[0] * rr; py[cIdx] = dir[1] * rr; pz[cIdx] = dir[2] * rr;
            pr[cIdx] = 255;
            pg[cIdx] = Math.round(lerp(236, 172, t));
            pb[cIdx] = Math.round(lerp(204, 96, t));
            pa[cIdx] = 0.46 * Math.pow(1 - t, 1.4);
            psize[cIdx] = 1.3; player[cIdx] = 1;
            cIdx++;
          }
        }
        // (d) 内冕弥散辉光：填满剩余预算
        const haloCount = Math.max(0, count - cIdx);
        if (haloCount > 0) {
          const halo = latRingSphere(haloCount, 0.15, 701);
          for (let k = 0; k < haloCount && cIdx < count; k++) {
            if ((k & 511) === 0) yield;
            const rr = 1.006 + 0.12 * Math.pow((k * 0.61803398875) % 1, 1.4);
            px[cIdx] = halo[k * 3] * rr; py[cIdx] = halo[k * 3 + 1] * rr; pz[cIdx] = halo[k * 3 + 2] * rr;
            pr[cIdx] = 255; pg[cIdx] = 200; pb[cIdx] = 140;
            pa[cIdx] = 0.014 + 0.05 * (1 - (rr - 1.006) / 0.12);
            psize[cIdx] = 1.6; player[cIdx] = 1;
            cIdx++;
          }
        }
        while (cIdx < count) {
          // 2.6/2.7 未用槽位严格归零（pa=0, psize=0），绝不留在原点发光
          px[cIdx] = 0; py[cIdx] = 0; pz[cIdx] = 0;
          pr[cIdx] = 0; pg[cIdx] = 0; pb[cIdx] = 0;
          pa[cIdx] = 0; psize[cIdx] = 0; player[cIdx] = 1; pflag[cIdx] = 0;
          cIdx++;
        }
      } else if (bodyKey === "terra") {
        const rand = createSeededRandom(20202);
        const DEG = Math.PI / 180;
        initEarthData();
        const surfCount = Math.floor(count * 0.66);
        const cloudCount = Math.floor(count * 0.20);
        const lightsMax = Math.floor(count * 0.038);

        // ---- 2.2R 生态/地形 高斯球面区域（[lat°, lon°, 角半径 rad]） ----
        const gBlobs = (list) => list.map(([latD, lonD, rad]) => {
          const c = geoToVec3(latD * DEG, lonD * DEG);
          return { x: c[0], y: c[1], z: c[2], inv2: 1 / (rad * rad) };
        });
        const desertBlobs = gBlobs([
          [23, 13, 0.34], [25, 46, 0.22], [41, 88, 0.27], [27, 71, 0.10],
          [-25, 134, 0.26], [33, -112, 0.15], [-24, 18, 0.14], [-22, -69, 0.08],
          [-45, -68, 0.11], [33, 55, 0.14]
        ]);
        const rainBlobs = gBlobs([
          [-5, -63, 0.23], [0, 22, 0.20], [2, 112, 0.16], [18, 100, 0.09], [-18, 47, 0.06]
        ]);
        const mountBlobs = gBlobs([
          [33, 86, 0.18], [-10, -76, 0.075], [-20, -68, 0.065], [-35, -70, 0.06],
          [42, -112, 0.12], [52, -120, 0.09], [46, 10, 0.07], [43, 43, 0.06],
          [9, 39, 0.07], [-3, 36, 0.08], [33, 48, 0.07], [35, 70, 0.08], [28, 85, 0.07]
        ]);
        const popBlobs = gBlobs([
          [32, 115, 0.16], [22, 78, 0.15], [49, 10, 0.16], [40, -80, 0.16],
          [36, 135, 0.10], [-7, 110, 0.08], [12, 102, 0.09], [-22, -44, 0.08],
          [8, 8, 0.07], [30, 31, 0.06], [39, 33, 0.07], [20, -100, 0.07], [36, -120, 0.07]
        ]);
        const blobW = (list, x, y, z) => {
          let w = 0;
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            const dx = x - b.x, dy = y - b.y, dz = z - b.z;
            const v = Math.exp(-(dx * dx + dy * dy + dz * dz) * b.inv2 * 0.95);
            if (v > w) w = v;
          }
          return w;
        };

        // 真实生物群落与地形设色（CPU 端按经纬度 + 有符号海岸距离 + 低频微调）
        const terraColor = (x, y, z, land, distDeg) => {
          const geo = vec3ToGeo(x, y, z);
          const latD = geo[0] / DEG, lonD = geo[1] / DEG;
          const n1 = fbm3(x * 6.5, y * 6.5, z * 6.5, 3, 55);
          const n2 = fbm3(x * 15.0, y * 15.0, z * 15.0, 2, 87);
          if (!land) {
            const offshore = Math.max(0, -distDeg);
            let k = Math.exp(-offshore / 1.8);
            if (Math.abs(latD) < 32) k *= 1 + 0.28 * smoothstep(32, 8, Math.abs(latD));
            if (latD > 74) k *= 0.45; // 北冰洋保持深海靛蓝
            k = clamp(k, 0, 1);
            let r, g, b;
            if (k > 0.45) {
              const t = (k - 0.45) / 0.55;
              r = lerp(18, 42, t); g = lerp(68, 148, t); b = lerp(132, 192, t);
            } else {
              const t = k / 0.45;
              r = lerp(8, 18, t); g = lerp(24, 68, t); b = lerp(58, 132, t);
            }
            if (latD > 81) {
              const iceN = fbm3(x * 20, y * 20, z * 20, 2, 91);
              const iceMix = clamp((latD - 81) / 5, 0, 1) * clamp((iceN - 0.52) * 3.2, 0, 1) * 0.55;
              r = lerp(r, 196, iceMix); g = lerp(g, 212, iceMix); b = lerp(b, 226, iceMix);
            }
            return [Math.round(r), Math.round(g), Math.round(b)];
          }
          // 南极大陆与格陵兰真实陆地覆冰
          if (latD < -60 || (latD > 59 && latD < 84 && lonD > -74 && lonD < -11)) {
            const ic = clamp(Math.round(234 + (n2 - 0.5) * 14), 220, 250);
            return [ic, Math.min(255, ic + 4), Math.min(255, ic + 12)];
          }
          // 温带植被 → 草原黄绿
          const veg = clamp(n1 * 1.15, 0, 1);
          let r = lerp(48, 104, veg), g = lerp(116, 136, veg), b = lerp(62, 74, veg);
          const wBoreal = smoothstep(50, 58, latD) * smoothstep(74, 66, latD);
          if (wBoreal > 0) { r = lerp(r, 38, wBoreal); g = lerp(g, 78, wBoreal); b = lerp(b, 58, wBoreal); }
          const wTundra = smoothstep(64, 73, latD);
          if (wTundra > 0) { r = lerp(r, 108, wTundra); g = lerp(g, 112, wTundra); b = lerp(b, 96, wTundra); }
          const wr = blobW(rainBlobs, x, y, z);
          if (wr > 0.05) {
            const k = clamp(wr * 1.25, 0, 1);
            r = lerp(r, 26, k); g = lerp(g, 86, k); b = lerp(b, 48, k);
          }
          const wd = blobW(desertBlobs, x, y, z) * (0.72 + 0.5 * n1);
          if (wd > 0.05) {
            const k = clamp(wd * 1.15, 0, 1);
            r = lerp(r, lerp(186, 158, n2), k);
            g = lerp(g, lerp(152, 118, n2), k);
            b = lerp(b, lerp(102, 76, n2), k);
          }
          const wm = blobW(mountBlobs, x, y, z) * (0.68 + 0.52 * n2);
          if (wm > 0.08) {
            const k = clamp(wm * 1.15, 0, 1);
            r = lerp(r, 132, k); g = lerp(g, 120, k); b = lerp(b, 106, k);
            const ridgeSnow = wm * (0.42 + 0.88 * n1 * n2);
            const snow = smoothstep(0.56, 0.88, ridgeSnow) * smoothstep(0.42, 0.72, n2);
            if (snow > 0) { r = lerp(r, 218, snow); g = lerp(g, 226, snow); b = lerp(b, 236, snow); }
          }
          const mv = (n2 - 0.5) * 14;
          return [
            clamp(Math.round(r + mv), 0, 255),
            clamp(Math.round(g + mv), 0, 255),
            clamp(Math.round(b + mv), 0, 255)
          ];
        };

        // ---- 地表粒子：90% 零丢弃黄金角球面点阵 + 10% 海岸轮廓有序加密点 ----
        const coastTotal = Math.floor(surfCount * 0.10);
        const latticeCount = surfCount - coastTotal;
        let sIdx = 0;
        for (let i = 0; i < latticeCount; i++) {
          if ((i & 511) === 0) yield;
          const t = (i + 0.5) / latticeCount;
          const y = clamp(1 - t * 2 + (rand() - 0.5) * 0.004, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + (rand() - 0.5) * 0.004;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const mask = sampleEarthLand(x, y, z);
          const land = mask >= 0.5;
          const distDeg = earthDistDeg(x, y, z);
          const rgb = terraColor(x, y, z, land, distDeg);
          px[sIdx] = x; py[sIdx] = y; pz[sIdx] = z;
          pr[sIdx] = rgb[0]; pg[sIdx] = rgb[1]; pb[sIdx] = rgb[2];
          pa[sIdx] = 1.0; psize[sIdx] = 1.0; player[sIdx] = 0;
          pflag[sIdx] = land ? 0 : 1.0;
          sIdx++;
        }
        // 海岸轮廓有序加密点：|EARTH_DIST| <= 1.5°（24 个 1/16 度单位），点径 0.85×
        const coastCells = [];
        for (let i = 0; i < EARTH_W * EARTH_H; i++) {
          if (Math.abs(EARTH_DIST[i]) <= 24) coastCells.push(i);
        }
        for (let k = 0; k < coastTotal; k++) {
          if ((k & 511) === 0) yield;
          const cell = coastCells[Math.floor((k + 0.5) / coastTotal * coastCells.length) % coastCells.length];
          const cx = cell % EARTH_W, cy = (cell / EARTH_W) | 0;
          const lon = ((cx + 0.5) / EARTH_W - 0.5) * TAU + (rand() - 0.5) * 0.004;
          const lat = (0.5 - (cy + 0.5) / EARTH_H) * Math.PI + (rand() - 0.5) * 0.004;
          const pt = geoToVec3(clamp(lat, -Math.PI / 2, Math.PI / 2), lon);
          const x = pt[0], y = pt[1], z = pt[2];
          const land = sampleEarthLand(x, y, z) >= 0.5;
          const distDeg = earthDistDeg(x, y, z);
          const rgb = terraColor(x, y, z, land, distDeg);
          px[sIdx] = x; py[sIdx] = y; pz[sIdx] = z;
          pr[sIdx] = rgb[0]; pg[sIdx] = rgb[1]; pb[sIdx] = rgb[2];
          pa[sIdx] = 1.0; psize[sIdx] = 0.85; player[sIdx] = 0;
          pflag[sIdx] = land ? 0 : 1.0;
          sIdx++;
        }

        // ---- 2.2R 云层：2.8× 有序纬度环候选，只取 cloudDensity > 0.46 ----
        const cycloneSpecs = [
          { lat: 22 * DEG, lon: 134 * DEG, spin: -1 }, // 西北太平洋台风（北半球逆时针）
          { lat: 44 * DEG, lon: -38 * DEG, spin: -1 }, // 北大西洋气旋
          { lat: -26 * DEG, lon: 78 * DEG, spin: 1 }   // 南印度洋气旋（南半球顺时针）
        ];
        const cycPlan = [];
        let cycloneTotal = 0;
        for (let s = 0; s < cycloneSpecs.length; s++) {
          const arms = [];
          for (let arm = 0; arm < 6; arm++) {
            const rows = 3 + (arm & 1);
            const nPts = 84 + ((arm * 17 + s * 11) % 26);
            arms.push({ rows, nPts, armLen: 0.52 + 0.48 * ((arm * 0.618 + s * 0.27) % 1), phase: arm * (TAU / 6) + s * 0.9 });
            cycloneTotal += rows * nPts;
          }
          cycPlan.push(arms);
        }
        const ringCloudN = Math.max(0, cloudCount - cycloneTotal);
        const cloudPts = latRingSphere(Math.floor(ringCloudN * 2.8), 0.14, 211);
        const candTotal = cloudPts.length / 3;
        const passIdx = [];
        const passDens = [];
        for (let i = 0; i < candTotal; i++) {
          if ((i & 1023) === 0) yield;
          const x = cloudPts[i * 3], y = cloudPts[i * 3 + 1], z = cloudPts[i * 3 + 2];
          const lat = Math.asin(clamp(-y, -1, 1));
          const alat = Math.abs(lat);
          const itcz = Math.exp(-Math.pow((lat - 0.07) / 0.11, 2));
          const storm = Math.exp(-Math.pow((alat - 0.86) / 0.17, 2));
          const subtrop = Math.exp(-Math.pow((alat - 0.44) / 0.13, 2));
          const wx = fbm3(x * 2.2, y * 2.2, z * 2.2, 2, 401) - 0.5;
          const raw = fbm3(x * 5.0 + wx * 1.5, y * 5.0 + wx * 1.5, z * 5.0, 4, 211);
          const dens = raw * 1.18 + itcz * 0.34 + storm * 0.27 - subtrop * 0.30 + 0.07;
          if (dens <= 0.48) continue;
          passIdx.push(i);
          passDens.push(dens);
        }
        let cIdx = surfCount;
        const cloudTarget = surfCount + ringCloudN;
        if (passIdx.length > 0) {
          const takeN = Math.min(ringCloudN, passIdx.length);
          const stride = passIdx.length / takeN;
          for (let k = 0; k < takeN && cIdx < cloudTarget; k++) {
            if ((k & 1023) === 0) yield;
            const pAt = Math.min(passIdx.length - 1, Math.floor((k + 0.5) * stride));
            const i = passIdx[pAt];
            const dens = passDens[pAt];
            const rr = 1.018;
            px[cIdx] = cloudPts[i * 3] * rr; py[cIdx] = cloudPts[i * 3 + 1] * rr; pz[cIdx] = cloudPts[i * 3 + 2] * rr;
            pr[cIdx] = 242; pg[cIdx] = 247; pb[cIdx] = 255;
            pa[cIdx] = clamp((dens - 0.48) * 1.9, 0.18, 0.80);
            psize[cIdx] = 2.9; player[cIdx] = 1; pflag[cIdx] = 0;
            cIdx++;
          }
        }
        if (cIdx < cloudTarget) {
          // 兜底：候选不足时以低密度环补齐，保持预算严格
          const fillN = cloudTarget - cIdx;
          const fillPts = latRingSphere(fillN, 0.14, 219);
          for (let i = 0; i < fillN && cIdx < cloudTarget; i++) {
            const rr = 1.018;
            px[cIdx] = fillPts[i * 3] * rr; py[cIdx] = fillPts[i * 3 + 1] * rr; pz[cIdx] = fillPts[i * 3 + 2] * rr;
            pr[cIdx] = 242; pg[cIdx] = 247; pb[cIdx] = 255;
            pa[cIdx] = 0.18; psize[cIdx] = 2.9; player[cIdx] = 1; pflag[cIdx] = 0;
            cIdx++;
          }
        }
        // 气旋：6 条长短不一的柔和羽状螺旋雨带（柔化眼墙，避免硬边圆环贴纸感）
        for (let s = 0; s < cycloneSpecs.length; s++) {
          const cy = cycloneSpecs[s];
          const center = geoToVec3(cy.lat, cy.lon);
          const frame = tangentFrame(center);
          const b = 0.25;
          const r0 = 0.008, rmax = 0.11;
          const arms = cycPlan[s];
          for (let a = 0; a < arms.length; a++) {
            const arm = arms[a];
            const rEnd = r0 * Math.pow(rmax / r0, arm.armLen);
            for (let row = 0; row < arm.rows; row++) {
              if ((row & 1) === 0) yield;
              const latOff = (row - (arm.rows - 1) / 2) * 0.0095;
              const rowMul = row === Math.floor((arm.rows - 1) / 2) ? 1.0 : 0.72;
              for (let k = 0; k < arm.nPts && cIdx < count; k++) {
                const u = (k + 0.5) / arm.nPts;
                const rho = r0 + (rEnd - r0) * Math.pow(u, 0.92) + (rand() - 0.5) * 0.0065;
                const th = Math.log(Math.max(1.0001, rho / r0)) / b;
                const phi = cy.spin * th + arm.phase + latOff + (rand() - 0.5) * 0.045;
                const pt = spherePoint(center, frame, rho, phi);
                const rr = 1.019;
                px[cIdx] = pt[0] * rr; py[cIdx] = pt[1] * rr; pz[cIdx] = pt[2] * rr;
                pr[cIdx] = 238; pg[cIdx] = 244; pb[cIdx] = 255;
                pa[cIdx] = clamp(0.42 * Math.pow(1 - u, 1.3) * rowMul * smoothstep(0.0, 0.12, u), 0.02, 0.44);
                psize[cIdx] = 2.6; player[cIdx] = 1; pflag[cIdx] = 0;
                cIdx++;
              }
            }
          }
        }

        // ---- 2.2b 夜灯：60 个真实都市群 + 约 30 条城际光带 + 城镇暗灯（layer 2, pflag=2.x, r=1.003） ----
        let lIdx = 0;
        const lBase = surfCount + cloudCount;
        const pushLight = (x, y, z, r, g, b, a, flag, size) => {
          if (lIdx >= lightsMax) return false;
          const i = lBase + lIdx;
          px[i] = x; py[i] = y; pz[i] = z;
          pr[i] = r; pg[i] = g; pb[i] = b;
          pa[i] = a; psize[i] = size; player[i] = 2; pflag[i] = flag;
          lIdx++;
          return true;
        };
        // 60 个世界主要都市群（严格按主权国家与地理区域标注：中国含中国香港、中国台北）
        const cityTable = [
          // 一级都市群（中国：北京、上海、广州；亚洲：东京、首尔、德里、孟买；欧美拉：开罗、莫斯科、伦敦、巴黎、纽约、洛杉矶、圣保罗、墨西哥城）
          [39.9, 116.4, 1], [31.2, 121.5, 1], [23.1, 113.3, 1], [35.7, 139.7, 1], [37.6, 127.0, 1],
          [28.6, 77.2, 1], [19.1, 72.9, 1], [30.0, 31.2, 1], [55.8, 37.6, 1], [51.5, -0.1, 1],
          [48.9, 2.35, 1], [40.0, -74.5, 1], [34.0, -118.2, 1], [-23.55, -46.6, 1], [19.4, -99.1, 1],
          // 二级都市群（中国：天津、中国香港、中国台北、重庆、武汉、西安、沈阳；及其他洲主要城市）
          [39.1, 117.2, 2], [22.3, 114.2, 2], [25.0, 121.5, 2], [29.6, 106.5, 2], [30.6, 114.3, 2],
          [34.3, 108.9, 2], [41.8, 123.4, 2], [34.7, 135.5, 2], [14.6, 121.0, 2], [-6.2, 106.8, 2],
          [1.35, 103.8, 2], [13.75, 100.5, 2], [10.8, 106.7, 2], [22.6, 88.4, 2], [13.0, 77.6, 2],
          [24.9, 67.0, 2], [25.2, 55.3, 2], [35.7, 51.4, 2], [41.0, 29.0, 2], [6.5, 3.4, 2],
          [-26.2, 28.0, 2], [51.4, 6.9, 2], [40.4, -3.7, 2], [41.9, -87.6, 2], [42.4, -71.1, 2],
          [24.7, 46.7, 3], [59.9, 30.3, 3], [52.4, 4.9, 3], [45.5, 9.2, 3], [41.9, 12.5, 3],
          [52.5, 13.4, 3], [52.2, 21.0, 3], [43.7, -79.4, 3], [33.7, -84.4, 3], [29.8, -95.4, 3],
          [32.8, -96.8, 3], [37.8, -122.3, 3], [47.6, -122.3, 3], [-22.9, -43.2, 3], [-34.6, -58.4, 3],
          [-33.4, -70.7, 3], [4.7, -74.1, 3], [-33.9, 151.2, 3], [-37.8, 145.0, 3], [23.8, 90.4, 3]
        ];
        for (let ci = 0; ci < cityTable.length && lIdx < lightsMax; ci++) {
          if ((ci & 7) === 0) yield;
          const latD = cityTable[ci][0], lonD = cityTable[ci][1], tier = cityTable[ci][2];
          const center = geoToVec3(latD * DEG, lonD * DEG);
          const frame = tangentFrame(center);
          const n = tier === 1 ? 90 + Math.floor(rand() * 51) : tier === 2 ? 45 + Math.floor(rand() * 31) : 20 + Math.floor(rand() * 16);
          const sigma = (tier === 1 ? 0.85 : tier === 2 ? 0.60 : 0.42) * DEG;
          let placed = 0;
          for (let k = 0; k < n * 4 && placed < n && lIdx < lightsMax; k++) {
            const rr = sigma * Math.sqrt(-2 * Math.log(Math.max(1e-6, rand()))) * 0.62;
            if (rr > sigma * 2.4) continue;
            const th = rand() * TAU;
            const pt = spherePoint(center, frame, Math.min(rr, 0.04), th);
            const pl = Math.hypot(pt[0], pt[1], pt[2]) || 1;
            const x = pt[0] / pl, y = pt[1] / pl, z = pt[2] / pl;
            if (sampleEarthLand(x, y, z) < 0.45) continue;
            const inner = rr < sigma * 0.85;
            if (inner) pushLight(x * 1.003, y * 1.003, z * 1.003, 255, 198, 112, 0.52 + rand() * 0.34, 2.0, 1.25);
            else pushLight(x * 1.003, y * 1.003, z * 1.003, 245, 217, 163, 0.30 + rand() * 0.24, 2.4, 1.2);
            placed++;
          }
        }
        // 城际大圆弧有序干线光带（0.32° 等距，跳过跨海段）
        const corridors = [
          [[39.9, 116.4], [31.2, 121.5]], [[31.2, 121.5], [23.1, 113.3]], [[39.9, 116.4], [30.6, 114.3]],
          [[30.6, 114.3], [23.1, 113.3]], [[31.2, 121.5], [29.6, 106.5]], [[29.6, 106.5], [34.3, 108.9]],
          [[35.7, 139.7], [34.7, 135.5]], [[41.8, 123.4], [37.6, 127.0]], [[28.6, 77.2], [19.1, 72.9]],
          [[19.1, 72.9], [13.0, 77.6]], [[28.6, 77.2], [22.6, 88.4]], [[22.6, 88.4], [23.8, 90.4]],
          [[24.9, 67.0], [28.6, 77.2]], [[25.2, 55.3], [24.7, 46.7]], [[24.7, 46.7], [35.7, 51.4]],
          [[35.7, 51.4], [41.0, 29.0]], [[41.0, 29.0], [45.5, 9.2]], [[55.8, 37.6], [52.2, 21.0]],
          [[52.2, 21.0], [52.5, 13.4]], [[52.5, 13.4], [48.9, 2.35]], [[48.9, 2.35], [40.4, -3.7]],
          [[45.5, 9.2], [41.9, 12.5]], [[42.4, -71.1], [40.0, -74.5]], [[40.0, -74.5], [41.9, -87.6]],
          [[41.9, -87.6], [33.7, -84.4]], [[33.7, -84.4], [29.8, -95.4]], [[34.0, -118.2], [37.8, -122.3]],
          [[19.4, -99.1], [29.8, -95.4]], [[-23.55, -46.6], [-22.9, -43.2]], [[-23.55, -46.6], [-34.6, -58.4]],
          [[-33.9, 151.2], [-37.8, 145.0]]
        ];
        for (let q = 0; q < corridors.length && lIdx < lightsMax; q++) {
          const A = geoToVec3(corridors[q][0][0] * DEG, corridors[q][0][1] * DEG);
          const B = geoToVec3(corridors[q][1][0] * DEG, corridors[q][1][1] * DEG);
          const omega = Math.acos(clamp(A[0] * B[0] + A[1] * B[1] + A[2] * B[2], -1, 1));
          if (omega < 1e-3) continue;
          const steps = Math.floor(omega / (0.32 * DEG));
          const so = Math.sin(omega);
          for (let s = 1; s < steps && lIdx < lightsMax; s++) {
            const t = s / steps;
            const sa = Math.sin((1 - t) * omega) / so, sb = Math.sin(t * omega) / so;
            let x = A[0] * sa + B[0] * sb, y = A[1] * sa + B[1] * sb, z = A[2] * sa + B[2] * sb;
            const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
            if (sampleEarthLand(x, y, z) < 0.45) continue;
            pushLight(x * 1.003, y * 1.003, z * 1.003, 244, 222, 180, 0.16 + rand() * 0.10, 2.4, 1.1);
          }
        }
        // 沿海与温带小城镇点缀（约 1.5% 陆地晶格，人口密度包络；无人区权重严格为 0）
        const townTarget = Math.min(Math.floor(surfCount * 0.015), Math.max(0, lightsMax - lIdx));
        let townPlaced = 0, attempts = 0;
        while (townPlaced < townTarget && attempts < townTarget * 16 && lIdx < lightsMax) {
          attempts++;
          if ((attempts & 1023) === 0) yield;
          const u = rand() * 2 - 1, th = rand() * TAU, rad = Math.sqrt(Math.max(0, 1 - u * u));
          const x = Math.cos(th) * rad, y = u, z = Math.sin(th) * rad;
          if (sampleEarthLand(x, y, z) < 0.55) continue;
          const geo = vec3ToGeo(x, y, z);
          const latD = geo[0] / DEG;
          if (latD < -58 || latD > 72) continue;
          const dist = earthDistDeg(x, y, z);
          if (dist < 0.5) continue;
          if (blobW(desertBlobs, x, y, z) > 0.42) continue;
          if (blobW(rainBlobs, x, y, z) > 0.45) continue;
          if (blobW(mountBlobs, x, y, z) > 0.62) continue;
          if (latD > 55 && fbm3(x * 4, y * 4, z * 4, 2, 33) > 0.42) continue;
          let pop = 0.10;
          pop += 0.9 * blobW(popBlobs, x, y, z);
          pop += 0.35 * Math.exp(-Math.max(0, dist) / 2.2) * (Math.abs(latD) < 55 ? 1 : 0.2);
          if (rand() > pop) continue;
          pushLight(x * 1.003, y * 1.003, z * 1.003, 246, 228, 192, 0.09 + rand() * 0.07, 2.8, 1.05);
          townPlaced++;
        }

        // ---- 大气薄球壳 + 极光帘幕（磁轴 y 翻转，亮度下调 25%） ----
        const rem = count - surfCount - cloudCount - lIdx;
        const aLayers = 11;
        const perHemi = Math.max(120, Math.floor(rem * 0.30 / (2 * aLayers)));
        const auroraTotal = perHemi * 2 * aLayers;
        const shellCount = rem - auroraTotal;
        cIdx = surfCount + cloudCount + lIdx;
        const shellPts = latRingSphere(shellCount, 0.15, 311);
        for (let i = 0; i < shellCount && cIdx < count; i++) {
          if ((i & 511) === 0) yield;
          const rr = 1.008 + 0.016 * ((i * 0.61803398875) % 1);
          px[cIdx] = shellPts[i * 3] * rr; py[cIdx] = shellPts[i * 3 + 1] * rr; pz[cIdx] = shellPts[i * 3 + 2] * rr;
          pr[cIdx] = 96; pg[cIdx] = 165; pb[cIdx] = 250;
          pa[cIdx] = 0.022; psize[cIdx] = 1.4; player[cIdx] = 2; pflag[cIdx] = 0;
          cIdx++;
        }
        const mAx = 0.18, mAy = -0.95, mAz = 0.25;
        const mA = (() => { const l = Math.hypot(mAx, mAy, mAz); return [mAx / l, mAy / l, mAz / l]; })();
        let ux = mA[1], uy = -mA[0], uz = 0;
        const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
        const vx = mA[1] * uz - mA[2] * uy, vy = mA[2] * ux - mA[0] * uz, vz = mA[0] * uy - mA[1] * ux;
        for (let h = 0; h < 2 && cIdx < count; h++) {
          const hs = h === 0 ? 1 : -1;
          for (let j = 0; j < perHemi && cIdx < count; j++) {
            if ((j & 63) === 0) yield;
            const psi = (j + 0.5) / perHemi * TAU + (rand() - 0.5) * 0.03;
            const colat = 0.4014 + 0.016 * Math.sin(psi * 4 + h * 1.3) + (rand() - 0.5) * 0.010;
            const cc = Math.cos(colat), sc = Math.sin(colat);
            const cp = Math.cos(psi), sp = Math.sin(psi);
            const dx = hs * mA[0] * cc + (ux * cp + vx * sp) * sc;
            const dy = hs * mA[1] * cc + (uy * cp + vy * sp) * sc;
            const dz = hs * mA[2] * cc + (uz * cp + vz * sp) * sc;
            const rayPhase = 0.65 + 0.35 * Math.sin(psi * 5 + h * 2.1 + j * 0.11);
            for (let l = 0; l < aLayers && cIdx < count; l++) {
              const t = l / (aLayers - 1);
              const rr = 1.010 + 0.040 * t + (rand() - 0.5) * 0.0012;
              px[cIdx] = dx * rr; py[cIdx] = dy * rr; pz[cIdx] = dz * rr;
              pr[cIdx] = Math.round(lerp(70, 200, smoothstep(0.1, 0.9, t)));
              pg[cIdx] = Math.round(lerp(255, 80, smoothstep(0.1, 0.9, t)));
              pb[cIdx] = Math.round(lerp(150, 235, smoothstep(0.1, 0.9, t)));
              pa[cIdx] = 0.315 * rayPhase * (1.0 - 0.42 * t);
              psize[cIdx] = 1.6; player[cIdx] = 2; pflag[cIdx] = 4.0;
              cIdx++;
            }
          }
        }
        while (cIdx < count) {
          px[cIdx] = 0; py[cIdx] = 0; pz[cIdx] = 0;
          pr[cIdx] = 0; pg[cIdx] = 0; pb[cIdx] = 0;
          pa[cIdx] = 0; psize[cIdx] = 0; player[cIdx] = 2; pflag[cIdx] = 0;
          cIdx++;
        }
      } else {
        // Luna（v22 质感精修）：域扭曲钴靛蓝月海 + 铜褐风化高地 + 微坑坡度浮雕 + 粉末喷溅晕 + 120s 月相
        const rand = createSeededRandom(90210);
        const DEG = Math.PI / 180;
        const surfCount = count;

        // ---- 矿物分区表：球面软边椭圆 + 两级域扭曲 + 细碎海岸噪声 ----
        // 高钛海压深到天鹅绒钴靛蓝，低钛海与高地走暖铜褐，形成冷暖 + 明暗双重对比。
        const maria = [
          { lat: 16.0, lon: -54.0, rLat: 28, rLon: 22, rgb: [26, 48, 94], kind: 0, op: 1.0 },     // 风暴洋 高钛深钴靛蓝
          { lat: 23.7, lon: -47.4, rLat: 5.6, rLon: 5.2, rgb: [172, 108, 66], kind: 0, op: 0.90 }, // 阿里斯塔克斯暖铜火山灰
          { lat: 33.0, lon: -16.0, rLat: 16, rLon: 18, rgb: [158, 96, 60], kind: 1, op: 1.0 },    // 雨海 低钛暖赭，东缘过渡中钛蓝
          { lat: 56.0, lon: 2.0, rLat: 6, rLon: 34, rgb: [116, 94, 122], kind: 3, op: 0.95 },     // 冷海 蓝橙交织窄带
          { lat: -53.0, lon: -169.0, rLat: 28, rLon: 32, rgb: [42, 62, 104], kind: 0, op: 0.95 },  // 背面 SPA 深靛灰蓝
          { lat: 8.5, lon: 31.4, rLat: 14, rLon: 17, rgb: [24, 46, 88], kind: 0, op: 1.0 },       // 静海 极深高钛普鲁士蓝
          { lat: -7.8, lon: 51.3, rLat: 13, rLon: 11, rgb: [58, 82, 128], kind: 0, op: 1.0 },     // 丰富海 中钛过渡蓝
          { lat: 28.0, lon: 17.5, rLat: 11, rLon: 12, rgb: [162, 100, 62], kind: 2, op: 1.0 },    // 澄海 内暖铜外深蓝
          { lat: 17.0, lon: 59.0, rLat: 8, rLon: 9, rgb: [152, 94, 58], kind: 0, op: 1.0 },       // 危海 暖棕赭
          { lat: -21.0, lon: -17.0, rLat: 11, rLon: 11, rgb: [150, 94, 58], kind: 0, op: 1.0 },    // 云海 暖赭
          { lat: -24.4, lon: -38.6, rLat: 7, rLon: 7, rgb: [150, 94, 58], kind: 0, op: 1.0 }       // 湿海 暖赭
        ];
        for (let m = 0; m < maria.length; m++) {
          const mm = maria[m];
          mm.lat0 = mm.lat * DEG;
          mm.lon0 = mm.lon * DEG;
          mm.rLatR = mm.rLat * DEG;
          mm.rLonR = mm.rLon * DEG;
          mm.cosLat = Math.cos(mm.lat0);
        }
        // 四座年轻撞击坑的坐标与溅射范围，供月表反照率中的融合尘色共用
        const SPLASH = [
          { c: geoToVec3(-43.3 * DEG, -11.2 * DEG), r: 0.036, reach: 52 * DEG, w: 0.42 }, // 第谷
          { c: geoToVec3(9.6 * DEG, -20.1 * DEG), r: 0.042, reach: 28 * DEG, w: 0.36 },   // 哥白尼
          { c: geoToVec3(8.1 * DEG, -38.0 * DEG), r: 0.022, reach: 16 * DEG, w: 0.24 },   // 开普勒
          { c: geoToVec3(23.7 * DEG, -47.4 * DEG), r: 0.018, reach: 8 * DEG, w: 0.28 }    // 阿里斯塔克斯
        ];
        for (let s = 0; s < SPLASH.length; s++) {
          SPLASH[s].caMin = Math.cos(Math.min(1.25, SPLASH[s].reach + SPLASH[s].r * 2.5));
          SPLASH[s].frame = tangentFrame(SPLASH[s].c);
        }
        const tmpCol = [0, 0, 0];
        const lunaBaseColor = (x, y, z, out) => {
          // 两级 3D 域扭曲 + 高频分形海岸：彻底打碎光滑椭圆，呈真实月海熔岩港湾
          const wx = fbm3(x * 3.8 + 4.1, y * 3.8, z * 3.8 - 2.3, 3, 411) - 0.5;
          const wy = fbm3(x * 3.8 - 1.7, y * 3.8 + 5.2, z * 3.8, 3, 433) - 0.5;
          const wz = fbm3(x * 3.8, y * 3.8 - 3.8, z * 3.8 + 2.9, 3, 461) - 0.5;
          const xw = x + wx * 0.34, yw = y + wy * 0.34, zw = z + wz * 0.34;
          const lat = Math.asin(clamp(-yw, -1, 1));
          const lon = Math.atan2(xw, zw);
          const lowf = fbm3(x * 2.4 + 1.3, y * 2.4, z * 2.4, 4, 311);
          const coast = fbm3(x * 11.5, y * 11.5, z * 11.5, 4, 401);
          const microCoast = fbm3(x * 32.0 + 1.7, y * 32.0, z * 32.0, 3, 409) - 0.5;
          const ti = fbm3(x * 3.5 + 5.7, y * 3.5, z * 3.5, 3, 97);
          const rockMid = fbm3(x * 26.0, y * 26.0, z * 26.0, 3, 73);
          const rockFine = fbm3(x * 68.0 + 3.1, y * 68.0, z * 68.0 - 2.7, 2, 139);
          const ridge = fbm3(x * 6.8 - 2.4, y * 6.8 + 1.8, z * 6.8, 3, 617);
          // 高地：暖铜褐 ↔ 铁锈赭石 ↔ 高反照率浅米灰脊，带强高频岩石颗粒对比
          const tone = clamp((lowf - 0.5) * 2.8, -1, 1);
          const tw = smoothstep(-1, 1, tone);
          let cr = lerp(114, 178, tw), cg = lerp(80, 134, tw), cb = lerp(60, 106, tw);
          const ridgeW = smoothstep(0.46, 0.80, 0.55 * ridge + 0.45 * tw) * 0.88;
          cr = lerp(cr, 208, ridgeW); cg = lerp(cg, 186, ridgeW); cb = lerp(cb, 166, ridgeW);
          const rockMul = (0.76 + 0.44 * rockMid) * (0.86 + 0.28 * rockFine);
          cr *= rockMul; cg *= rockMul; cb *= rockMul;
          const tg = (ti - 0.5) * 2;
          const tiK = 1 + 0.16 * tg;
          let mareDepth = 0;
          for (let m = 0; m < maria.length; m++) {
            const mm = maria[m];
            let dLon = lon - mm.lon0;
            if (dLon > Math.PI) dLon -= TAU; else if (dLon < -Math.PI) dLon += TAU;
            const dLat = lat - mm.lat0;
            const uu = dLat / mm.rLatR;
            const vv = (dLon * mm.cosLat) / mm.rLonR;
            let q = Math.sqrt(uu * uu + vv * vv);
            if (q > 1.7) continue;
            q += (coast - 0.5) * 0.96 + microCoast * 0.36;
            if (q >= 1.00) continue;
            // 锐利分形月海边界（不再是光滑水彩晕染）
            const w = (1 - smoothstep(0.84, 0.99, q)) * mm.op;
            if (w <= 0.001) continue;
            if (w > mareDepth) mareDepth = w;
            let mr, mg, mb;
            if (mm.kind === 2) {
              // 澄海：外缘深钴蓝环 + 内圈暖铜褐
              const wIn = 1 - smoothstep(0.68, 0.92, q / 0.72);
              const seg = 0.5 + 0.5 * Math.sin(Math.atan2(vv, uu) * 2.0 + 0.8);
              mr = lerp(lerp(24, 52, seg), 156, wIn);
              mg = lerp(lerp(44, 78, seg), 94, wIn);
              mb = lerp(lerp(90, 126, seg), 56, wIn);
            } else if (mm.kind === 1) {
              // 雨海：内部东侧向中钛蓝过渡
              const east = smoothstep(0.0, 0.72, vv);
              mr = lerp(mm.rgb[0], 54, 0.68 * east);
              mg = lerp(mm.rgb[1], 78, 0.68 * east);
              mb = lerp(mm.rgb[2], 126, 0.68 * east);
            } else if (mm.kind === 3) {
              // 冷海：按经度与 fBm 混合深蓝 / 暖铜
              const band = clamp(0.5 + 0.5 * Math.sin(dLon * 4.2 + (lowf - 0.5) * 6.0 + 1.1), 0, 1);
              mr = lerp(30, 166, band); mg = lerp(52, 102, band); mb = lerp(100, 60, band);
            } else {
              mr = mm.rgb[0]; mg = mm.rgb[1]; mb = mm.rgb[2];
            }
            // 月海内部也叠加高频玄武岩岩石斑驳，避免纯平色块
            const mareRock = (0.82 + 0.34 * rockMid) * (0.90 + 0.20 * rockFine);
            mr = clamp(mr * (1 - 0.06 * tg) * tiK * mareRock, 0, 255);
            mg = clamp(mg * tiK * mareRock, 0, 255);
            mb = clamp(mb * (1 + 0.06 * tg) * tiK * mareRock, 0, 255);
            // 海缘暗色熔岩浸润带
            const shore = smoothstep(0.80, 0.94, q) * (1 - smoothstep(0.96, 1.02, q));
            const soak = 1 - 0.22 * shore;
            cr = lerp(cr, mr * soak, w); cg = lerp(cg, mg * soak, w); cb = lerp(cb, mb * soak, w);
          }
          // 高反照率霜白撞击溅射核心 + 丝状辐射羽纹（直接融进月表高反差显示）
          for (let s = 0; s < SPLASH.length; s++) {
            const sp = SPLASH[s];
            const ca = x * sp.c[0] + y * sp.c[1] + z * sp.c[2];
            if (ca < sp.caMin) continue;
            const ang = Math.acos(clamp(ca, -1, 1));
            const coreGlow = Math.exp(-Math.pow(ang / (sp.r * 1.9), 2.0)) * 0.65;
            const fade = Math.pow(clamp(1 - ang / sp.reach, 0, 1), 1.75);
            let streak = 0;
            if (fade > 0.005) {
              const tx = x - sp.c[0] * ca, ty = y - sp.c[1] * ca, tz = z - sp.c[2] * ca;
              const tl = Math.hypot(tx, ty, tz) || 1;
              const fr = sp.frame;
              const az = Math.atan2(
                (tx * fr.nx + ty * fr.ny + tz * fr.nz) / tl,
                (tx * fr.ex + ty * fr.ey + tz * fr.ez) / tl
              );
              const dx = Math.cos(az), dy = Math.sin(az);
              const jet = fbm3(dx * 16.0 + s * 5.1, dy * 16.0, ang * 7.0 + s * 2.3, 3, 977);
              const fineJet = fbm3(dx * 38.0 - s * 3.7, dy * 38.0, ang * 14.0, 2, 991);
              streak = smoothstep(0.46, 0.72, jet) * (0.45 + 0.55 * smoothstep(0.42, 0.70, fineJet)) * fade;
            }
            const dust = clamp(coreGlow + streak * sp.w * 1.45, 0, 0.78);
            if (dust > 0.003) {
              cr = lerp(cr, 222, dust); cg = lerp(cg, 228, dust); cb = lerp(cb, 234, dust);
            }
          }
          out[0] = cr; out[1] = cg; out[2] = cb;
          return mareDepth;
        };

        // ---- 陨石坑：4 个命名坑 + 480 个幂律微坑（r ∈ [0.006, 0.032]，绝大多数极小）----
        // 用球面 3D 网格做邻域查询，避免 480 坑 × 19.5 万粒子的全配对。
        const craters = [];
        const addCrater = (latDeg, lonDeg, r) => {
          const c = geoToVec3(latDeg * DEG, lonDeg * DEG);
          const cr = { c, frame: tangentFrame(c), r };
          craters.push(cr);
          return cr;
        };
        addCrater(-43.3, -11.2, 0.036); // 第谷 Tycho
        addCrater(9.6, -20.1, 0.042);   // 哥白尼 Copernicus
        addCrater(8.1, -38.0, 0.022);   // 开普勒 Kepler
        addCrater(23.7, -47.4, 0.018);  // 阿里斯塔克斯 Aristarchus
        const bigCraters = craters.slice();
        for (let k = 0; k < 1600; k++) {
          const lat = Math.asin(rand() * 2 - 1);
          const lon = (rand() * 2 - 1) * Math.PI;
          const c = geoToVec3(lat, lon);
          const r = clamp(0.0045 / Math.sqrt(Math.max(1e-4, rand())), 0.0045, 0.034);
          let skip = false;
          for (let b = 0; b < bigCraters.length; b++) {
            const bc = bigCraters[b];
            const ang = Math.acos(clamp(c[0] * bc.c[0] + c[1] * bc.c[1] + c[2] * bc.c[2], -1, 1));
            if (ang < bc.r * 1.15) { skip = true; break; }
          }
          if (!skip) craters.push({ c, frame: tangentFrame(c), r });
        }
        const nCr = craters.length;
        const crC = new Float32Array(nCr * 3);
        const crInvR = new Float32Array(nCr);
        const crCos = new Float32Array(nCr);
        const CR_CELL = 0.075, CR_BASE = 64, CR_OFF = 32;
        const crKey = (ix, iy, iz) =>
          (ix + CR_OFF) + (iy + CR_OFF) * CR_BASE + (iz + CR_OFF) * CR_BASE * CR_BASE;
        const crGrid = new Map();
        for (let k = 0; k < nCr; k++) {
          const cr = craters[k];
          const o = k * 3;
          crC[o] = cr.c[0]; crC[o + 1] = cr.c[1]; crC[o + 2] = cr.c[2];
          crInvR[k] = 1 / cr.r;
          crCos[k] = Math.cos(cr.r * 1.32);
          const key = crKey(Math.floor(cr.c[0] / CR_CELL), Math.floor(cr.c[1] / CR_CELL), Math.floor(cr.c[2] / CR_CELL));
          let bucket = crGrid.get(key);
          if (!bucket) { bucket = []; crGrid.set(key, bucket); }
          bucket.push(k);
        }
        // 返回粒子落入的最深坑（d = 角距 / 坑半径），d > 1.32 视为坑外
        const nearestCrater = (x, y, z) => {
          const ix = Math.floor(x / CR_CELL), iy = Math.floor(y / CR_CELL), iz = Math.floor(z / CR_CELL);
          let best = -1, bestD = 1.32;
          for (let dz = -1; dz <= 1; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const bucket = crGrid.get(crKey(ix + dx, iy + dy, iz + dz));
                if (!bucket) continue;
                for (let n = 0; n < bucket.length; n++) {
                  const k = bucket[n], o = k * 3;
                  const ca = x * crC[o] + y * crC[o + 1] + z * crC[o + 2];
                  if (ca < crCos[k]) continue;
                  const d = Math.acos(clamp(ca, -1, 1)) * crInvR[k];
                  if (d < bestD) { bestD = d; best = k; }
                }
              }
            }
          }
          return [best, bestD];
        };

        // ---- 粒子预算：90% 基底晶格 + 3% 坑沿点缀 + 7% 粉末溅射（总数严格等于 count）----
        const ringBudget = Math.round(surfCount * 0.03);
        const dustBudget = Math.round(surfCount * 0.07);
        const latticeCount = Math.max(0, surfCount - ringBudget - dustBudget);

        const ringDefs = [];
        for (let k = 0; k < nCr && ringDefs.length < 360; k++) {
          if (craters[k].r >= 0.0085) ringDefs.push({ cr: craters[k], rho: craters[k].r * 0.98 });
        }
        const ringCounts = allocateCounts(ringDefs.map((d) => d.rho), ringBudget, 2);

        const dustCenters = bigCraters.slice();
        const dustWeights = [0.38, 0.30, 0.16, 0.16];
        const dustCounts = allocateCounts(dustWeights, dustBudget, 8);
        const DUST_REACH = [50 * DEG, 26 * DEG, 15 * DEG, 7 * DEG];
        const DUST_SEED = [977, 983, 991, 997];

        // ---- 1) 90% 有序基底晶格：坑底明显压暗 + 锐利亮坑壁，高地密坑月海疏坑 ----
        let idx = 0;
        for (let i = 0; i < latticeCount; i++) {
          if ((i & 511) === 0) yield;
          const y = clamp(1 - (i / Math.max(1, latticeCount - 1)) * 2, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const mareD = lunaBaseColor(x, y, z, tmpCol);
          const hit = nearestCrater(x, y, z);
          const ck = hit[0], d = hit[1];
          let sh = 1.0;
          let isRim = 0.0;
          if (ck >= 0) {
            const crR = craters[ck].r;
            const show = mareD < 0.35 || crR > 0.011 || (ck & 3) === 0;
            if (show) {
              if (d < 0.74) {
                const dep = 1 - smoothstep(0.05, 0.74, d);
                const rough = fbm3(x * 24, y * 24, z * 24, 2, 1237);
                sh = 1 - (0.28 + 0.18 * dep) * (0.72 + 0.56 * rough);
                tmpCol[0] *= 0.96; tmpCol[2] *= 1.03;
              } else {
                const o = ck * 3;
                const ca = x * crC[o] + y * crC[o + 1] + z * crC[o + 2];
                const fr = craters[ck].frame;
                let tx = x - crC[o] * ca, ty = y - crC[o + 1] * ca, tz = z - crC[o + 2] * ca;
                const tl = Math.hypot(tx, ty, tz) || 1;
                tx /= tl; ty /= tl; tz /= tl;
                const az = Math.atan2(tx * fr.nx + ty * fr.ny + tz * fr.nz,
                                      tx * fr.ex + ty * fr.ey + tz * fr.ez);
                const slope = 0.18 * Math.sin(az + crR * 37.0) *
                              (1 - Math.min(1, Math.abs(d - 0.95) / 0.35));
                const rim = 0.26 * smoothstep(0.80, 0.98, d) * (1 - smoothstep(1.00, 1.24, d));
                sh = 1 + slope + rim;
                if (d > 0.84 && d < 1.08) isRim = 1.0;
              }
            }
          }
          px[idx] = x; py[idx] = y; pz[idx] = z;
          pr[idx] = Math.round(clamp(tmpCol[0] * sh, 0, 255));
          pg[idx] = Math.round(clamp(tmpCol[1] * sh, 0, 255));
          pb[idx] = Math.round(clamp(tmpCol[2] * sh, 0, 255));
          pa[idx] = 1.0; psize[idx] = 1.0; pflag[idx] = isRim;
          idx++;
        }

        // ---- 2) 3% 坑沿：rho = 0.98r 单圈细点，同色系微提亮，pflag=1 仅在低角度晨昏提亮 ----
        for (let k = 0; k < ringDefs.length && idx < count; k++) {
          if ((k & 7) === 0) yield;
          const rd = ringDefs[k];
          const cr = rd.cr;
          const n = ringCounts[k];
          const rho = rd.rho;
          const phase = (k * 0.61803398875 * TAU) % TAU;
          for (let j = 0; j < n && idx < count; j++) {
            const th = phase + (j / n) * TAU + (rand() - 0.5) * 0.12;
            const rhoJ = rho * (0.93 + 0.14 * rand());
            const pt = spherePoint(cr.c, cr.frame, rhoJ, th);
            lunaBaseColor(pt[0], pt[1], pt[2], tmpCol);
            px[idx] = pt[0] * 1.0015; py[idx] = pt[1] * 1.0015; pz[idx] = pt[2] * 1.0015;
            pr[idx] = Math.round(clamp(tmpCol[0] * 1.13, 0, 255));
            pg[idx] = Math.round(clamp(tmpCol[1] * 1.13, 0, 255));
            pb[idx] = Math.round(clamp(tmpCol[2] * 1.13, 0, 255));
            pa[idx] = 1.0; psize[idx] = 1.0; pflag[idx] = 1.0;
            idx++;
          }
        }

        // ---- 3) 6% 粉末喷溅：角向 fBm 羽状丝束 + 径向幂律衰减 + 亮核蓬松尘云 ----
        for (let k = 0; k < dustCenters.length && idx < count; k++) {
          const cr = dustCenters[k];
          const fr = cr.frame;
          const n = dustCounts[k];
          const reach = DUST_REACH[k];
          const seed = DUST_SEED[k];
          for (let j = 0; j < n && idx < count; j++) {
            if ((j & 63) === 0) yield;
            // 角向均匀采样 + 连续噪声调制：不再按角度剔除，避免出现离散辐条
            const puff = rand() < 0.18; // 亮核蓬松撞击尘云
            const s = puff ? 0 : Math.pow(rand(), 0.72);
            const theta = rand() * TAU;
            const dx = Math.cos(theta), dy = Math.sin(theta);
            const angN = fbm3(dx * 34 + cr.c[0] * 9.0, dy * 34 + cr.c[1] * 9.0, cr.c[2] * 9.0 + s * 2.5, 4, seed);
            const filament = smoothstep(0.38, 0.68, angN);
            const rho = puff
              ? cr.r * (0.25 + 1.8 * rand())
              : cr.r * (1.05 + 1.6 * rand()) + s * reach * (0.30 + 0.85 * filament);
            const pt = spherePoint(cr.c, fr, rho, theta + 0.16 * s * (rand() - 0.5));
            const core = puff
              ? 0.65 + 0.35 * clamp(1 - rho / (cr.r * 2.1), 0, 1)
              : 1 - smoothstep(cr.r * 1.2, cr.r * 3.2, rho);
            const fade = Math.pow(clamp(1 - rho / Math.max(reach * 1.5, cr.r * 4), 0, 1), 1.9);
            const grain = fbm3(pt[0] * 24 + seed * 0.17, pt[1] * 24, pt[2] * 24, 2, seed + 31);
            const clump = smoothstep(0.40, 0.68, grain);
            const alpha = clamp((0.025 + 0.14 * fade + 0.18 * core) * (0.18 + 0.82 * clump) * (0.30 + 0.70 * filament), 0.015, 0.28);
            const glow = 212 + 24 * core + 14 * (grain - 0.5);
            px[idx] = pt[0] * 1.0025; py[idx] = pt[1] * 1.0025; pz[idx] = pt[2] * 1.0025;
            pr[idx] = Math.round(clamp(glow - 4, 0, 255));
            pg[idx] = Math.round(clamp(glow, 0, 255));
            pb[idx] = Math.round(clamp(glow + 8, 0, 255));
            pa[idx] = alpha; psize[idx] = 0.95; player[idx] = 2.0; pflag[idx] = 0.0;
            idx++;
          }
        }

        while (idx < count) {
          px[idx] = 0; py[idx] = -1; pz[idx] = 0;
          pr[idx] = 0; pg[idx] = 0; pb[idx] = 0;
          pa[idx] = 0.0; psize[idx] = 0.0; player[idx] = 0.0; pflag[idx] = 0.0;
          idx++;
        }
      }

      // 构建交错 GPU VBO (10 floats/particle: xyz, rgb, alpha/size/layer/flag)
      let vbo = null;
      let orbitBuffer = null;
      if (this._gl) {
        const gl = this._gl;
        const interleaved = new Float32Array(count * 10);
        for (let i = 0; i < count; i++) {
          if((i&511)===0)yield;
          const o = i * 10;
          interleaved[o] = px[i]; interleaved[o + 1] = py[i]; interleaved[o + 2] = pz[i];
          interleaved[o + 3] = pr[i] / 255; interleaved[o + 4] = pg[i] / 255; interleaved[o + 5] = pb[i] / 255;
          interleaved[o + 6] = pa[i]; interleaved[o + 7] = psize[i]; interleaved[o + 8] = player[i]; interleaved[o + 9] = pflag[i];
        }
        yield;
        vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW);
        if (orbit) {
          orbitBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, orbitBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, orbit, gl.STATIC_DRAW);
        }
      }
      yield;
      const ranges = {};
      let okContig = true;
      let prevL = -1;
      for (let i = 0; i < count; i++) {
        const l = Math.round(player[i]);
        if (l !== prevL) {
          if (ranges[l]) { okContig = false; break; }
          ranges[l] = [i, 1];
          prevL = l;
        } else if (ranges[l]) {
          ranges[l][1]++;
        }
      }

      const rec = { count, px, py, pz, pr, pg, pb, pa, psize, player, pcity, pflag, heroes, links, vbo, orbitBuffer, ranges: okContig ? ranges : null };
      this._bodyClouds[cacheKey] = rec;
      return rec;
    }

    _rebuildSatellites(countOverride) {
      const target = countOverride !== undefined ? countOverride : this.satelliteCount;
      const rand = this._frozen !== null ? createSeededRandom(20261217) : Math.random;
      const count = target ? clamp(Math.round(target), 1, 25) : (1 + Math.floor(rand() * 5));
      const fleet = [];
      for (let i = 0; i < count; i++) {
        fleet.push({
          style: (i < 6 && count >= 6) ? i : Math.floor(rand() * 6),
          orbR: 1.20 + rand() * 0.58,
          tilt: (rand() - 0.5) * 1.65,
          incl: 0.24 + rand() * 0.42,
          speed: (0.18 + rand() * 0.28) * (rand() < 0.2 ? -1 : 1),
          phase: rand() * TAU,
          sizeMul: 0.72 + rand() * 0.46
        });
      }
      this._satFleet = fleet;
    }

    playCrown() {
      if (this.activeBody !== "astra" || this.astraStyle !== "crown") return;
      const still = this.reducedMotion || this.visualTuning.motionSpeed === 0 || this._frozen !== null;
      // Replaying the flare leaves the established ring in place.
      if (!this.crownMix) {
        this.crownTime = still ? 2 : 0;
        this.crownMix = still ? 1 : .001;
      }
      this.crownFlare = still ? 5 : 0;
      this.wake();
    }

    syncCrown() {
      // Crown keeps its single arc even during sustained tasks.
      if (this.activeBody === "astra" && this.astraStyle === "crown") this.playCrown();
      else this.crownTime = this.crownFlare = this.crownMix = 0;
      this._syncTaskEffect();
    }

    setAstraStyle(style) {
      this.astraStyle = ["cluster","rainbow","crown"].includes(style) ? style : "m31";
      this.syncCrown();
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setTaskRunning(on) {
      if (this.taskRunning === on) return;
      this.taskRunning = on;
      if (!on) this.setRainbowEgg(false);
      this.wake();
    }

    setRainbowEgg(on) {
      this.longTask = !!on;
      this._syncTaskEffect();
    }

    setLunaMineral(on) {
      this.lunaMineralEgg = !!on;
      this._lunaMineralForced = this.lunaMineralEgg;
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    _syncTaskEffect() {
      // Keep elapsed task state across switches, but never leak the overlay
      // or the freeze into a single-body view, even during fade-out.
      const omni = this.activeBody === "omni";
      const on = this.longTask && omni;
      if (!omni) {
        this._rainbowMix = 0;
        if (this.motionHeld) {
          this.motionHeld = false;
          this.onMotionChange?.();
        }
      }
      if (this.rainbowEgg === on) return;
      this.rainbowEgg = on;
      if (this.reducedMotion) this._rainbowMix = on ? 1 : 0;
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    toggleFormulaCascade() {
      this.formulaCascadeActive = !this.formulaCascadeActive;
      if (this.formulaCascadeActive) {
        this.formulaCascadeAt = this._frozen ?? this._simTime;
        this._cascadeChainIdx = (this._cascadeChainIdx + 1) % DERIVATION_CHAINS.length;
      }
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
      return this.formulaCascadeActive;
    }

    setSatelliteCount(n) {
      if (n === null || n === undefined || Number(n) <= 0) {
        this.satelliteCount = null;
        this._rebuildSatellites();
      } else {
        this.satelliteCount = clamp(Math.round(Number(n)), 1, 25);
        this._rebuildSatellites(this.satelliteCount);
      }
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    _drawSatStyle(ctx, style, wingSpan, wingH, blink) {
      const panelGrad = ctx.createLinearGradient(-wingSpan, 0, wingSpan, 0);
      panelGrad.addColorStop(0, "#1d4ed8"); panelGrad.addColorStop(0.5, "#38bdf8"); panelGrad.addColorStop(1, "#1e40af");
      const goldGrad = ctx.createLinearGradient(-wingSpan, 0, wingSpan, 0);
      goldGrad.addColorStop(0, "#d97706"); goldGrad.addColorStop(0.5, "#fbbf24"); goldGrad.addColorStop(1, "#b45309");

      if (style === 0) {
        // 0: 哈勃望远镜型 (银色镜筒 + 双翼太阳能板)
        ctx.fillStyle = panelGrad;
        ctx.strokeStyle = "rgba(186, 230, 253, 0.75)";
        ctx.lineWidth = 0.7;
        ctx.fillRect(-wingSpan, -wingH * 0.35, wingSpan * 0.65, wingH * 0.7);
        ctx.strokeRect(-wingSpan, -wingH * 0.35, wingSpan * 0.65, wingH * 0.7);
        ctx.fillRect(wingSpan * 0.35, -wingH * 0.35, wingSpan * 0.65, wingH * 0.7);
        ctx.strokeRect(wingSpan * 0.35, -wingH * 0.35, wingSpan * 0.65, wingH * 0.7);
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(-wingH * 0.45, -wingH * 0.9, wingH * 0.9, wingH * 1.8);
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(-wingH * 0.32, -wingH * 0.9, wingH * 0.64, wingH * 0.32);
      } else if (style === 1) {
        // 1: 空间站桁架型 (双排 4 翼金色帆板 + 主桁架)
        ctx.strokeStyle = "rgba(226, 232, 240, 0.9)";
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(-wingSpan * 1.05, 0); ctx.lineTo(wingSpan * 1.05, 0); ctx.stroke();
        ctx.fillStyle = goldGrad;
        ctx.strokeStyle = "rgba(255, 243, 207, 0.78)";
        ctx.lineWidth = 0.7;
        [-0.95, -0.58, 0.34, 0.71].forEach((ox) => {
          ctx.fillRect(wingSpan * ox, -wingH * 0.75, wingSpan * 0.24, wingH * 1.5);
          ctx.strokeRect(wingSpan * ox, -wingH * 0.75, wingSpan * 0.24, wingH * 1.5);
        });
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(-wingH * 0.35, -wingH * 0.65, wingH * 0.7, wingH * 1.3);
      } else if (style === 2) {
        // 2: 星链平板型 (单侧大帆板 + 扁平激光机身)
        ctx.fillStyle = panelGrad;
        ctx.strokeStyle = "rgba(186, 230, 253, 0.8)";
        ctx.lineWidth = 0.7;
        ctx.fillRect(-wingSpan * 0.2, -wingH * 0.55, wingSpan * 1.1, wingH * 0.95);
        ctx.strokeRect(-wingSpan * 0.2, -wingH * 0.55, wingSpan * 1.1, wingH * 0.95);
        ctx.fillStyle = "#cbd5e1";
        ctx.fillRect(-wingSpan * 0.7, -wingH * 0.2, wingSpan * 0.55, wingH * 0.4);
      } else if (style === 3) {
        // 3: 深空抛物面天线型 (金色锅状天线 + 六角星体)
        ctx.fillStyle = goldGrad;
        ctx.fillRect(-wingSpan * 0.95, -wingH * 0.32, wingSpan * 0.58, wingH * 0.64);
        ctx.fillRect(wingSpan * 0.37, -wingH * 0.32, wingSpan * 0.58, wingH * 0.64);
        ctx.fillStyle = "#e2e8f0";
        ctx.beginPath(); ctx.arc(0, -wingH * 0.55, wingH * 0.72, 0.2, Math.PI - 0.2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(-wingH * 0.38, -wingH * 0.25, wingH * 0.76, wingH * 0.68);
      } else if (style === 4) {
        // 4: 导航星三轴翼型 (八角金箔星体 + 三向细长翼)
        ctx.fillStyle = goldGrad;
        ctx.strokeStyle = "rgba(255, 243, 207, 0.75)";
        ctx.lineWidth = 0.75;
        ctx.fillRect(-wingSpan, -wingH * 0.42, wingSpan * 0.66, wingH * 0.84);
        ctx.strokeRect(-wingSpan, -wingH * 0.42, wingSpan * 0.66, wingH * 0.84);
        ctx.fillRect(wingSpan * 0.34, -wingH * 0.42, wingSpan * 0.66, wingH * 0.84);
        ctx.strokeRect(wingSpan * 0.34, -wingH * 0.42, wingSpan * 0.66, wingH * 0.84);
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath(); ctx.arc(0, 0, wingH * 0.55, 0, TAU); ctx.fill();
      } else {
        // 5: 天宫 T 型舱段 (核心舱 + 实验舱 + 旋转太阳翼)
        ctx.fillStyle = panelGrad;
        ctx.fillRect(-wingSpan, -wingH * 0.36, wingSpan * 0.65, wingH * 0.72);
        ctx.fillRect(wingSpan * 0.35, -wingH * 0.36, wingSpan * 0.65, wingH * 0.72);
        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(-wingH * 0.7, -wingH * 0.26, wingH * 1.4, wingH * 0.52);
        ctx.fillRect(-wingH * 0.25, -wingH * 0.85, wingH * 0.5, wingH * 1.7);
      }
      ctx.fillStyle = "rgba(255, 255, 255, " + blink.toFixed(2) + ")";
      ctx.beginPath(); ctx.arc(0, 0, Math.max(1.1, wingH * 0.20), 0, TAU); ctx.fill();
    }

    _drawSatellite(ctx, anchorX, anchorY, radius, t, behindPlanet) {
      const fleet = this._satFleet || [];
      for (let i = 0; i < fleet.length; i++) {
        const sat = fleet[i];
        const orbAngle = (this.reducedMotion ? sat.phase : t * sat.speed + sat.phase);
        const orbR = radius * sat.orbR;
        const lx = Math.cos(orbAngle) * orbR, ly0 = Math.sin(orbAngle) * orbR * sat.incl, lz = Math.sin(orbAngle) * orbR;
        const sx = anchorX + lx * Math.cos(sat.tilt) - ly0 * Math.sin(sat.tilt);
        const sy = anchorY + lx * Math.sin(sat.tilt) + ly0 * Math.cos(sat.tilt);
        const isBehind = lz < 0;
        if (isBehind !== behindPlanet) continue;
        if (isBehind && Math.hypot(sx - anchorX, sy - anchorY) < radius * 0.98) continue;

        const scale = clamp(0.84 + (lz / orbR) * 0.26, 0.62, 1.16) * sat.sizeMul;
        const wingSpan = clamp(radius * 0.13 * scale, 8, 22), wingH = wingSpan * 0.34;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(sat.tilt - 0.18);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const sg = ctx.createRadialGradient(0, 0, 0, 0, 0, wingSpan * 1.15);
        sg.addColorStop(0, "rgba(255, 226, 168, 0.35)");
        sg.addColorStop(0.5, "rgba(147, 197, 253, 0.14)");
        sg.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = sg;
        ctx.beginPath(); ctx.arc(0, 0, wingSpan * 1.15, 0, TAU); ctx.fill();
        ctx.restore();
        const blink = this.reducedMotion ? 0.9 : 0.45 + 0.55 * Math.sin(t * 4.2 + i * 1.7);
        this._drawSatStyle(ctx, sat.style, wingSpan, wingH, blink);
        ctx.restore();
      }
    }


    _spawnOmniGlyph(t) {
      const rnd = this._frozenRng || Math.random;
      const cat = STEM_BANK[Math.floor(rnd() * STEM_BANK.length)];
      const text = cat.items[Math.floor(rnd() * cat.items.length)];
      let onLeft = rnd() < 0.52;
      let ex = 0.08, ey = 0.18;
      for (let tries = 0; tries < 12; tries++) {
        onLeft = rnd() < 0.52;
        ex = onLeft ? (0.06 + rnd() * 0.16) : (0.62 + rnd() * 0.18);
        ey = onLeft ? (0.14 + rnd() * 0.26) : (0.58 + rnd() * 0.24);
        const clash = this._omniGlyphs.some((g) => Math.abs(g.ey - ey) < 0.09 && Math.abs(g.ex - ex) < 0.26);
        if (!clash) break;
      }
      return {
        tag: cat.tag, color: cat.color, text: text, mode: 3,
        bornAt: t, life: 7.2 + rnd() * 2.8,
        ex: ex, ey: ey, onLeft: onLeft,
        vy: (rnd() - 0.5) * 0.008,
        tiltDir: rnd() < 0.5 ? -1 : 1
      };
    }

    _renderFormulaCascade(ctx, w, h, t) {
      if (!this.formulaCascadeActive || this.activeBody !== "omni") return;
      const chain = DERIVATION_CHAINS[this._cascadeChainIdx % DERIVATION_CHAINS.length];
      const elapsed = Math.max(0, t - this.formulaCascadeAt);
      // 避开 Codex 左侧边栏，稳居主视口左上角
      const hasSidebar = typeof document !== "undefined" && !!document.querySelector("[data-mirage-sidebar-glass='true'], .mx-sidebar");
      const baseX = hasSidebar ? Math.min(w * 0.34, 286) : 34;
      const baseY = 66;
      ctx.save();
      ctx.font = 'italic 400 11px "Georgia", "Palatino Linotype", "Segoe Script", "Cambria Math", serif';
      ctx.textAlign = "left";
      for (let i = 0; i < chain.length; i++) {
        const lineAge = elapsed - i * 0.55;
        if (lineAge <= 0) continue;
        const fade = clamp(lineAge / 0.65, 0, 1);
        const chars = Math.min(chain[i].length, Math.floor(lineAge * 36) + 2);
        const lineTxt = chain[i].slice(0, chars);
        ctx.fillStyle = i === chain.length - 1
          ? ("rgba(125, 211, 252, " + (0.62 * fade).toFixed(3) + ")")
          : ("rgba(203, 213, 225, " + (0.42 * fade).toFixed(3) + ")");
        ctx.fillText(lineTxt, baseX, baseY + i * 16);
      }
      ctx.restore();
    }

    _renderOmniHUD(ctx, w, h, t, px, py) {
      // Quiet Luxury 星图仪总览：极细黄道同心星环 + 发光天体 + 无框全息公式水墨铭文
      const cx = w * 0.35 + (this.reducedMotion ? 0 : px * -0.26);
      const cy = h * 0.62 + (this.reducedMotion ? 0 : py * -0.22);
      const yaw = -0.52 + (this.reducedMotion ? 0 : Math.sin(t * 0.06) * 0.04 + (this.yaw - 0.45) * 0.45);
      const pitch = 0.42 + (this.reducedMotion ? 0 : (this.pitch - 0.18) * 0.32);
      const scale = Math.min(w, h) * 0.30 * this.zoom;
      const cyw = Math.cos(yaw), syw = Math.sin(yaw);
      const cph = Math.cos(pitch), sph = Math.sin(pitch);

      const proj = (wx, wy, wz) => {
        const x1 = wx * cyw - wz * syw;
        const z1 = wz * cyw + wx * syw;
        const y2 = wy * cph - z1 * sph;
        const z2 = z1 * cph + wy * sph;
        const cam = 2.65;
        const p = cam / Math.max(0.45, cam - z2);
        return { sx: cx + x1 * scale * p, sy: cy - y2 * scale * p, z: z2, p: p };
      };

      ctx.save();

      // 预先计算三大局域天体屏幕坐标，用于坐标系的“近天体/近边缘显影、中间近乎隐没”空间调制
      const earthA = 0.76, earthB = 0.76, earthInc = 0.04;
      const earthAng = (this.reducedMotion ? 2.3 : t * 0.18 + 2.3);
      const ex = Math.cos(earthAng) * earthA, ez = Math.sin(earthAng) * earthB, ey = Math.sin(earthAng) * earthInc;
      const moonR = 0.17, moonAng = (this.reducedMotion ? 2.1 : t * 0.92 + 2.1);
      const mx = ex + Math.cos(moonAng) * moonR, mz = ez + Math.sin(moonAng) * moonR, my = ey + Math.sin(moonAng) * 0.025;
      const sunP = proj(0, 0, 0), earthP = proj(ex, ey, ez), moonP = proj(mx, my, mz);

      const astraX = w * 0.72, astraY = h * 0.28;
      const coordAlpha = (sx, sy, base) => {
        const dSun = Math.hypot(sx - sunP.sx, sy - sunP.sy);
        const dEar = Math.hypot(sx - earthP.sx, sy - earthP.sy);
        const dMoo = Math.hypot(sx - moonP.sx, sy - moonP.sy);
        const dAst = Math.hypot(sx - astraX, sy - astraY);
        const nearBody = Math.max(
          Math.exp(-(dSun * dSun) / 6800),
          Math.exp(-(dEar * dEar) / 4200),
          Math.exp(-(dMoo * dMoo) / 2200),
          Math.exp(-(dAst * dAst) / 26000) * 0.72
        );
        const edgeX = Math.min(sx, w - sx) / Math.max(1, w * 0.16);
        const edgeY = Math.min(sy, h - sy) / Math.max(1, h * 0.18);
        const nearEdge = clamp(1.0 - Math.min(edgeX, edgeY), 0, 1);
        const mod = 0.02 + nearBody * 0.92 + nearEdge * nearEdge * 0.78;
        return clamp(base * mod, 0.004, 0.28);
      };

      // 1. 全屏方格坐标系（分 4 档透明度合批绘制，将 1700+ 次 draw call 压缩到 5 次以稳住 60 FPS）
      const gridStep = 84;
      const segLen = 48;
      const gBins = [[], [], [], []];
      const pushBin = (a, x0, y0, x1, y1) => {
        const bi = a < 0.05 ? 0 : (a < 0.10 ? 1 : (a < 0.16 ? 2 : 3));
        gBins[bi].push(x0, y0, x1, y1);
      };
      for (let gx = (w % gridStep) * 0.5; gx < w; gx += gridStep) {
        for (let sy0 = 0; sy0 < h; sy0 += segLen) {
          const sy1 = Math.min(h, sy0 + segLen);
          const a = coordAlpha(gx, (sy0 + sy1) * 0.5, 0.17);
          if (a >= 0.014) pushBin(a, gx, sy0, gx, sy1);
        }
      }
      for (let gy = (h % gridStep) * 0.5; gy < h; gy += gridStep) {
        for (let sx0 = 0; sx0 < w; sx0 += segLen) {
          const sx1 = Math.min(w, sx0 + segLen);
          const a = coordAlpha((sx0 + sx1) * 0.5, gy, 0.17);
          if (a >= 0.014) pushBin(a, sx0, gy, sx1, gy);
        }
      }
      const gAlphas = ["rgba(148,163,184,0.032)", "rgba(148,163,184,0.075)", "rgba(148,163,184,0.125)", "rgba(148,163,184,0.185)"];
      ctx.lineWidth = 0.55;
      for (let bi = 0; bi < 4; bi++) {
        const arr = gBins[bi];
        if (!arr.length) continue;
        ctx.strokeStyle = gAlphas[bi];
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 4) {
          ctx.moveTo(arr[i], arr[i + 1]);
          ctx.lineTo(arr[i + 2], arr[i + 3]);
        }
        ctx.stroke();
      }
      // 交叉点微十字准星（单批绘制）
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = "rgba(186,230,253,0.14)";
      ctx.beginPath();
      for (let gx = (w % gridStep) * 0.5; gx < w; gx += gridStep) {
        for (let gy = (h % gridStep) * 0.5; gy < h; gy += gridStep) {
          if (coordAlpha(gx, gy, 0.24) < 0.05) continue;
          ctx.moveTo(gx - 2.5, gy); ctx.lineTo(gx + 2.5, gy);
          ctx.moveTo(gx, gy - 2.5); ctx.lineTo(gx, gy + 2.5);
        }
      }
      ctx.stroke();

      // 唯一 1 条主黄道轨道环 (r=0.76，单路径绘制)
      const rr = 0.76;
      const entry=this._flight && !this._flight.departing?this._flight.local:1;
      ctx.lineWidth = 0.85;
      ctx.strokeStyle = "rgba(125,211,252,0.22)";
      ctx.beginPath();
      for (let s = 0; s <= 72; s++) {
        const a0 = (s / 72) * TAU * Math.min(1,entry*1.33);
        const q0 = proj(Math.cos(a0) * rr, 0, Math.sin(a0) * rr);
        if (s === 0) ctx.moveTo(q0.sx, q0.sy);
        else ctx.lineTo(q0.sx, q0.sy);
      }
      ctx.stroke();

      // 2. 从太阳系延伸向右上巨型紫晶星系的引力弧线（优雅曲率，而非直楞虚线）
      const o0 = proj(0, 0, 0);
      const gxTargetX = w * 0.72, gxTargetY = h * 0.28;
      const arcGrad = ctx.createLinearGradient(o0.sx, o0.sy, gxTargetX, gxTargetY);
      arcGrad.addColorStop(0, "rgba(251, 191, 36, 0.22)");
      arcGrad.addColorStop(0.45, "rgba(167, 139, 250, 0.24)");
      arcGrad.addColorStop(1, "rgba(232, 121, 249, 0)");
      ctx.strokeStyle = arcGrad;
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2, 5]);
      ctx.beginPath();
      ctx.moveTo(o0.sx, o0.sy);
      ctx.quadraticCurveTo(w * 0.46, h * 0.36, gxTargetX, gxTargetY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = "rgba(216, 180, 254, 0.52)";
      ctx.fillText("ASTRA · 1,344 LY", w * 0.73, h * 0.48);

      // 3. 发光天体：Sol（恒星衍射星芒）、Terra（微发光蓝绿地球 + 卫星）、Luna（珍珠新月）

      const ents = [
        { key: "sol", p: sunP, r: 17 * sunP.p * this.zoom, label: "SOL" },
        { key: "terra", p: earthP, r: 10.5 * earthP.p * this.zoom, label: "TERRA" },
        { key: "luna", p: moonP, r: 4.5 * moonP.p * this.zoom, label: "LUNA" }
      ].sort((a, b) => a.p.z - b.p.z);

      for (let i = 0; i < ents.length; i++) {
        const e = ents[i];
        if(entry<1) e.r*=clamp((entry-({sol:.28,terra:.44,luna:.56})[e.key])/.37,0,1);
        if(e.r<.1)continue;
        if (e.key === "sol") {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const g = ctx.createRadialGradient(e.p.sx, e.p.sy, 0, e.p.sx, e.p.sy, e.r * 3.0);
          g.addColorStop(0, "rgba(255, 252, 235, 0.95)");
          g.addColorStop(0.22, "rgba(253, 224, 71, 0.62)");
          g.addColorStop(0.55, "rgba(245, 158, 11, 0.16)");
          g.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r * 3.0, 0, TAU); ctx.fill();
          // 柔和四芒星衍射光针
          ctx.strokeStyle = "rgba(255, 243, 200, 0.32)";
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(e.p.sx - e.r * 2.1, e.p.sy); ctx.lineTo(e.p.sx + e.r * 2.1, e.p.sy);
          ctx.moveTo(e.p.sx, e.p.sy - e.r * 2.1); ctx.lineTo(e.p.sx, e.p.sy + e.r * 2.1);
          ctx.stroke();
          ctx.restore();
        } else if (e.key === "terra") {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const tg = ctx.createRadialGradient(e.p.sx, e.p.sy, e.r * 0.4, e.p.sx, e.p.sy, e.r * 2.1);
          tg.addColorStop(0, "rgba(56, 189, 248, 0.35)");
          tg.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = tg;
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r * 2.1, 0, TAU); ctx.fill();
          ctx.restore();

          const lx = sunP.sx - e.p.sx, ly = sunP.sy - e.p.sy, ll = Math.hypot(lx, ly) || 1;
          const eg = ctx.createRadialGradient(e.p.sx + (lx / ll) * e.r * 0.48, e.p.sy + (ly / ll) * e.r * 0.48, e.r * 0.08, e.p.sx, e.p.sy, e.r);
          eg.addColorStop(0, "#7dd3fc"); eg.addColorStop(0.55, "#1d4ed8"); eg.addColorStop(1, "#060e1f");
          ctx.fillStyle = eg;
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r, 0, TAU); ctx.fill();
          ctx.save();
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r, 0, TAU); ctx.clip();
          const spinOff = ((t * 0.22) % 1) * e.r * 2.0 - e.r;
          ctx.fillStyle = "rgba(52, 211, 153, 0.65)";
          ctx.beginPath(); ctx.ellipse(e.p.sx + spinOff * 0.5 - e.r * 0.2, e.p.sy - e.r * 0.14, e.r * 0.38, e.r * 0.22, 0.35, 0, TAU); ctx.fill();
          ctx.restore();
          ctx.strokeStyle = "rgba(186, 230, 253, 0.55)";
          ctx.lineWidth = 0.8;
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r + 0.4, 0, TAU); ctx.stroke();
          this._drawSatellite(ctx, e.p.sx, e.p.sy, e.r * 0.72, t, false);
        } else {
          const lx = sunP.sx - e.p.sx, ly = sunP.sy - e.p.sy, ll = Math.hypot(lx, ly) || 1;
          const mg = ctx.createRadialGradient(e.p.sx + (lx / ll) * e.r * 0.5, e.p.sy + (ly / ll) * e.r * 0.5, 0.4, e.p.sx, e.p.sy, e.r);
          mg.addColorStop(0, "#f8fafc"); mg.addColorStop(0.55, "#94a3b8"); mg.addColorStop(1, "#1e293b");
          ctx.fillStyle = mg;
          ctx.beginPath(); ctx.arc(e.p.sx, e.p.sy, e.r, 0, TAU); ctx.fill();
        }
        ctx.fillStyle = "rgba(226, 232, 240, 0.58)";
        ctx.font = '8.5px "JetBrains Mono", monospace';
        let lxOff = e.p.sx - e.r * 0.65;
        let lyOff = e.p.sy + e.r + 13;
        if (e.key === "terra") {
          lxOff = e.p.sx + e.r + 7;
          lyOff = e.p.sy + 3;
        } else if (e.key === "luna") {
          const dx = moonP.sx - earthP.sx, dy = moonP.sy - earthP.sy;
          const dl = Math.hypot(dx, dy) || 1;
          lxOff = e.p.sx + (dx / dl) * (e.r + 11) - 12;
          lyOff = e.p.sy + (dy / dl) * (e.r + 11) + 4;
        }
        ctx.fillText(e.label, lxOff, lyOff);
      }

      // 4. 无框全息学科铭文（去掉硬边框盒子，改为优雅极简透明排版）
      if (!this.reducedMotion) {
        if (this._omniGlyphs.length === 0) {
          for (let k = 0; k < 3; k++) this._omniGlyphs.push(this._spawnOmniGlyph(t - 0.6 - k * 0.55));
          this._omniNextSpawn = t + 0.7;
        }
        this._omniGlyphs = this._omniGlyphs.filter((g) => t - g.bornAt < g.life);
        if (this._omniGlyphs.length < 4 && t >= this._omniNextSpawn) {
          this._omniGlyphs.push(this._spawnOmniGlyph(t));
          this._omniNextSpawn = t + 0.85 + Math.random() * 0.95;
        }
      } else if (this._omniGlyphs.length === 0) {
        for (let k = 0; k < 3; k++) this._omniGlyphs.push(this._spawnOmniGlyph(t - 2.2));
      }

      for (let i = 0; i < this._omniGlyphs.length; i++) {
        const g = this._omniGlyphs[i];
        const age = Math.max(0, t - g.bornAt);
        const u = clamp(age / g.life, 0, 1);

        if (g.mode === 3) {
          const alpha = Math.sin(u * Math.PI) * 0.52;
          if (alpha <= 0.02) continue;
          const sx = w * g.ex + (this.reducedMotion ? 0 : px * 0.12);
          const sy = h * (g.ey + g.vy * age) + (this.reducedMotion ? 0 : py * 0.12);
          const tilt = Math.sin(u * Math.PI) * 0.03 * g.tiltDir;
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(tilt);
          ctx.font = '400 10px "JetBrains Mono", monospace';
          const fullTxt = g.tag + " · " + g.text;
          const tw = ctx.measureText(fullTxt).width;
          const tx = g.onLeft ? 0 : -tw;
          ctx.globalAlpha = alpha;
          ctx.fillStyle = g.color;
          ctx.fillText(g.tag, tx, 0);
          const tagW = ctx.measureText(g.tag).width;
          ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
          ctx.fillText(" · " + g.text, tx + tagW, 0);
          ctx.restore();
          continue;
        }

        let wx = g.gx, wy = g.gy, wz = g.gz, tilt = 0, alpha = 0, anchorPt = null;
        if (g.mode === 0) {
          const slideIn = Math.min(1, u / 0.20), tiltOut = clamp((u - 0.68) / 0.32, 0, 1);
          const easeIn = 1 - Math.pow(1 - slideIn, 3);
          wx = g.gx + (1 - easeIn) * g.vx * 2.0;
          wz = g.gz;
          wy = 0.08 + easeIn * 0.16 - tiltOut * 0.08;
          tilt = tiltOut * tiltOut * g.tiltDir * g.tiltMax;
          alpha = Math.sin(Math.min(1, u / 0.18) * Math.PI * 0.5) * (1 - tiltOut * tiltOut);
          anchorPt = proj(g.gx, 0, g.gz);
        } else {
          const ang = g.orbitAng + age * 0.35;
          wx = ex + Math.cos(ang) * 0.24; wz = ez + Math.sin(ang) * 0.24;
          wy = ey + 0.16 + u * 0.10;
          tilt = Math.sin(u * Math.PI) * 0.08 * g.tiltDir;
          alpha = Math.sin(u * Math.PI);
        }

        const pt = proj(wx, wy, wz);
        if (alpha <= 0.02) continue;

        ctx.save();
        if (anchorPt && g.mode === 0) {
          ctx.globalAlpha = clamp(alpha * 0.36, 0, 0.42);
          ctx.strokeStyle = g.color;
          ctx.lineWidth = 0.55;
          ctx.setLineDash([1.5, 3]);
          ctx.beginPath(); ctx.moveTo(anchorPt.sx, anchorPt.sy); ctx.lineTo(pt.sx, pt.sy + 5); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = g.color;
          ctx.beginPath(); ctx.arc(anchorPt.sx, anchorPt.sy, 1.5, 0, TAU); ctx.fill();
        }
        ctx.translate(pt.sx, pt.sy);
        ctx.rotate(tilt);
        const fz = clamp(10 * pt.p, 9, 13);
        ctx.font = '400 ' + fz.toFixed(1) + 'px "JetBrains Mono", monospace';
        ctx.globalAlpha = clamp(alpha * 0.62, 0, 0.68);
        ctx.fillStyle = g.color;
        ctx.fillText(g.tag, 0, 0);
        const tagW = ctx.measureText(g.tag).width;
        ctx.fillStyle = "rgba(238, 242, 248, 0.85)";
        ctx.fillText(" · " + g.text, tagW, 0);
        ctx.restore();
      }
      // 仅当指针靠近某个天体或双击左键展开全公式时，才显现该天体对应的天体力学公式
      const ptrX = this.pointer.x * w, ptrY = this.pointer.y * h;
      const hoverTargets = [
        { p: sunP, eq: "L_☉ = 4πR²σT⁴", col: "rgba(253, 224, 71, 0.68)" },
        { p: earthP, eq: "T² = (4π²/GM)a³", col: "rgba(125, 211, 252, 0.68)" },
        { p: moonP, eq: "F = Gm₁m₂/r²", col: "rgba(203, 213, 225, 0.62)" }
      ];
      for (let i = 0; i < hoverTargets.length; i++) {
        const ht = hoverTargets[i];
        const dist = Math.hypot(ptrX - ht.p.sx, ptrY - ht.p.sy);
        if (this.formulaCascadeActive || dist < 68) {
          ctx.save();
          ctx.font = 'italic 400 10.5px "Georgia", "Palatino Linotype", "Cambria Math", serif';
          ctx.fillStyle = ht.col;
          ctx.fillText(ht.eq, ht.p.sx + 16, ht.p.sy - 10);
          ctx.restore();
        }
      }
      ctx.restore();
    }

    _uLoc(prg, name) {
      const cache = this._glRes.uCache;
      let m = cache.get(prg);
      if (!m) { m = Object.create(null); cache.set(prg, m); }
      if (!(name in m)) m[name] = this._gl.getUniformLocation(prg, name);
      return m[name];
    }

    _aLoc(prg, name) {
      const cache = this._glRes.aCache;
      let m = cache.get(prg);
      if (!m) { m = Object.create(null); cache.set(prg, m); }
      if (!(name in m)) m[name] = this._gl.getAttribLocation(prg, name);
      return m[name];
    }

    _disposeCloud(rec) {
      const gl = this._gl;
      if (!gl || !rec) return;
      if (rec.vbo) { gl.deleteBuffer(rec.vbo); rec.vbo = null; }
      if (rec.orbitBuffer) { gl.deleteBuffer(rec.orbitBuffer); rec.orbitBuffer = null; }
    }

    _disposeWebGL() {
      const gl = this._gl, res = this._glRes;
      if (!gl || !res) return;
      for (const k of Object.keys(this._bodyClouds || {})) {
        this._disposeCloud(this._bodyClouds[k]);
        delete this._bodyClouds[k];
      }
      if (res.codeTex) {
        for (const k of Object.keys(res.codeTex)) {
          if (res.codeTex[k]) gl.deleteTexture(res.codeTex[k]);
        }
        res.codeTex = {};
      }
      if (res.detailTex) gl.deleteTexture(res.detailTex);
      if (res.quadBuf) gl.deleteBuffer(res.quadBuf);
      if (res.fbos) {
        for (const k of ["scene", "b0", "b1"]) {
          const f = res.fbos[k];
          if (!f) continue;
          if (f.fbo) gl.deleteFramebuffer(f.fbo);
          if (f.tex) gl.deleteTexture(f.tex);
          if (f.depth) gl.deleteRenderbuffer(f.depth);
        }
        res.fbos = null;
      }
      for (const p of [res.pProg, res.bgProg, res.thProg, res.blProg, res.detailProg, res.cpProg, res.occProg]) {
        if (p) gl.deleteProgram(p);
      }
      res.uCache?.clear();
      res.aCache?.clear();
      this._glRes = null;
      try { gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch {}
      this._gl = null;
    }

    _bindParticles(cloud) {
      const gl=this._gl, res=this._glRes;
      gl.bindBuffer(gl.ARRAY_BUFFER, cloud.vbo);
      const stride = 40;
      const lPos = this._aLoc(res.pProg, "aPos");
      const lCol = this._aLoc(res.pProg, "aCol");
      const lMeta = this._aLoc(res.pProg, "aMeta");
      gl.enableVertexAttribArray(lPos);
      gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(lCol);
      gl.vertexAttribPointer(lCol, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(lMeta);
      gl.vertexAttribPointer(lMeta, 4, gl.FLOAT, false, stride, 24);
      const lOrbit = this._aLoc(res.pProg, "aOrbit");
      if (lOrbit >= 0) {
        if (cloud.orbitBuffer) {
          gl.bindBuffer(gl.ARRAY_BUFFER, cloud.orbitBuffer);
          gl.enableVertexAttribArray(lOrbit);
          gl.vertexAttribPointer(lOrbit, 4, gl.FLOAT, false, 16, 0);
        } else {
          gl.disableVertexAttribArray(lOrbit);
          gl.vertexAttrib4f(lOrbit, 0, 0, 0, 0);
        }
      }
    }

    _drawTaskLight(cloud) {
      const gl=this._gl, res=this._glRes;
      gl.useProgram(res.pProg);
      this._bindParticles(cloud);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform2f(this._uLoc(res.pProg, "uTaskNebula"),this._rainbowMix,this._taskTime);
      gl.uniform1f(this._uLoc(res.pProg, "uLayerPass"),5);
      gl.drawArrays(gl.POINTS,0,Math.min(cloud.count,24000));
      gl.disable(gl.BLEND);
    }

    _renderWebGL(cloud, profile, w, h, anchorX, anchorY, radius, yawB, pitchB, spin, t) {
      const gl = this._gl, res = this._glRes;
      if (!gl || this._glLost || !res || !cloud.vbo) return false;
      const pw = this._glCanvas.width, ph = this._glCanvas.height;
      if (pw <= 0 || ph <= 0) return false;
      this._ensureFBOs(pw, ph);
      const fbos = res.fbos;
      const uLoc = (p, n) => this._uLoc(p, n);

      const drawQuad = (prg, fbo) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo ? fbo.fbo : null);
        gl.viewport(0, 0, fbo ? fbo.w : pw, fbo ? fbo.h : ph);
        gl.useProgram(prg);
        gl.bindBuffer(gl.ARRAY_BUFFER, res.quadBuf);
        const loc = this._aLoc(prg, "aQuad");
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };

      // Pass 1: 场景渲染到 scene FBO
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.scene.fbo);
      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // 1a. 背景渐变
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      const view = this._display;
      const bgRGB = view.bg || [[0.10, 0.08, 0.20], [0.05, 0.05, 0.12], [0.02, 0.02, 0.05]];
      gl.useProgram(res.bgProg);
      gl.uniform1f(uLoc(res.bgProg, "uCrownMix"), view.night);
      gl.uniform2f(uLoc(res.bgProg, "uAnchorNorm"), anchorX / w, anchorY / h);
      gl.uniform3fv(uLoc(res.bgProg, "uC0"), bgRGB[0]);
      gl.uniform3fv(uLoc(res.bgProg, "uC1"), bgRGB[1]);
      gl.uniform3fv(uLoc(res.bgProg, "uC2"), bgRGB[2]);
      drawQuad(res.bgProg, fbos.scene);

      // 1b. 10万~20万 GPU 点精灵粒子
      const modeMap = { astra: 0, sun: 1, terra: 2, luna: 3 };
      const mode = modeMap[profile.id] !== undefined ? modeMap[profile.id] : 0;
      let L = profile.light || { x: -0.5, y: -0.45, z: 0.72 };
      let lunaOpp = 1.0;
      if (profile.id === "luna") {
        // 2.3 动态月相（120s/轮）：phi=π 满月、phi=0 新月；reducedMotion 固定丰满盈凸月 0.72π
        const phi = this.reducedMotion
          ? 0.72 * Math.PI
          : ((t / LUNA_PHASE_PERIOD) % 1.0) * TAU + 0.68 * Math.PI;
        const lx = -Math.sin(phi), ly = -0.10, lz = -Math.cos(phi);
        const lln = Math.hypot(lx, ly, lz) || 1;
        L = { x: lx / lln, y: ly / lln, z: lz / lln };
        const oppAngle = Math.abs(((phi - Math.PI + Math.PI * 3) % TAU) - Math.PI);
        lunaOpp = 1.0 + 0.24 * Math.exp(-oppAngle / 0.14);
      }
      const ll = Math.hypot(L.x, L.y, L.z) || 1;

      gl.useProgram(res.pProg);
      gl.uniform4f(uLoc(res.pProg, "uCrown"), view.arc, view.time, pw/w, view.flare);
      this._bindParticles(cloud);

      gl.uniform1f(uLoc(res.pProg, "uYaw"), yawB);
      gl.uniform1f(uLoc(res.pProg, "uPitch"), pitchB);
      gl.uniform1f(uLoc(res.pProg, "uCloudSpin"), spin * 0.15);
      // 2.6：reducedMotion 下动画时间 uniform 固定 0.0（差速自转 / 环流云 / 开普勒轨道全部静止）
      gl.uniform1f(uLoc(res.pProg, "uTime"), this.reducedMotion ? 0.0 : t);
      gl.uniform1f(uLoc(res.pProg, "uFocus"), this.focusPull);
      const isCluster = profile.id === "astra" && view.style === "cluster";
      const uAnchorX = profile.id === "omni" ? w * 0.72 : anchorX;
      const uAnchorY = profile.id === "omni" ? h * 0.28 : anchorY;
      const uRadiusVal = profile.id === "omni" ? radius * 1.42 : (isCluster ? radius * 1.38 : radius);
      gl.uniform1f(uLoc(res.pProg, "uRadius"), uRadiusVal);
      gl.uniform2f(uLoc(res.pProg, "uAnchor"), uAnchorX, uAnchorY);
      gl.uniform2f(uLoc(res.pProg, "uRes"), w, h);
      gl.uniform4fv(uLoc(res.pProg, "uBh"), this.blackHole);
      gl.uniform4f(uLoc(res.pProg, "uBhParams"), this.bhParams.scale, this.bhParams.lensing, this.bhParams.diskGlow, 0.0);
      gl.uniform1f(uLoc(res.pProg, "uPointScale"), this.visualTuning.pointScale);
      const rainbowVal = view.style === "rainbow" && (profile.id === "astra" || profile.id === "omni") ? 1 : 0;
      gl.uniform1f(uLoc(res.pProg, "uRainbow"), rainbowVal);
      gl.uniform1f(uLoc(res.pProg, "uCluster"), isCluster ? 1.0 : 0.0);
      gl.uniform1f(uLoc(res.pProg, "uEggTime"), this._eggTime);
      gl.uniform1f(uLoc(res.pProg, "uBhTime"), this.blackHoleTime);
      gl.uniform3f(uLoc(res.pProg, "uLight"), L.x / ll, L.y / ll, L.z / ll);
      gl.uniform1f(uLoc(res.pProg, "uLunaOpp"), lunaOpp);
      gl.uniform1f(uLoc(res.pProg, "uLunaMineral"), this.lunaMineralEgg ? 1.0 : 0.0);
      gl.uniform1i(uLoc(res.pProg, "uMode"), mode);
      gl.uniformMatrix3fv(uLoc(res.pProg, "uTilt"), false,
        mode === 0 ? (profile.id === "omni" ? TILT_OMNI : TILT_ASTRA) : TILT_ID);
      gl.uniform1f(uLoc(res.pProg, "uOrbitV0"), 0.18);
      gl.uniform1f(uLoc(res.pProg, "uPatternSpeed"), 0.10);
      const trn = this._transit;
      const trnOn = !!(trn && trn.active);
      gl.uniform2f(uLoc(res.pProg, "uTransit"), trnOn ? trn.p : -1, trnOn ? (trn.departing ? 1 : 2) : 0);

      const drawLayer = (lyr) => {
        const rg = cloud.ranges ? cloud.ranges[lyr] : null;
        if (cloud.ranges && !rg) return;
        const st = rg ? rg[0] : 0;
        const cnt = rg ? rg[1] : cloud.count;
        if (cnt > 0) gl.drawArrays(gl.POINTS, st, cnt);
      };
      if (mode === 0) {
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        if (view.arc < 1) {
          gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 0.0);
          drawLayer(0);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 1.0);
          drawLayer(1);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
          gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 2.0);
          drawLayer(2);
          gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 3.0);
          drawLayer(3);
        }
        if (view.arc > 0) {
          gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 4);
          gl.drawArrays(gl.POINTS, 0, Math.min(cloud.count, 62000));
        }
      } else {
        // 2.0R 球体几何深度遮罩：先写精确球面深度与暗色底衬，再画粒子
        let occAlpha = 1 - (view.arc || 0);
        // 2.8 转场：旧星体遮罩随粒子同步消融；新星体遮罩随凝形（p∈[0.44,0.58]）渐显
        if (trnOn) occAlpha *= trn.departing ? (1 - smoothstep(0.05, 0.28, trn.p)) : smoothstep(0.44, 0.58, trn.p);
        if (this.blackHole[2] > 0.01) occAlpha *= clamp(1 - this.blackHole[2], 0, 1);
        if (occAlpha > 0.01) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.scene.fbo);
          gl.viewport(0, 0, pw, ph);
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.ALWAYS);
          gl.depthMask(true);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.useProgram(res.occProg);
          gl.uniform2f(uLoc(res.occProg, "uRes"), w, h);
          gl.uniform2f(uLoc(res.occProg, "uAnchor"), uAnchorX, uAnchorY);
          gl.uniform1f(uLoc(res.occProg, "uRadius"), uRadiusVal);
          gl.uniform3f(uLoc(res.occProg, "uLight"), L.x / ll, L.y / ll, L.z / ll);
          gl.uniform1i(uLoc(res.occProg, "uMode"), mode);
          gl.uniform1f(uLoc(res.occProg, "uOccAlpha"), occAlpha);
          gl.bindBuffer(gl.ARRAY_BUFFER, res.quadBuf);
          const occLoc = this._aLoc(res.occProg, "aQuad");
          gl.enableVertexAttribArray(occLoc);
          gl.vertexAttribPointer(occLoc, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        // drawQuad 改动了 program/ARRAY_BUFFER，必须重新绑定粒子程序与属性
        gl.useProgram(res.pProg);
        this._bindParticles(cloud);
        // layer 0：球面有序粒子，深度 LEQUAL 只保留正面，depthMask(false) 不污染深度
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 0.0);
        drawLayer(0);
        // layer 1：Terra 云层半透明遮蔽混合；Sol 日冕/日珥自发光加法混合
        gl.blendFunc(gl.SRC_ALPHA, mode === 2 ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
        gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 1.0);
        drawLayer(1);
        // layer 2：Terra 瑞利大气薄壳 + 夜面极光 + 气辉（加法）
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.uniform1f(uLoc(res.pProg, "uLayerPass"), 2.0);
        drawLayer(2);
        gl.depthMask(true);
        gl.depthFunc(gl.LESS);
        gl.disable(gl.DEPTH_TEST);
      }

      // Fine stars join M31 before lensing; nothing is painted over the black hole.
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, res.detailTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._detailCanvas);
      gl.useProgram(res.detailProg);
      gl.uniform1i(uLoc(res.detailProg, "uDetail"), 0);
      drawQuad(res.detailProg, fbos.scene);

      // Pass 2: HDR Bloom 亮部提取 + 双向高斯模糊
      gl.disable(gl.BLEND);
      gl.useProgram(res.thProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.scene.tex);
      gl.uniform1i(uLoc(res.thProg, "uTex"), 0);
      drawQuad(res.thProg, fbos.b0);

      gl.useProgram(res.blProg);
      gl.uniform1i(uLoc(res.blProg, "uTex"), 0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.b0.tex);
      gl.uniform2f(uLoc(res.blProg, "uDir"), 1.4 / fbos.bw, 0.0);
      drawQuad(res.blProg, fbos.b1);

      gl.bindTexture(gl.TEXTURE_2D, fbos.b1.tex);
      gl.uniform2f(uLoc(res.blProg, "uDir"), 0.0, 1.4 / fbos.bh);
      drawQuad(res.blProg, fbos.b0);

      // Pass 3: ACES Filmic 色调映射合成输出
      gl.useProgram(res.cpProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.scene.tex);
      gl.uniform1i(uLoc(res.cpProg, "uScene"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fbos.b0.tex);
      gl.uniform1i(uLoc(res.cpProg, "uBloom"), 1);
      gl.uniform1f(uLoc(res.cpProg, "uBloomK"), (isCluster ? 0.36 : (profile.emissive ? 0.85 : 0.42)) * this.visualTuning.bloom);
      gl.uniform4fv(uLoc(res.cpProg, "uBh"), this.blackHole);
      gl.uniform4f(uLoc(res.cpProg, "uBhParams"), this.bhParams.scale, this.bhParams.lensing, this.bhParams.diskGlow, 0.0);
      gl.uniform2f(uLoc(res.cpProg, "uRes"), w, h);
      gl.uniform1f(uLoc(res.cpProg, "uBhPulse"), this.blackHolePulse);
      gl.uniform1f(uLoc(res.cpProg, "uBhTime"), this.blackHoleTime);
      // 3.1 隙光五拍转场 uniforms
      let trnP = -1, trnMode = 0, r1x = 0.5, r1y = 0.5, r2x = -1, r2y = -1;
      let gAx = 0.5, gAy = 0.5, gR = 0.1, glx = 0, gly = 1;
      const diskInv = this._diskInvBuf;
      diskInv[0] = 1; diskInv[1] = 0; diskInv[2] = 0; diskInv[3] = 1;
      let codeKey = profile.id === "omni" ? "omni" : profile.id;
      if (trnOn) {
        trnP = trn.p; trnMode = trn.mode;
        r1x = trn.origin[0]; r1y = trn.origin[1]; r2x = trn.origin2[0]; r2y = trn.origin2[1];
        const isOmni = profile.id === "omni";
        const isCrown = trn.body === "astra" && trn.style === "crown";
        gAx = isCrown ? trn.origin[0] : (isOmni ? 0.72 : anchorX / w);
        gAy = isCrown ? trn.origin[1] : (isOmni ? 0.28 : anchorY / h);
        gR = (isOmni ? radius * 1.42 : radius) / h;
        const llen = Math.hypot(L.x, L.y) || 1;
        glx = L.x / llen; gly = L.y / llen;
        if (profile.id === "astra" || isOmni) {
          const tx = isOmni ? 0.96 : 0.92, tz = -0.34;
          const cx = Math.cos(tx), sx = Math.sin(tx), cz = Math.cos(tz), sz = Math.sin(tz);
          const cy = Math.cos(yawB), sy = Math.sin(yawB), cp = Math.cos(pitchB), sp = Math.sin(pitchB);
          const a00 = cz * cy, a01 = sz * sx * cy - cx * sy;
          const a10 = sz * cp - cz * sy * sp, a11 = -cz * sx * cp - cx * cy * sp - sz * sx * sy * sp;
          const det = a00 * a11 - a01 * a10;
          if (Math.abs(det) > 1e-6) {
            diskInv[0] = a11 / det; diskInv[1] = -a10 / det; diskInv[2] = -a01 / det; diskInv[3] = a00 / det;
          }
        }
        if (trn.codeKey) codeKey = trn.codeKey;
      }
      gl.uniform1f(uLoc(res.cpProg, "uTransit"), trnP);
      gl.uniform1f(uLoc(res.cpProg, "uTransitFast"), trnOn && trn.fast ? 1.0 : 0.0);
      gl.uniform1f(uLoc(res.cpProg, "uLunaMineral"), this.lunaMineralEgg ? 1.0 : 0.0);
      const cc = this._compileCenter || [0.5, 0.5];
      gl.uniform2f(uLoc(res.cpProg, "uCompileCenter"), cc[0], cc[1]);
      gl.uniform1i(uLoc(res.cpProg, "uColorMode"), trnMode);
      gl.uniform2f(uLoc(res.cpProg, "uRippleOrigin"), r1x, r1y);
      gl.uniform2f(uLoc(res.cpProg, "uRippleOrigin2"), r2x, r2y);
      gl.uniform4f(uLoc(res.cpProg, "uGeo"), gAx, gAy, gR, 0.0);
      gl.uniform4f(uLoc(res.cpProg, "uGeo2"), glx, gly, 0.0, 0.0);
      gl.uniformMatrix2fv(uLoc(res.cpProg, "uDiskInv"), false, diskInv);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this._getCodeTexture(codeKey));
      gl.uniform1i(uLoc(res.cpProg, "uCodeTex"), 2);
      drawQuad(res.cpProg, null);
      // The scene and bloom textures remain intact until the next scene change.
      if (this.motionHeld) this._heldCloud=cloud;
      if (this._rainbowMix>0) this._drawTaskLight(cloud);

      return true;
    }

    // 2.8 隙光四拍转场：目标天体/形态 → uColorMode(0..7) 与源码纹理键
    _transitModeFor(body, style) {
      if (body === "luna") return 0;
      if (body === "terra") return 1;
      if (body === "sun") return 2;
      if (body === "omni") return 7;
      if (body === "astra") {
        if (style === "cluster") return 4;
        if (style === "rainbow") return 5;
        if (style === "crown") return 6;
        return 3;
      }
      return 3;
    }

    getTransitInfo() {
      const t = this._transit;
      return t && t.active ? { p: t.p, mode: t.mode, body: t.body, style: t.style, departing: t.departing, fast: !!t.fast } : null;
    }

    // Keep the model selection synchronous. Only the renderer follows the old
    // body during departure, so input and host events never wait for the effect.
    orbitTo(tint,label,animate=true) {
      const source=this._display;
      const body=this.activeBody,style=this.astraStyle;
      this._tint=tint;
      if(!animate || !source || !this._gl || document.hidden || this.reducedMotion ||
          this.cinemaActive || !this.visualTuning.motionSpeed || this._frozen!=null){
        this._orbit=null;this._flight=null;this._transit=null;return;
      }
      const current=this._orbit;
      if(current?.body===body && current.style===style)return;
      const sameBody=body===source.body && (!current || current.body===body);
      const now=performance.now();
      const fast=!current && (now - this._lastTransitAt) < 4200;
      this._lastTransitAt=now;
      const duration=fast ? TRANSIT_FAST_MS : (sameBody ? TRANSIT_SAME_MS : TRANSIT_MS);
      const p=current?.p??0;
      // 黑白代码态（p < 0.65）中途连切：平滑改换目标并重新激发水波涟漪
      const phase=(current && p<0.65) ? (current.fast ? 0.20 : 0.34) : 0.0;
      const useFast=current ? !!current.fast : fast;
      if(body==="astra" && style==="crown")this.crownMix=1;
      const key=body==="omni"?"astra-omni":body==="astra" && style==="cluster"?"astra-cluster":body;
      const cached=this._bodyClouds[key+"@"+this.quality];
      let prep=null;
      if(!cached){
        if(this._prewarmGen && this._prewarmKey===key && this._prewarmQuality===this.quality){
          prep=this._prewarmGen;
          this._prewarmGen=null;this._prewarmKey=null;
        } else {
          prep=this._buildBodyCloud(key);
        }
      }
      const mode=this._transitModeFor(body,style);
      const codeKey=body==="omni"?"omni":(body==="astra"?"astra":body);
      this._orbit={source,body,style,tint,label,duration,started:now-phase*duration,
        changed:now+duration*(0.50-phase),p:phase,quality:this.quality,fadeMs:duration*0.20,
        preparation:prep,fast:useFast};
      this._transit={p:phase,active:true,body,style,mode,codeKey,origin:this._transitOrigin(body,style,0),origin2:this._transitOrigin2(body),departing:phase<0.48,fast:useFast};
      this.wake();
    }

    _transitOrigin(body,style,h){
      if(body==="omni")return [0.72,0.28];
      if(body==="astra"&&style==="crown")return [0.5,Math.max(0.218,Math.min(114/Math.max(h,1),0.29))];
      if(body==="astra")return [0.6,0.48];
      return [0.62,0.44];
    }

    _transitOrigin2(body){
      return body==="omni" ? [0.35,0.62] : [-1,-1];
    }

    _orbitalFrame(now,w,h) {
      const hook=this._transitHook;
      if(hook){
        // ?transit=<p>&from=<bodyA> 定格钩子：把转场进度钉死在 p
        const p=clamp(hook.p,0,1);
        const body=this.activeBody, style=this.astraStyle;
        const fromId=(hook.from && CELESTIAL_PROFILES[hook.from]) ? hook.from : body;
        const fprof=CELESTIAL_PROFILES[fromId];
        const source={body:fromId,style:"m31",arc:0,bg:fprof.bgRGB,night:0,tint:[0.6,0.8,1.0],time:0,flare:0};
        const tint=this._tint||[0.6,0.8,1.0];
        this._orbit={source,body,style,tint,label:null,duration:TRANSIT_MS,started:now-p*TRANSIT_MS,
          changed:now+(0.5-p)*TRANSIT_MS,p,quality:this.quality,fadeMs:TRANSIT_MS*0.20,preparation:null,frozenP:p};
      } else {
        const tr=this._orbit;
        if(tr && (document.hidden || this.cinemaActive || !this.visualTuning.motionSpeed ||
            this.reducedMotion || now-tr.started>Math.max(1500,tr.duration))) this._orbit=null;
      }
      const move=this._orbit;
      if(move?.preparation){
        if(move.quality!==this.quality)move.preparation=null;
        else {
          const deadline=performance.now()+5;
          do {
            if(move.preparation.next().done){move.preparation=null;break;}
          } while(performance.now()<deadline);
          if(move.preparation)move.started=Math.max(move.started,now-move.duration*.372);
        }
      }
      const p=move ? (move.frozenP!==undefined ? move.frozenP : clamp((now-move.started)/move.duration,0,1)) : 1;
      if(move)move.p=p;
      const from=move?.source;
      const departing=p<(move?.fast ? 0.42 : 0.48);
      const body=departing?from.body:this.activeBody;
      const style=departing?from.style:this.astraStyle;
      const target=CELESTIAL_PROFILES[this.activeBody];
      const crown=body==="astra" && style==="crown";
      const arc=departing?from.arc:this.crownMix;
      // A crown is its own form. Do not reveal the M31 cloud beneath it.
      const envelope=crown && !departing && move ? 1:arc;
      const base=target.bgRGB;
      let bg=base,night=this.crownMix,tint=this._tint||[.6,.8,1.];
      if(move){
        let f=clamp((now-move.changed)/Math.max(1,move.fadeMs),0,1);
        f=f*f*(3-2*f);
        bg=base.map((rgb,i)=>rgb.map((v,j)=>lerp(from.bg[i][j],v,f)));
        night=lerp(from.night,this.crownMix,f);
        tint=tint.map((v,i)=>lerp(from.tint[i],v,f));
      }
      this._display={body,style,arc:envelope,bg,night,tint,
        time:departing?from.time:this.crownTime,flare:departing?from.flare:this.crownFlare};
      if(!move){this._flight=null;this._transit=null;return;}
      this._flight=null;
      const tBody=this.activeBody, tStyle=this.astraStyle;
      const mode=this._transitModeFor(tBody,tStyle);
      const codeKey=tBody==="omni"?"omni":(tBody==="astra"?"astra":tBody);
      this._transit={p,active:p>0&&p<1,body:tBody,style:tStyle,mode,codeKey,
        origin:this._transitOrigin(tBody,tStyle,h),origin2:this._transitOrigin2(tBody),departing,fast:!!move?.fast};
      if(p>=1){this._transit=null;this._orbit=null;}
    }

    _orbitalLabel(ctx,w,h,now){
      const tr=this._orbit;
      if(!tr || !tr.label || w<620 || h<360)return;
      const age=now-tr.started;
      const a=clamp((age-tr.duration*.54)/300,0,1)*clamp((tr.duration*.96-age)/380,0,1);
      if(!a)return;
      const [index,name,kind,meta]=tr.label;
      const anchor=tr.body==="omni"?.72:tr.style==="crown" && tr.body==="astra"?.50:.60;
      const x=Math.min(w-158,w*anchor+Math.min(w,h)*.255);
      const y=Math.max(80,h*(tr.body==="omni"?.19:.29));
      ctx.save();ctx.translate(x,y+5*(1-a));ctx.globalAlpha=.83*a;
      ctx.textAlign="left";ctx.textBaseline="middle";
      ctx.font='10px "JetBrains Mono",monospace';
      ctx.fillStyle="#b6cddd";ctx.fillText(index+"  /  05",0,-20);
      ctx.strokeStyle="rgba(205,230,255,.61)";ctx.lineWidth=.8;
      ctx.beginPath();ctx.moveTo(-8,-20);ctx.lineTo(-8-26*a,-20);ctx.lineTo(-8-47*a,-20+22*a);ctx.stroke();
      ctx.fillStyle="#eff7ff";ctx.font='500 15px Inter,sans-serif';ctx.fillText(name,0,2);
      ctx.font='11px Inter,sans-serif';ctx.fillText(kind,0,21);
      ctx.font='10px "JetBrains Mono",monospace';ctx.fillStyle="#bad8f4";ctx.fillText(meta,0,41);
      ctx.restore();
    }

    renderFrame(nowMs) {
      if(this.motionHeld && this._heldCloud && this._glRes?.fbos && !this._glLost) {
        // Reuse scene and bloom directly; the opaque default framebuffer cannot
        // be copied into an RGBA texture on all WebGL2 implementations.
        const gl=this._gl, res=this._glRes;
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);
        gl.useProgram(res.cpProg);
        gl.bindBuffer(gl.ARRAY_BUFFER,res.quadBuf);
        const loc=gl.getAttribLocation(res.cpProg,"aQuad");
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
        this._drawTaskLight(this._heldCloud);
        return;
      }
      this._heldCloud=null;
      const ctx = this.ctx;
      const w = this.width, h = this.height;
      const t = this._frozen ?? this._simTime;
      this._orbitalFrame(nowMs,w,h);
      const view=this._display,flight=this._flight;
      const profile = CELESTIAL_PROFILES[view.body] || CELESTIAL_PROFILES.astra;

      this.focusPull += (this.focusPullTarget - this.focusPull) * 0.12 * (1-this._rainbowMix);
      ctx.clearRect(0, 0, w, h);

      const ax = (this.atlasMode ? w * 0.5 : (profile.mode === "cluster" ? w * 0.60 : w * 0.62));
      const ay = (this.atlasMode ? h * 0.5 : (profile.mode === "cluster" ? h * 0.48 : h * 0.44));
      const px = (this.pointer.x - 0.5) * 24, py = (this.pointer.y - 0.5) * 24;
      const anchorX = ax + (this.reducedMotion ? 0 : px * -0.45);
      const anchorY = ay + (this.reducedMotion ? 0 : py * -0.45);
      const baseR = this.atlasMode
        ? Math.min(w, h) * (profile.mode === "cluster" ? 0.28 : 0.22) * clamp(this.zoom, 0.65, 1.8)
        : Math.min(w, h) * (profile.mode === "cluster" ? 0.23 : 0.145);
      const radius = baseR * (1 + this.focusPull * 0.035);

      const cloudKey = profile.id === "omni" ? "astra-omni" : (profile.id === "astra" && view.style === "cluster" ? "astra-cluster" : profile.id);
      const cloud = this._getBodyCloud(cloudKey);
      this._renderedParticles = view.arc === 1 ? Math.min(cloud.count,62000) : cloud.count;
      const spin = this.reducedMotion ? 0.3 : (this.spinPhase * (profile.spinSpeed / 0.1));
      const lunaSpin = this.reducedMotion ? 0.0 : (t * TAU / LUNA_SPIN_PERIOD);
      // 2.0R 正立坐标系：自西向东正转 => uYaw 随时间递减（正面粒子从左向右移）
      let yawB;
      if (profile.id === "terra") yawB = (this.atlasMode ? this.yaw : 1.75) - spin;
      else if (profile.id === "luna") yawB = (this.atlasMode ? this.yaw : 0.0) - lunaSpin;
      else if (profile.id === "sun") yawB = (this.atlasMode ? this.yaw : 0.0);
      else yawB = (this.atlasMode ? this.yaw : 0.35) + spin;
      const pitchB = (this.atlasMode ? this.pitch : profile.axialTilt);

      if (!this._gl) {
        // 2D Canvas 自动降级兜底
        const stops = profile.bgStops || ["#17143a", "#0c0d1f", "#05060c"];
        const bg = ctx.createRadialGradient(ax, ay, 0, ax, ay, Math.max(w, h) * 0.95);
        bg.addColorStop(0, stops[0]); bg.addColorStop(0.45, stops[1]); bg.addColorStop(1, stops[2]);
        ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      }

      // 叠加精细背景星野
      const driftYaw = this.atlasMode ? this.yaw : this.yaw + (this.reducedMotion ? 0 : t * 0.010);
      const cosY = Math.cos(driftYaw), sinY = Math.sin(driftYaw);
      const cosP = Math.cos(this.pitch), sinP = Math.sin(this.pitch);
      const starFov = Math.min(w, h) * 0.92 * this.zoom;
      const starBins = [[], [], [], []];
      for (let i = 0; i < this._bgStars.length; i++) {
        const s = this._bgStars[i];
        const x1 = s.x * cosY - s.z * sinY, z1 = s.z * cosY + s.x * sinY;
        const y2 = s.y * cosP - z1 * sinP, z2 = z1 * cosP + s.y * sinP + 1.5;
        if (z2 <= 0.2) continue;
        const par = s.depth * 0.30;
        const sx = w * 0.5 + (x1 / z2) * starFov + px * par;
        const sy = h * 0.5 + (y2 / z2) * starFov + py * par;
        if (sx < -10 || sx > w + 10 || sy < -10 || sy > h + 10) continue;
        const tw = this.reducedMotion ? 0.9 : 0.78 + 0.22 * Math.sin(t * 1.4 + s.phase);
        const alpha = clamp((1.0 / z2) * s.mag * tw * 0.58, 0.04, 0.82);
        const sz = clamp((s.mag / z2) * 1.25, 0.42, 1.65);
        const bi = alpha < 0.22 ? 0 : (alpha < 0.42 ? 1 : (alpha < 0.62 ? 2 : 3));
        starBins[bi].push(sx - sz * 0.5, sy - sz * 0.5, sz);
      }
      const starColors = ["rgba(218,230,255,0.16)", "rgba(226,236,255,0.34)", "rgba(238,244,255,0.54)", "rgba(255,250,240,0.78)"];
      for (let bi = 0; bi < 4; bi++) {
        const arr = starBins[bi];
        if (!arr.length) continue;
        ctx.fillStyle = starColors[bi];
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 3) {
          ctx.rect(arr[i], arr[i + 1], arr[i + 2], arr[i + 2]);
        }
        ctx.fill();
      }

      ctx.save();
      if(flight){
        ctx.globalAlpha=clamp((flight.local-.42)/.58,0,1);
        if(profile.id==="omni"){
          const k=1+.31*(1-flight.local)**2;
          ctx.translate(w*.35,h*.62);ctx.scale(k,k);ctx.translate(-w*.35,-h*.62);
        }
      }
      if (profile.id === "omni") {
        this._renderOmniHUD(ctx, w, h, t, px, py);
      } else if (profile.id === "terra") {
        this._drawSatellite(ctx, anchorX, anchorY, radius, t, false);
      }

      this._renderFormulaCascade(ctx, w, h, t);

      if (this.opticsEnabled && !this.atlasMode && w > 820 && view.arc < .35) {
        const insc = BODY_INSCRIPTIONS[profile.id] || BODY_INSCRIPTIONS.astra;
        if (profile.id !== "omni") {
          // 独立天体：中 / 英 / 拉丁三语极淡环绕天体
          ctx.save();
          ctx.font = '10px "JetBrains Mono", "Inter", sans-serif';
          ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
          ctx.textAlign = "center";
          const prim = insc.primary;
          for (let i = 0; i < prim.length; i++) {
            const ang = -0.62 + i * 0.62 + Math.sin(t * 0.08 + i) * 0.02;
            const dist = radius * (1.52 + (i % 2) * 0.18);
            const fx = anchorX + Math.cos(ang) * dist + px * 0.18;
            const fy = anchorY + Math.sin(ang) * dist + py * 0.18;
            ctx.save();
            ctx.translate(fx, fy);
            ctx.rotate(ang + Math.PI * 0.5);
            ctx.fillText(prim[i], 0, 0);
            ctx.restore();
          }
          // 其他语种更小字号弥散在深空远处留白
          ctx.font = '8.5px "Inter", sans-serif';
          ctx.fillStyle = "rgba(255, 255, 255, 0.085)";
          ctx.textAlign = "left";
          const diff = insc.diffuse;
          const diffAnchors = [[0.08, 0.20], [0.84, 0.78], [0.12, 0.78], [0.82, 0.22]];
          for (let i = 0; i < diff.length; i++) {
            const da = diffAnchors[i % diffAnchors.length];
            const dx = w * da[0] + Math.sin(t * 0.06 + i * 2.1) * 14 + px * 0.08;
            const dy = h * da[1] + Math.cos(t * 0.05 + i * 1.7) * 10 + py * 0.08;
            ctx.fillText(diff[i], dx, dy);
          }

          ctx.restore();
        }

        ctx.save();
        const rx = w - 26, y0 = h * 0.16, y1 = h * 0.84;
        ctx.strokeStyle = "rgba(255,255,255,0.08)";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(rx, y0); ctx.lineTo(rx, y1); ctx.stroke();
        for (let k = 0; k <= 4; k++) {
          const ty = lerp(y0, y1, k / 4);
          ctx.beginPath(); ctx.moveTo(rx - 4, ty); ctx.lineTo(rx, ty); ctx.stroke();
        }
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = "right";
        ctx.fillText(profile.distLabel || "", rx - 8, y0 + 3);
        ctx.restore();
      }
      ctx.restore();
      this._renderCompileLine(ctx,w,h,anchorX,anchorY,radius);
      this._orbitalLabel(ctx,w,h,nowMs);
      // The one full-viewport WebGL2 composite is the final visible output.
      this._renderWebGL(cloud, profile, w, h, anchorX, anchorY, radius, yawB, pitchB, spin, t);
    }

    renderMiniCardPreview(canvasEl, bodyKey) {
      const ctx = canvasEl.getContext("2d");
      const size = canvasEl.width, c = size / 2, r = size * 0.38;
      ctx.clearRect(0, 0, size, size);
      const profile = CELESTIAL_PROFILES[bodyKey] || CELESTIAL_PROFILES.astra;
      const cloud = this._getBodyCloud(bodyKey);
      const step = Math.max(1, Math.floor(cloud.count / 900));
      for (let i = 0; i < cloud.count; i += step) {
        const z = cloud.pz[i];
        if (z < -0.1 && profile.mode !== "cluster") continue;
        if (profile.mode === "cluster" && cloud.player[i] === 1) continue;
        const persp = 3.2 / (3.2 - z);
        const sx = c + cloud.px[i] * r * persp * 0.85, sy = c + cloud.py[i] * r * persp * 0.85;
        ctx.globalAlpha = clamp(cloud.pa[i] * 0.95, 0.20, 0.95);
        ctx.fillStyle = "rgb(" + cloud.pr[i] + "," + cloud.pg[i] + "," + cloud.pb[i] + ")";
        ctx.fillRect(sx, sy, 1, 1);
      }
      ctx.globalAlpha = 1;
    }

    setBlackHole(x, y, expansion, rippleRadius, pulse, time) {
      const w = Math.max(1, this.width), h = Math.max(1, this.height);
      this.blackHole.set([x / w, y / h, clamp(expansion, 0, 1), Math.max(0, rippleRadius) / h]);
      this.blackHolePulse = pulse;
      this.blackHoleTime = time;
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    clearBlackHole() {
      this.blackHole.fill(0);
      this.blackHolePulse = 0;
      this.blackHoleTime = 0;
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    triggerOpticalRipple() {}
    setFocusPull(on) { this.focusPullTarget = on ? 1 : 0; }

    setVisualTuning(opts) {
      if (!opts) return;
      const prevDpr = this.visualTuning.dprScale;
      if (opts.bloom !== undefined) this.visualTuning.bloom = clamp(Number(opts.bloom) || 1.0, 0.2, 2.2);
      if (opts.motionSpeed !== undefined) this.visualTuning.motionSpeed = clamp(Number(opts.motionSpeed), 0.0, 2.5);
      if (opts.pointScale !== undefined) this.visualTuning.pointScale = clamp(Number(opts.pointScale) || 1.0, 0.6, 1.6);
      if (opts.dprScale !== undefined) this.visualTuning.dprScale = clamp(Number(opts.dprScale) || 1.0, 0.75, 1.5);
      if (Math.abs(prevDpr - this.visualTuning.dprScale) > 0.001) this.resize();
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setBlackHoleParams(opts) {
      if (!opts) return;
      if (opts.scale !== undefined) this.bhParams.scale = clamp(Number(opts.scale) || 1.0, 0.5, 2.2);
      if (opts.lensing !== undefined) this.bhParams.lensing = clamp(Number(opts.lensing) || 1.0, 0.3, 2.5);
      if (opts.diskGlow !== undefined) this.bhParams.diskGlow = clamp(Number(opts.diskGlow) || 1.0, 0.2, 2.5);
      if (Number.isFinite(Number(opts.driftSpeed))) this.bhParams.driftSpeed = clamp(Number(opts.driftSpeed), 0.0, 2.5);
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setQuality(q) {
      if (!QUALITY_PRESETS[q]) return;
      if (this.quality !== q) {
        for (const k of Object.keys(this._bodyClouds)) {
          if (!k.endsWith("@" + q)) {
            this._disposeCloud(this._bodyClouds[k]);
            delete this._bodyClouds[k];
          }
        }
      }
      this.quality = q;
      this._prewarmDone = false;
      this._prewarmGen = null;
      this._prewarmKey = null;
      this.wake();
      this._buildBgStars();
      this.resize();
      this.kickPrewarm(400);
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setCelestialBody(b) {
      if (!CELESTIAL_PROFILES[b]) return;
      const changed = b !== this.activeBody;
      this.activeBody = b;
      if (changed) this.syncCrown();
      if (changed && !this._lunaMineralForced) {
        this.lunaMineralEgg = (b === "luna") ? (Math.random() < 0.15) : false;
      }
      if (changed && b === "terra" && !this.satelliteCount) this._rebuildSatellites();
      this.wake();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setAtlasMode(on) {
      this.atlasMode = !!on;
      this.wake();
      this.canvas.classList.toggle("atlas-interactive", this.atlasMode);
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    resize() {
      this._heldCloud=null;
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.high;
      const dpr = Math.min(global.devicePixelRatio || 1, preset.dprCap * (this.visualTuning ? this.visualTuning.dprScale : 1.0));
      this.dpr = dpr;
      this.width = global.innerWidth;
      this.height = global.innerHeight;
      this._detailCanvas.width = Math.floor(this.width * dpr);
      this._detailCanvas.height = Math.floor(this.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const pScale = Math.min(dpr, 1.85);
      const pw = Math.max(1, Math.floor(this.width * pScale));
      const ph = Math.max(1, Math.floor(this.height * pScale));
      this._glCanvas.width = pw;
      this._glCanvas.height = ph;

      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    _cancelPrewarm() {
      if (this._prewarmTimer != null) { clearTimeout(this._prewarmTimer); this._prewarmTimer = null; }
      if (this._prewarmIdleId != null && global.cancelIdleCallback) {
        global.cancelIdleCallback(this._prewarmIdleId);
        this._prewarmIdleId = null;
      }
    }

    kickPrewarm(delayMs = 300) {
      if (!this._running || this._frozen !== null || this._prewarmDone) return;
      if (this._prewarmTimer != null || this._prewarmIdleId != null) return;
      this._prewarmTimer = setTimeout(() => {
        this._prewarmTimer = null;
        if (!this._running || this._frozen !== null || this._prewarmDone) return;
        if (global.requestIdleCallback) {
          this._prewarmIdleId = global.requestIdleCallback(() => {
            this._prewarmIdleId = null;
            this._stepPrewarm();
          }, { timeout: 120 });
        } else {
          this._stepPrewarm();
        }
      }, delayMs);
    }

    _stepPrewarm() {
      if (!this._running || this._frozen !== null || this._prewarmDone) return;
      if (document.hidden || this.cinemaActive || this._orbit || (this._transit && this._transit.active)) {
        this.kickPrewarm(180);
        return;
      }
      const deadline = performance.now() + 3.5;
      if (this._gl && this._glRes) {
        const texKeys = ["luna", "terra", "sun", "astra", "omni"];
        const res = this._glRes;
        for (let i = 0; i < texKeys.length; i++) {
          if (!res.codeTex || !res.codeTex[texKeys[i]]) {
            this._getCodeTexture(texKeys[i]);
            this.kickPrewarm(24);
            return;
          }
        }
      }
      for (let m = 0; m < 8; m++) {
        const qTarget = ({ low: 1800, medium: 2400, high: 3200, ultra: 4000 })[this.quality] || 3200;
        if (!this._compileGlyphCache[m + "@" + qTarget]) {
          this._getCompileGlyphs(m);
          this.kickPrewarm(24);
          return;
        }
      }
      const q = this.quality;
      const cloudKeys = ["astra", "luna", "terra", "sun", "astra-omni", "astra-cluster"];
      let targetKey = null;
      for (let i = 0; i < cloudKeys.length; i++) {
        if (!this._bodyClouds[cloudKeys[i] + "@" + q]) { targetKey = cloudKeys[i]; break; }
      }
      if (!targetKey) {
        this._prewarmDone = true;
        this._prewarmGen = null;
        this._prewarmKey = null;
        return;
      }
      if (!this._prewarmGen || this._prewarmKey !== targetKey || this._prewarmQuality !== q) {
        this._prewarmKey = targetKey;
        this._prewarmQuality = q;
        this._prewarmGen = this._buildBodyCloud(targetKey);
      }
      do {
        if (this._prewarmGen.next().done) {
          this._prewarmGen = null;
          this._prewarmKey = null;
          break;
        }
      } while (performance.now() < deadline);
      this.kickPrewarm(18);
    }

    _suspend() {
      if (this.rafId != null) cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this.sleeping = true;
      this.fps = this._fpsFrames = 0;
      this.onMotionChange?.();
    }

    wake(inputOnly=false) {
      if(this.cinemaActive) return;
      if(!inputOnly) this._heldCloud=null;
      this.lastActivityAt = performance.now();
      if (!this._running || document.hidden || !this.sleeping) return;
      this.sleeping = false;
      this._simLastAt = this._fpsAt = this._nextFrameAt = this.lastActivityAt;
      this._fpsFrames = 0;
      if (!this.reducedMotion) this.rafId = requestAnimationFrame(this._loop);
      else this.renderFrame(this.lastActivityAt);
      this.onMotionChange?.();
    }

    getTelemetry() {
      return {
        fps: document.hidden || this.sleeping ? 0 : this.fps,
        sleeping: document.hidden || this.sleeping,
        taskRunning: this.taskRunning, longTask: this.longTask, motionHeld: this.motionHeld,
        transition:this._transit?{destination:this._transit.body,progress:+this._transit.p.toFixed(3),mode:this._transit.mode,duration:this._orbit?.duration||TRANSIT_MS}:null,
        nebula: Number(this._rainbowMix.toFixed(3)),
        webgl: !!this._gl,
        particles: this._renderedParticles || 0,
        frames: this._frameCount || 0,
        frameMs: this._renderCostMs || 0,
        lastRenderedAt: this._lastRenderedAt || 0
      };
    }

    start() {
      if(this._running)return;
      this._running=true;
      this._frameCount=this._frameCount||0;
      this._fpsFrames=0;
      this.sleeping=true;
      this._onVisibility = () => document.hidden ? this._suspend() : this.wake();
      document.addEventListener("visibilitychange", this._onVisibility);
      this._loop=(now)=>{
        this.rafId=null;
        if(!this._running || this.sleeping)return;
        if(document.hidden || (!this.taskRunning && now-this.lastActivityAt>=this.idleTimeoutMs)){
          this._suspend();
          return;
        }
        const dt=Math.min(0.05,Math.max(0,(now-this._simLastAt)*0.001));
        this._simLastAt=now;
        const target=this.rainbowEgg && !this._orbit ? 1 : 0;
        this._rainbowMix+=(target-this._rainbowMix)*(1-Math.exp(-5.5*dt));
        if(Math.abs(target-this._rainbowMix)<.004) this._rainbowMix=target;
        if(this._rainbowMix>0 && this._frozen===null) this._taskTime+=dt;
        const held=this._rainbowMix===1;
        if (held!==this.motionHeld) {
          this.motionHeld=held;
          this.onMotionChange?.();
        }
        const simDt=dt*(1-this._rainbowMix);
        if(this._frozen===null) this.motionClock+=simDt*1000;
        if (this._frozen===null && this.crownMix > 0) {
          const speed = this.visualTuning.motionSpeed;
          this.crownTime += simDt*speed;
          this.crownFlare = Math.min(5,this.crownFlare+simDt);
          if (this.crownMix < 1) {
            const a = speed === 0 ? 1 : Math.min(1,this.crownTime/1.35);
            this.crownMix = Math.max(.001,a*a*(3-2*a));
          }
        }
        const approach=1-Math.exp(-3.7*simDt);
        this.pointer.x+=(this.pointer.tx-this.pointer.x)*approach;
        this.pointer.y+=(this.pointer.ty-this.pointer.y)*approach;
        if(this._frozen===null){
          const speed=this.visualTuning?.motionSpeed??1;
          this._simTime+=simDt*speed;
          this.spinPhase+=simDt*0.24*speed;
          if(this.astraStyle==="rainbow"&&(this.activeBody==="astra"||this.activeBody==="omni"))this._eggTime+=simDt*0.65;
        }
        const inTransit=!!(this._orbit || (this._transit && this._transit.active));
        if(inTransit) this.lastActivityAt=now;
        const interval=1000/60;
        if(inTransit || now+1.0>=this._nextFrameAt){
          if(inTransit) {
            this._nextFrameAt=now+interval;
          } else {
            this._nextFrameAt+=interval;
            if(this._nextFrameAt<now-interval)this._nextFrameAt=now+interval;
          }
          this.lastFrameAt=now;
          const begin=performance.now();
          this.renderFrame(now);
          this._renderCostMs=performance.now()-begin;
          this._lastRenderedAt=now;
          this._frameCount++;this._fpsFrames++;
          if(now-this._fpsAt>=1000){
            this.fps=Math.round(this._fpsFrames*1000/(now-this._fpsAt));
            this._fpsFrames=0;this._fpsAt=now;
          }
        }
        if(this._running && !this.sleeping)this.rafId=requestAnimationFrame(this._loop);
      };
      this.wake();
      this.kickPrewarm(500);
      if(this.reducedMotion && !document.hidden)this._frameCount++;
    }

    stop() {
      this._running=false;
      this._cancelPrewarm();
      if(this._onVisibility) document.removeEventListener("visibilitychange",this._onVisibility);
      this.onMotionChange=null;
      if(this.rafId!=null)cancelAnimationFrame(this.rafId);
      this.rafId=null;
      this._disposeWebGL();
    }

    selfTest() {
      const out = {};
      Object.keys(CELESTIAL_PROFILES).forEach((k) => {
        const t0 = performance.now();
        const cloud = this._getBodyCloud(k);
        const t1 = performance.now();
        out[k] = {
          ms: Math.round((t1 - t0) * 10) / 10,
          particles: cloud.count,
          webgl: !!this._gl,
          links: cloud.links.length
        };
      });
      return out;
    }
  }

  global.MirageAstrophysics = {
    version: "2.0.0",
    CELESTIAL_PROFILES: CELESTIAL_PROFILES,
    QUALITY_PRESETS: QUALITY_PRESETS,
    MirageAstrophysicsEngine: MirageAstrophysicsEngine
  };
})(window);