/* ==========================================================================
   Mirage v1.8.27 "Aperture" — WebGL HDR 点精灵与动态表面物理引擎
   --------------------------------------------------------------------------
   1. GPU WebGL 点精灵管线 (10万~20万粒子 <1ms 渲染，自动降级 2D)：
      - 亚像素圆形高斯羽化（gl_PointCoord），彻底消除 1px 方点锯齿。
      - 离屏多 Pass HDR Bloom（亮部提取 → 水平/垂直高斯模糊 → ACES Filmic 色调映射）。
   2. 动态表面物理（GPU Shader 实时演算）：
      - Sol:   实时 3D 噪声光球沸腾对流 + 临边昏暗 + 动态日冕流束与耀斑。
      - Terra: 晨昏线暖橙色大气瑞利散射带 + 海面 Blinn-Phong 镜面反光 + 独立云壳 + 3D 人造卫星。
      - Luna:  140 撞击坑多阶灰度微粒 + 地球反照冷蓝暗面。
      - Astra: 5 团块混合星云 + 景深散景羽化 + 胶片级 HDR 辉光。
   ========================================================================== */
(function (global) {
  "use strict";

  const TAU = Math.PI * 2;
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;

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


  // 72x36 等距圆柱真实世界海陆掩码（每行 72 字符，# 为陆地，. 为海洋，含极地冰盖）
  const EARTH_MASK_W = 72;
  const EARTH_MASK_H = 36;
  const EARTH_MASK = [
    "........................................................................",
    "....................##########..........................................",
    ".................#############..........................................",
    ".......#######..############......######.........##################.....",
    ".....##########################..######..##############################.",
    "....##########################...#####..###############################.",
    ".....########################....####..################################.",
    "......######################......######################################",
    ".......###################........#####################################.",
    "........################..........####################################..",
    ".........#############.............##################################...",
    "..........##########..............#################################.....",
    "............#######.................##############################......",
    ".............####...................############################........",
    "..............##....##..............##########################..........",
    ".................##..###.............########################...........",
    "..................#######.............######################............",
    "...................########............#########..###...................",
    "...................#########..........##########...##...................",
    "....................#########.........#########.........................",
    ".....................########..........########......##.................",
    ".....................#######...........#######......####................",
    "......................######............######.......##.....#####.......",
    "......................#####.............#####...............######......",
    ".......................####..............###................#######.....",
    ".......................###...................................#####......",
    ".......................##.....................................###.......",
    "........................................................................",
    "........................................................................",
    "........................................................................",
    "........................................................................",
    ".................####################################...................",
    "...........################################################.............",
    "......##########################################################........",
    "..##################################################################....",
    "########################################################################"
  ];

  function sampleEarthLand(x, y, z) {
    // 球面坐标转等距圆柱经纬度（x,y,z -> lon [-pi, pi], lat [-pi/2, pi/2]）
    const lon = Math.atan2(z, x);
    const lat = Math.asin(clamp(y, -1, 1));
    const u = ((lon / TAU) + 0.5) * EARTH_MASK_W;
    const v = (0.5 - lat / Math.PI) * (EARTH_MASK_H - 1);
    const x0 = ((Math.floor(u) % EARTH_MASK_W) + EARTH_MASK_W) % EARTH_MASK_W;
    const x1 = (x0 + 1) % EARTH_MASK_W;
    const y0 = clamp(Math.floor(v), 0, EARTH_MASK_H - 1);
    const y1 = clamp(y0 + 1, 0, EARTH_MASK_H - 1);
    const fx = u - Math.floor(u), fy = v - Math.floor(v);
    const c00 = EARTH_MASK[y0][x0] === "#" ? 1 : 0;
    const c10 = EARTH_MASK[y0][x1] === "#" ? 1 : 0;
    const c01 = EARTH_MASK[y1][x0] === "#" ? 1 : 0;
    const c11 = EARTH_MASK[y1][x1] === "#" ? 1 : 0;
    return lerp(lerp(c00, c10, fx), lerp(c01, c11, fx), fy);
  }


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
      axialTilt: 0.12,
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
      light: { x: -0.52, y: -0.46, z: 0.72 },
      dotColor: "#34d399",
      emissive: false,
      rimColor: [96, 215, 185],
      glowColor: "rgba(52, 211, 153, 0.16)",
      axialTilt: 0.38,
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
      axialTilt: 0.14,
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
    uniform float uEggTime;
    uniform vec3  uLight;
    uniform int   uMode; // 0=astra, 1=sun, 2=terra, 3=luna
    uniform vec2 uTaskNebula; // independent mix and time
    uniform vec4 uCrown; // envelope, orbital time, device scale, flare age
    uniform float uLayerPass; // 0=solid/gas pass, 1=dust/additive, 2=stars/aurora, 3=heroStars, -1=all

    out vec3  vCol;
    out float vAlpha;
    out float vSoft;
    out float vStarSpike;

    float hash31(vec3 p) {
      return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
    }

    // A partial, inclined ring. Deterministic seeds keep the filaments coherent
    // as stars orbit through the crest, without another particle buffer.
    float crownSeed(uint x) {
      x ^= x >> 16u; x *= 0x7feb352du;
      x ^= x >> 15u; x *= 0x846ca68bu;
      x ^= x >> 16u;
      return float(x) * (1.0 / 4294967296.0);
    }

    // The two clouds can have different vertex counts. Both converge onto
    // the same analytic, inclined path without copying a framebuffer.
    uniform vec4 uFlight; // elapsed fraction, local form, incoming, apex height
    uniform vec4 uRoute;  // normalized origin and destination
    uniform vec3 uTint;

    vec2 transitPoint(float q,float seed,float spread) {
      float arch=4.0*q*(1.0-q);
      float a=seed*6.2831853+q*4.0;
      vec2 bend=vec2(.155*sin(6.2831853*q),-uFlight.w*arch);
      vec2 ellipse=vec2(cos(a),.42*sin(a));
      return mix(uRoute.xy,uRoute.zw,q)*uRes+min(uRes.x,uRes.y)*(bend+ellipse*spread);
    }

    void migrate(vec2 pixel,float depth,float layer){
      if(uFlight.x<0.)return;
      float p=uFlight.x;
      float incoming=uFlight.z;
      float t=incoming>.5 ? clamp((p-.4)/.6,0.,1.) : clamp(1.-p/.4,0.,1.);
      uint id=uint(gl_VertexID)*3u;
      float seed=crownSeed(id+1u),s=crownSeed(id+2u);
      vec2 center=(incoming>.5?uRoute.zw:uRoute.xy)*uRes;
      vec2 offset=(pixel-center)/max(1.,uRadius);
      float lag=.2*seed;
      float turn=.3;
      if(incoming>.5){
        if(uMode==3)lag=.43*smoothstep(-1.1,1.1,offset.x); // lunar terminator
        else if(uMode==2)lag=layer>1.5?.02:(layer>.5?.36:.16+.10*seed);
        else if(uMode==1)lag=.32*min(1.,length(offset))+.16*step(.5,layer);
        else if(uFlight.y==3.)lag=gl_VertexID==0?0.:min(.52,abs(offset.x)*.21)+.065;
        else if(uFlight.y==1.)lag=.27*seed+.22*clamp(.5-depth*.5,0.,1.);
        else if(uFlight.y==2.){lag=.25+.17*sin(3.*offset.x+offset.y*2.);turn=.48;}
        else {lag=.39*min(1.,length(offset)*.65);turn=1.12;}
      }
      float reveal=smoothstep(lag,min(1.,lag+.47),t);
      float focus=smoothstep(lag,1.,t);
      float loose=1.-focus;
      float ang=loose*(incoming>.5?-1.:1.)*(turn+.29*seed);
      vec2 xy=mat2(cos(ang),sin(ang),-sin(ang),cos(ang))*(pixel-center);
      vec2 target=center+xy*(1.-.17*loose);
      float q=clamp((p-.08)*1.26+(seed-.5)*.26,0.,1.);
      vec2 trail=transitPoint(q,s,.025+.13*seed*seed);
      vec2 finalXY=mix(target,trail,loose*loose*.82);
      gl_Position.xy=(finalXY/uRes-.5)*vec2(2.,-2.);
      float weight=mix(.035,1.,focus);
      vAlpha*=reveal*weight;
      vCol=mix(vCol,uTint,.42*loose);
      gl_PointSize=mix(gl_PointSize,min(gl_PointSize,3.0*uCrown.z),loose);
      if(uFlight.y==1. && incoming>.5){
        gl_PointSize*=1.+loose*abs(depth)*1.9;
        vAlpha/=1.+loose*abs(depth)*2.4;
      }
    }

    void orbitalDust(){
      uint k=uint(gl_VertexID)*5u;
      float a=crownSeed(k),b=crownSeed(k+1u),c=crownSeed(k+2u),d=crownSeed(k+3u);
      float p=uFlight.x;
      float q=smoothstep(.04,.83,p+.32*(a-.5));
      float spread=(.007+.11*b*b)*(.66+.44*cos(6.28*q));
      vec2 xy=transitPoint(q,c,spread);
      gl_Position=vec4((xy/uRes-.5)*vec2(2.,-2.),0.,1.);
      gl_PointSize=(1.25+2.6*d*d)*uCrown.z;
      vStarSpike=0.;vSoft=.91;
      vCol=mix(uTint,vec3(.93,.96,1.),.65*d);
      vAlpha=(.04+.44*d*d*d)*smoothstep(.03,.34,p)*(1.-smoothstep(.44,.82,p));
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
      migrate(screen,0.,0.);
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
      if (uLayerPass == 6.0) { orbitalDust(); return; }
      if (uLayerPass == 4.0) { drawCrown(); return; }
      float layer = aMeta.z;
      if (uLayerPass >= 0.0 && abs(layer - uLayerPass) > 0.4) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        return;
      }

      vec3 p = aPos;
      // 云壳或太阳沸腾对流
      float auroraRipple = 1.0;
      if (uMode == 2 && layer > 0.5 && layer < 1.5) {
        float cc = cos(uCloudSpin), sc = sin(uCloudSpin);
        p.xz = vec2(p.x * cc - p.z * sc, p.z * cc + p.x * sc);
      } else if (uMode == 2 && layer > 1.5) {
        // 极光水纹涟漪波动
        float ang = atan(p.z, p.x);
        float w1 = sin(ang * 7.0 - uTime * 2.1 + p.y * 6.0);
        float w2 = cos(ang * 4.0 + uTime * 1.4);
        float wave = 0.5 * (w1 + w2);
        p.y += wave * 0.024;
        p.xz *= (1.0 + wave * 0.018);
        auroraRipple = clamp(0.42 + 0.68 * (0.5 + 0.5 * wave), 0.12, 1.15);
      } else if (uMode == 0) {
        // Astra M31：盘面局部坐标系差动旋转（内快外慢）+ 潮汐引力微扰（非规则漂移）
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

        float ry1 = gy * cxT - gz * sxT;
        float rz1 = gz * cxT + gy * sxT;
        p = vec3(gx * czT - ry1 * szT, ry1 * czT + gx * szT, rz1);
      } else if (uMode == 1) {
        // Sol 实时沸腾表面微扰与日冕脉动
        float boil = sin(p.x * 9.0 + uTime * 1.4) * cos(p.y * 9.0 - uTime * 1.1) * sin(p.z * 9.0 + uTime * 0.9);
        if (layer < 0.5) {
          p *= (1.0 + boil * 0.014);
        } else {
          float pulse = 1.0 + 0.06 * sin(uTime * 1.6 + dot(p, vec3(4.0, 5.0, 3.0)));
          p *= pulse;
        }
      }

      float cy = cos(uYaw), sy = sin(uYaw);
      float cp = cos(uPitch), sp = sin(uPitch);
      float x1 = p.x * cy - p.z * sy;
      float z1 = p.z * cy + p.x * sy;
      float y2 = p.y * cp - z1 * sp;
      float z2 = z1 * cp + p.y * sp;

      if (uMode != 0 && layer < 0.5 && z2 < -0.10) {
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
      vec2 ndc = (scr / uRes) * 2.0 - 1.0;
      ndc.y = -ndc.y;

      float depthZ = clamp((1.5 - z2) / 3.5, 0.0, 1.0);
      gl_Position = vec4(ndc, depthZ, 1.0);

      vec3 col = aCol;
      float alpha = aMeta.x * (1.0 - uFocus * 0.18) * auroraRipple;
      float ptSize = aMeta.y * persp * (1.0 + uFocus * 0.55) * max(0.5, uPointScale);
      vSoft = 1.0;
      vStarSpike = 0.0;

      if (uMode == 0) {
        // Astra M31 倾斜旋涡星系：分辨率自适应羽化 + 微分开普勒旋转
        float dprScale = clamp(min(uRes.x, uRes.y) / 760.0, 1.0, 2.2);
        float flag = aMeta.w;
        if (flag > 2.5) {
          vSoft = 1.65;
          vStarSpike = 1.0;
          ptSize *= dprScale * (1.0 + 0.06 * sin(uTime * 1.7 + aPos.x * 11.0));
        } else if (flag > 1.5) {
          vSoft = 0.80;
          ptSize *= clamp(dprScale * 0.85, 1.0, 1.65);
          alpha *= (0.86 + 0.14 * sin(uTime * 2.0 + aPos.x * 17.0 + aPos.z * 13.0));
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
        // Sol: 临边昏暗 + 动态沸腾色温
        if (layer < 0.5) {
          float limb = 0.50 + 0.65 * pow(clamp(z2, 0.0, 1.0), 0.72);
          float flare = 0.88 + 0.18 * sin(p.x * 8.0 + uTime * 1.5 + p.y * 6.0);
          col = vec3(
            min(1.35, col.r * limb * flare),
            min(1.25, col.g * limb * (0.76 + 0.26 * z2) * flare),
            min(1.15, col.b * limb * (0.42 + 0.68 * z2))
          );
          alpha = 0.96;
        } else {
          vSoft = 1.75;
        }
      } else if (uMode == 2 && layer < 1.5) {
        // Terra: 晨昏线暖橙散射 + 海面 Blinn-Phong 镜面反光 + 城市夜灯
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float flag = aMeta.w;
        if (flag > 1.5 && ndl < 0.08) {
          float nk = clamp((0.08 - ndl) * 3.5, 0.0, 1.0);
          col = vec3(1.1, 0.82, 0.50);
          alpha = 0.90 * nk;
        } else {
          float lit = max(0.0, ndl);
          float shade = 0.11 + lit * 0.96;
          col *= shade;
          float term = exp(-pow(ndl * 4.5, 2.0)) * (0.4 + 0.6 * (1.0 - clamp(z2, 0.0, 1.0)));
          col += vec3(0.95, 0.42, 0.14) * term * 0.26;
          if (flag > 0.5 && flag < 1.5 && lit > 0.02 && layer < 0.5) {
            vec3 H = normalize(uLight + vec3(0.0, 0.0, 1.0));
            float spec = pow(max(0.0, dot(N, H)), 42.0);
            col += vec3(0.75, 0.88, 1.0) * spec * 0.65;
          }
        }
      } else if (uMode == 3 && layer < 0.5) {
        // Luna: 平滑晨昏线 + 实体不透明地球反照暗面（无半透明断层）
        vec3 N = normalize(vec3(x1, y2, z2));
        float ndl = dot(N, uLight);
        float term = smoothstep(-0.08, 0.14, ndl);
        float lit = max(0.0, ndl);
        vec3 earthshine = mix(col * 0.14, vec3(0.16, 0.22, 0.34), 0.52);
        vec3 dayCol = col * (0.14 + lit * 0.96);
        col = mix(earthshine, dayCol, term);
        alpha = 1.0;
      }

      // Heating follows the displaced particles for all four celestial families.
      col = mix(col,vec3(1.65,0.88,0.28),bhHeat*0.30)+vec3(1.1,0.83,0.52)*bhHeat*0.38;
      alpha *= bhVisibility;
      ptSize *= 1.0+bhHeat*0.24;
      if (uMode != 0 && layer < 0.5) {
        vSoft = 3.8;
        ptSize = max(ptSize, 2.35);
      }
      gl_PointSize = clamp(ptSize, 1.1, uMode == 0 ? 48.0 : 7.5);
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
      vCol = col;
      vAlpha = alpha * (1.0 - uCrown.x);
      migrate(scr,z2,layer);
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
      if (vAlpha <= 0.003) discard;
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
      } else {
        float falloff = exp(-r2 * (2.2 / max(0.6, vSoft))) * (1.0 - r2);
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
      fragColor = vec4(aces(hdr * 1.08), 1.0);
    }
  `;

  /* ------------------------------ 引擎 ------------------------------ */

  class MirageAstrophysicsEngine {
    constructor(canvas, options) {
      this.canvas = canvas;
      // Only fine stars/annotations use a 2D source; the visible canvas is WebGL2.
      this._detailCanvas = document.createElement("canvas");
      this.ctx = this._detailCanvas.getContext("2d", { alpha: true });
      this.opts = options || {};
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
      this._frozen = this.opts.freezeTime !== undefined ? Number(this.opts.freezeTime) : null;

      this._bodyClouds = {};
      this._bgStars = [];
      this._glowSprite = this._makeGlowSprite(40);
      this._pCanvas = document.createElement("canvas");
      this._pCtx = this._pCanvas.getContext("2d");
      this._pImg = null;
      this._zBuf = null;

      this._glCanvas = canvas;
      this._gl = null;
      this._glLost = false;
      this._vbos = {};
      this._initWebGL();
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

    _initWebGL() {
      try {
        const gl = this._glCanvas.getContext("webgl2", { alpha: false, antialias: false, depth: true, preserveDrawingBuffer: false });
        if (!gl) {
          this._detailCanvas = this.canvas;
          this.ctx = this.canvas.getContext("2d", { alpha: true });
          this._glCanvas = document.createElement("canvas");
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

        const detailTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, detailTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        const quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        this._gl = gl;
        this._glRes = {
          pProg, bgProg, thProg, blProg, detailProg, detailTex, cpProg, quadBuf,
          fbos: null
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

      const makeFBO = (w, h, withDepth) => {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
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

      this._glRes.fbos = {
        pw, ph, bw, bh,
        scene: makeFBO(pw, ph, true),
        b0: makeFBO(bw, bh, false),
        b1: makeFBO(bw, bh, false)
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

      if (bodyKey === "astra") {
        const rand = createSeededRandom(31337);
        const hubs = [];
        const dScale = Math.sqrt(265000 / Math.max(120000, count));
        const coreWarm  = [[255, 226, 176], [255, 198, 138], [246, 168, 118], [255, 240, 210]];
        const armBlue   = [[124, 188, 255], [84, 152, 242], [168, 214, 255], [102, 170, 248]];
        const armRose   = [[240, 108, 168], [218, 82, 154], [246, 142, 184]];
        const outerInd  = [[90, 64, 186], [64, 46, 154], [48, 34, 126]];
        const dustDark  = [[5, 4, 12], [8, 6, 18]];

        const tiltX = 0.92, tiltZ = -0.34;
        const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
        const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
        const tiltPt = (gx, gy, gz) => {
          const y1 = gy * cx - gz * sx;
          const z1 = gz * cx + gy * sx;
          return {
            x: gx * cz - y1 * sz,
            y: y1 * cz + gx * sz,
            z: z1
          };
        };

        const coreCount = Math.floor(count * 0.22);
        const armCount  = Math.floor(count * 0.56);
        const dustCount = Math.floor(count * 0.12);
        const heroCount = 12;
        const starCount = count - coreCount - armCount - dustCount - heroCount;

        let idx = 0;
        // 1. 丝绒质感暖金银核球 (Layer 0)
        for (let k = 0; k < coreCount; k++) {
          if((k&511)===0)yield;
          const r = Math.pow(rand(), 1.55) * 0.44;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          const gx = Math.sin(ph) * Math.cos(th) * r * 1.16;
          const gy = Math.cos(ph) * r * 0.42;
          const gz = Math.sin(ph) * Math.sin(th) * r * 1.16;
          const p = tiltPt(gx, gy, gz);
          const col = coreWarm[Math.floor(rand() * coreWarm.length)];
          const fall = Math.exp(-r * 5.0);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp((0.0012 + fall * 0.0028) * dScale, 0.0007, 0.0044);
          psize[idx] = 12.0 + fall * 15.0;
          player[idx] = 0; pflag[idx] = 0;
          idx++;
        }

        // 2. 丝滑连续对数旋臂 + H-II 粉红电离结 (Layer 0)
        const armOffsets = [0, Math.PI, Math.PI * 0.48, Math.PI * 1.48];
        for (let k = 0; k < armCount; k++) {
          if((k&511)===0)yield;
          const armIdx = k % 4;
          const isPrimary = armIdx < 2;
          const r = 0.16 + Math.pow(rand(), 0.86) * (isPrimary ? 1.38 : 1.12);
          const wind = 2.58 * Math.log(1.0 + r * 3.5);
          const u1 = Math.max(1e-4, rand()), u2 = rand();
          const gauss = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(TAU * u2);
          const spreadAng = gauss * (0.20 + r * 0.13) * (isPrimary ? 1.0 : 1.38);
          const theta = armOffsets[armIdx] + wind + spreadAng;
          const gx = Math.cos(theta) * r;
          const gz = Math.sin(theta) * r;
          const gy = (rand() - 0.5) * (0.10 - r * 0.028);
          const n = fbm3(gx * 2.1 + 2.1, gy * 2.1, gz * 2.1 - 1.7, 3, 91);
          const p = tiltPt(gx, gy, gz);

          let col, baseA;
          if (r < 0.46) {
            col = rand() < 0.58 ? coreWarm[Math.floor(rand() * coreWarm.length)] : armRose[Math.floor(rand() * armRose.length)];
            baseA = 0.0020;
          } else if (n > 0.61 && isPrimary) {
            col = armRose[Math.floor(rand() * armRose.length)];
            baseA = 0.0024;
          } else if (r < 1.15) {
            col = armBlue[Math.floor(rand() * armBlue.length)];
            baseA = isPrimary ? 0.0021 : 0.0014;
          } else {
            col = outerInd[Math.floor(rand() * outerInd.length)];
            baseA = 0.0011;
          }
          const mask = Math.pow(clamp((n - 0.10) / 0.90, 0.16, 1.0), 1.25);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(baseA * mask * dScale, 0.0006, 0.0038);
          psize[idx] = 15.0 + rand() * 16.0 + n * 6.0;
          player[idx] = 0; pflag[idx] = 0;
          idx++;
        }

        // 3. 柔和臂间暗尘埃峡谷 (Layer 1)
        for (let k = 0; k < dustCount; k++) {
          if((k&511)===0)yield;
          const armIdx = k % 2;
          const r = 0.22 + Math.pow(rand(), 0.90) * 1.06;
          const wind = 2.58 * Math.log(1.0 + r * 3.5);
          const theta = armOffsets[armIdx] + wind - 0.34 + (rand() - 0.5) * 0.24;
          const gx = Math.cos(theta) * r;
          const gz = Math.sin(theta) * r;
          const gy = (rand() - 0.5) * 0.045;
          const nDust = fbm3(gx * 3.0, gy * 3.0, gz * 3.0, 3, 47);
          const p = tiltPt(gx, gy, gz);
          const col = dustDark[Math.floor(rand() * dustDark.length)];
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp((0.0045 + nDust * 0.0085) * dScale, 0.0028, 0.014);
          psize[idx] = 14.0 + rand() * 12.0;
          player[idx] = 1; pflag[idx] = 1;
          idx++;
        }

        // 4. 精炼针尖恒星群 (~10%)
        for (let k = 0; k < starCount; k++) {
          if((k&511)===0)yield;
          let gx, gy, gz;
          if (k < starCount * 0.55) {
            const armIdx = k % 4;
            const r = 0.14 + Math.pow(rand(), 0.95) * 1.40;
            const wind = 2.58 * Math.log(1.0 + r * 3.5);
            const theta = armOffsets[armIdx] + wind + (rand() - 0.5) * (0.36 + r * 0.28);
            gx = Math.cos(theta) * r;
            gz = Math.sin(theta) * r;
            gy = (rand() - 0.5) * 0.10;
          } else {
            const r = 0.25 + rand() * 1.50;
            const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
            gx = Math.sin(ph) * Math.cos(th) * r;
            gy = Math.cos(ph) * r * 0.54;
            gz = Math.sin(ph) * Math.sin(th) * r;
          }
          const p = tiltPt(gx, gy, gz);
          const br = Math.pow(rand(), 3.2);
          const temp = rand();
          const col = temp < 0.55 ? armBlue[Math.floor(rand() * armBlue.length)]
                    : (temp < 0.82 ? [255, 255, 255] : coreWarm[Math.floor(rand() * coreWarm.length)]);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(0.18 + br * 0.72, 0.14, 0.90);
          psize[idx] = 1.05 + br * 1.30;
          player[idx] = 2; pflag[idx] = 2;
          if (br > 0.84 && hubs.length < 30) hubs.push({ x: p.x, y: p.y, z: p.z });
          idx++;
        }

        // 5. 12 颗前景与核周十字衍射主星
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
        for (let k = 0; k < heroCount && idx < count; k++) {
          const h = heroCoords[k];
          px[idx] = h[0]; py[idx] = h[1]; pz[idx] = h[2];
          pr[idx] = h[3][0]; pg[idx] = h[3][1]; pb[idx] = h[3][2];
          pa[idx] = 0.92; psize[idx] = h[4];
          player[idx] = 3; pflag[idx] = 3;
          hubs.push({ x: h[0], y: h[1], z: h[2] });
          idx++;
        }
        for (let i = 0; i < hubs.length && links.length < 38; i++) {
          for (let j = i + 1; j < hubs.length && links.length < 38; j++) {
            if (Math.hypot(hubs[i].x - hubs[j].x, hubs[i].y - hubs[j].y, hubs[i].z - hubs[j].z) < 0.56) {
              links.push([hubs[i], hubs[j]]);
            }
          }
        }
      } else if (bodyKey === "astra-omni") {
        // 真实深空 HDR 紫蓝旋涡星系：明亮金白核球 + 宽幅自然破碎旋臂 + 瑰丽 H-II 星云结 + 极细暗尘埃缝
        const rand = createSeededRandom(31337);
        const hubs = [];
        const dScale = Math.sqrt(265000 / Math.max(120000, count));
        const coreWarm  = [[255, 240, 208], [255, 214, 158], [255, 248, 232]];
        const armViolet = [[167, 139, 250], [139, 92, 246], [192, 132, 252]];
        const armBlue   = [[96, 165, 250], [125, 211, 252], [147, 197, 253]];
        const armRose   = [[244, 114, 182], [232, 121, 249], [251, 113, 133]];
        const outerInd  = [[99, 102, 241], [79, 70, 229], [67, 56, 202]];
        const dustDark  = [[4, 3, 10], [6, 4, 14]];

        const tiltX = 0.96, tiltZ = -0.34;
        const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
        const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
        const tiltPt = (gx, gy, gz) => {
          const y1 = gy * cx - gz * sx;
          const z1 = gz * cx + gy * sx;
          return { x: gx * cz - y1 * sz, y: y1 * cz + gx * sz, z: z1 };
        };

        const coreCount = Math.floor(count * 0.22);
        const armCount  = Math.floor(count * 0.56);
        const dustCount = Math.floor(count * 0.07);
        const heroCount = 14;
        const starCount = count - coreCount - armCount - dustCount - heroCount;

        let idx = 0;
        // 1. 明亮暖金核球
        for (let k = 0; k < coreCount; k++) {
          if((k&511)===0)yield;
          const r = Math.pow(rand(), 1.8) * 0.44;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          const gx = Math.sin(ph) * Math.cos(th) * r * 1.15;
          const gy = Math.cos(ph) * r * 0.44;
          const gz = Math.sin(ph) * Math.sin(th) * r * 1.15;
          const p = tiltPt(gx, gy, gz);
          const col = coreWarm[Math.floor(rand() * coreWarm.length)];
          const fall = Math.exp(-r * 4.8);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp((0.0014 + fall * 0.0036) * dScale, 0.0008, 0.0052);
          psize[idx] = 12.0 + fall * 16.0;
          player[idx] = 0; pflag[idx] = 0;
          idx++;
        }

        // 2. 宽幅自然破碎旋臂 + 弥散紫蓝星云盘（非对称支臂 + fBm 团块调制，告别卡通细条与灰泥块）
        const armAngles = [0, Math.PI, Math.PI * 0.42, Math.PI * 1.28, Math.PI * 1.72];
        for (let k = 0; k < armCount; k++) {
          if((k&511)===0)yield;
          const armIdx = k % 5;
          const isMain = armIdx < 2;
          const r = 0.14 + Math.pow(rand(), 0.85) * (isMain ? 1.42 : 1.18);
          const wind = 2.65 * Math.log(1.0 + r * 3.3);
          const u1 = Math.max(1e-4, rand()), u2 = rand();
          const gauss = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(TAU * u2);
          // 宽幅高斯弥散 + 局部破碎分支，让旋臂自然融成一体
          const spread = gauss * (0.34 + r * 0.22) * (isMain ? 1.0 : 1.35);
          const theta = armAngles[armIdx] + wind + spread;
          const gx = Math.cos(theta) * r;
          const gz = Math.sin(theta) * r;
          const gy = (rand() - 0.5) * (0.09 * Math.exp(-r * 0.4) + 0.02);
          const turb = fbm3(gx * 2.4 + 1.9, gy * 2.4, gz * 2.4 - 1.5, 4, 91);
          const p = tiltPt(gx, gy, gz);

          let col, baseA;
          if (r < 0.40) {
            col = rand() < 0.55 ? coreWarm[Math.floor(rand() * coreWarm.length)] : armRose[Math.floor(rand() * armRose.length)];
            baseA = 0.0024;
          } else if (turb > 0.59 && r < 1.15) {
            col = armRose[Math.floor(rand() * armRose.length)];
            baseA = 0.0028;
          } else if (r < 1.05) {
            col = rand() < 0.52 ? armViolet[Math.floor(rand() * armViolet.length)] : armBlue[Math.floor(rand() * armBlue.length)];
            baseA = isMain ? 0.0024 : 0.0016;
          } else {
            col = outerInd[Math.floor(rand() * outerInd.length)];
            baseA = 0.0012;
          }
          const clump = Math.pow(clamp((turb - 0.08) / 0.92, 0.22, 1.0), 1.15);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(baseA * clump * dScale, 0.0007, 0.0042);
          psize[idx] = 14.0 + rand() * 15.0 + turb * 6.0;
          player[idx] = 0; pflag[idx] = 0;
          idx++;
        }

        // 3. 轻薄暗尘埃缝（仅在主臂内侧点缀，绝不糊灰核心）
        for (let k = 0; k < dustCount; k++) {
          if((k&511)===0)yield;
          const armIdx = k % 2;
          const r = 0.34 + Math.pow(rand(), 0.90) * 0.95;
          const wind = 2.65 * Math.log(1.0 + r * 3.3);
          const theta = armAngles[armIdx] + wind - 0.32 + (rand() - 0.5) * 0.22;
          const gx = Math.cos(theta) * r;
          const gz = Math.sin(theta) * r;
          const gy = (rand() - 0.5) * 0.035;
          const nDust = fbm3(gx * 3.2, gy * 3.2, gz * 3.2, 3, 47);
          const p = tiltPt(gx, gy, gz);
          const col = dustDark[Math.floor(rand() * dustDark.length)];
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp((0.0032 + nDust * 0.0055) * dScale, 0.0018, 0.009);
          psize[idx] = 11.0 + rand() * 9.0;
          player[idx] = 1; pflag[idx] = 1;
          idx++;
        }

        // 4. 璀璨针尖恒星盘
        for (let k = 0; k < starCount; k++) {
          if((k&511)===0)yield;
          let gx, gy, gz;
          if (k < starCount * 0.60) {
            const armIdx = k % 5;
            const r = 0.10 + Math.pow(rand(), 0.92) * 1.42;
            const wind = 2.65 * Math.log(1.0 + r * 3.3);
            const theta = armAngles[armIdx] + wind + (rand() - 0.5) * (0.48 + r * 0.32);
            gx = Math.cos(theta) * r; gz = Math.sin(theta) * r;
            gy = (rand() - 0.5) * 0.09;
          } else {
            const r = 0.22 + rand() * 1.50;
            const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
            gx = Math.sin(ph) * Math.cos(th) * r;
            gy = Math.cos(ph) * r * 0.50;
            gz = Math.sin(ph) * Math.sin(th) * r;
          }
          const p = tiltPt(gx, gy, gz);
          const br = Math.pow(rand(), 2.9);
          const temp = rand();
          const col = temp < 0.48 ? armBlue[Math.floor(rand() * armBlue.length)]
                    : (temp < 0.80 ? [255, 255, 255] : coreWarm[Math.floor(rand() * coreWarm.length)]);
          px[idx] = p.x; py[idx] = p.y; pz[idx] = p.z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(0.18 + br * 0.74, 0.14, 0.92);
          psize[idx] = 1.0 + br * 1.35;
          player[idx] = 2; pflag[idx] = 2;
          if (br > 0.84 && hubs.length < 30) hubs.push({ x: p.x, y: p.y, z: p.z });
          idx++;
        }

        // 5. 14 颗衍射主星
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
        for (let k = 0; k < heroCount && idx < count; k++) {
          const h = heroCoords[k];
          px[idx] = h[0]; py[idx] = h[1]; pz[idx] = h[2];
          pr[idx] = h[3][0]; pg[idx] = h[3][1]; pb[idx] = h[3][2];
          pa[idx] = 0.92; psize[idx] = h[4];
          player[idx] = 3; pflag[idx] = 3;
          hubs.push({ x: h[0], y: h[1], z: h[2] });
          idx++;
        }
        for (let i = 0; i < hubs.length && links.length < 38; i++) {
          for (let j = i + 1; j < hubs.length && links.length < 38; j++) {
            if (Math.hypot(hubs[i].x - hubs[j].x, hubs[i].y - hubs[j].y, hubs[i].z - hubs[j].z) < 0.56) {
              links.push([hubs[i], hubs[j]]);
            }
          }
        }
      } else if (bodyKey === "astra-cluster") {
        // Astra 经典球状星团 + 紫蓝弥散星云版（对应纯星团与 Omni 总览背景）
        const rand = createSeededRandom(51501);
        const coreCol = [[255, 246, 228], [224, 238, 255], [202, 224, 255]];
        const haloCol = [[148, 128, 255], [96, 165, 250], [192, 132, 252], [110, 92, 210]];
        const nebCount = Math.floor(count * 0.34);
        const heroCount = 16;
        const starCount = count - nebCount - heroCount;
        let idx = 0;
        for (let k = 0; k < nebCount; k++) {
          if((k&511)===0)yield;
          const r = Math.pow(rand(), 1.45) * 1.32;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          const x = Math.sin(ph) * Math.cos(th) * r;
          const y = Math.cos(ph) * r * 0.88;
          const z = Math.sin(ph) * Math.sin(th) * r;
          const col = r < 0.18 ? coreCol[Math.floor(rand() * coreCol.length)] : haloCol[Math.floor(rand() * haloCol.length)];
          const fall = Math.exp(-r * 3.2);
          px[idx] = x; py[idx] = y; pz[idx] = z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(0.00035 + fall * 0.00095, 0.00025, 0.0014);
          psize[idx] = 16.0 + fall * 22.0;
          player[idx] = 0; pflag[idx] = 0;
          idx++;
        }
        for (let k = 0; k < starCount; k++) {
          if((k&511)===0)yield;
          const r = Math.pow(rand(), 1.85) * 1.38;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          const x = Math.sin(ph) * Math.cos(th) * r;
          const y = Math.cos(ph) * r * 0.92;
          const z = Math.sin(ph) * Math.sin(th) * r;
          const br = Math.pow(rand(), 2.6);
          const col = br > 0.6 ? [240, 248, 255] : (rand() < 0.5 ? [186, 220, 255] : [233, 213, 255]);
          px[idx] = x; py[idx] = y; pz[idx] = z;
          pr[idx] = col[0]; pg[idx] = col[1]; pb[idx] = col[2];
          pa[idx] = clamp(0.18 + br * 0.76, 0.14, 0.92);
          psize[idx] = 1.0 + br * 1.45;
          player[idx] = 2; pflag[idx] = 2;
          idx++;
        }
        for (let k = 0; k < heroCount && idx < count; k++) {
          const r = Math.pow(rand(), 1.5) * 0.52;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          px[idx] = Math.sin(ph) * Math.cos(th) * r;
          py[idx] = Math.cos(ph) * r * 0.85;
          pz[idx] = Math.sin(ph) * Math.sin(th) * r;
          pr[idx] = 248; pg[idx] = 250; pb[idx] = 255;
          pa[idx] = 0.95; psize[idx] = 16 + rand() * 14;
          player[idx] = 3; pflag[idx] = 3;
          idx++;
        }
      } else if (bodyKey === "sun") {
        const rand = createSeededRandom(10101);
        const surfCount = Math.floor(count * 0.78);
        for (let i = 0; i < surfCount; i++) {
          if((i&511)===0)yield;
          const y = clamp(1 - (i / (surfCount - 1)) * 2 + (rand() - 0.5) * 0.012, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + (rand() - 0.5) * 0.025;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const gran = fbm3(x * 7.2, y * 7.2, z * 7.2, 4, 7);
          const spot = fbm3(x * 2.4 + 8, y * 2.4, z * 2.4, 3, 31);
          const hot = clamp(0.42 + gran * 0.68 - (spot < 0.33 ? (0.33 - spot) * 2.4 : 0), 0.14, 1);
          px[i] = x; py[i] = y; pz[i] = z;
          pr[i] = Math.round(lerp(225, 255, hot));
          pg[i] = Math.round(lerp(92, 244, hot));
          pb[i] = Math.round(lerp(18, 212, hot * hot));
          pa[i] = 1.0; psize[i] = 2.45; player[i] = 0;
        }
        for (let i = surfCount; i < count; i++) {
          if((i&511)===0)yield;
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          const sx = Math.sin(ph) * Math.cos(th), sy = Math.cos(ph), sz = Math.sin(ph) * Math.sin(th);
          const stream = fbm3(sx * 3.2, sy * 3.2, sz * 3.2, 3, 601);
          const r = 1.01 + Math.pow(rand(), 1.95) * (0.28 + stream * 0.75);
          px[i] = sx * r; py[i] = sy * r; pz[i] = sz * r;
          const k = clamp((r - 1.01) / 0.85, 0, 1);
          pr[i] = 255; pg[i] = Math.round(lerp(224, 128, k)); pb[i] = Math.round(lerp(156, 48, k));
          pa[i] = clamp(0.16 * (1 - k * 0.85), 0.02, 0.16);
          psize[i] = 2.1; player[i] = 1;
        }
      } else if (bodyKey === "terra") {
        const rand = createSeededRandom(20202);
        const surfCount = Math.floor(count * 0.68);
        const cloudCount = Math.floor(count * 0.22);
        const oceanRamp = [[0.0, 8, 24, 58], [0.50, 14, 52, 114], [0.80, 26, 98, 162], [0.95, 44, 158, 202], [1.0, 82, 202, 222]];
        const landRamp = [[0.0, 24, 78, 46], [0.35, 46, 120, 64], [0.65, 102, 148, 84], [0.85, 168, 148, 104], [1.0, 224, 232, 240]];
        for (let i = 0; i < surfCount; i++) {
          if((i&511)===0)yield;
          const y = clamp(1 - (i / (surfCount - 1)) * 2 + (rand() - 0.5) * 0.012, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + (rand() - 0.5) * 0.025;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const mask = sampleEarthLand(x, y, z);
          const ridge = fbm3(x * 7.8, y * 7.8, z * 7.8, 3, 9);
          const micro = fbm3(x * 16.0, y * 16.0, z * 16.0, 2, 41);
          const coast = mask + (ridge - 0.5) * 0.34 + (micro - 0.5) * 0.14;
          const lat = Math.abs(y);
          const isIce = lat > 0.87 + (ridge - 0.5) * 0.09;
          const isLand = !isIce && coast > 0.48;
          let rgb;
          if (isIce) {
            const ic = Math.round(226 + micro * 26);
            rgb = [ic, ic + 4, 250];
          } else if (isLand) {
            const alt = clamp((coast - 0.48) / 0.52, 0, 1);
            const desertBand = Math.exp(-Math.pow((lat - 0.36) / 0.16, 2)) * clamp((fbm3(x * 4.2 + 5, y * 4.2, z * 4.2, 3, 55) - 0.35) * 2.2, 0, 1);
            rgb = rgbRamp(landRamp, clamp(alt * 0.58 + desertBand * 0.46, 0, 1));
          } else {
            const shelf = clamp(coast / 0.48, 0, 1);
            rgb = rgbRamp(oceanRamp, shelf);
            pflag[i] = 1.0;
          }
          px[i] = x; py[i] = y; pz[i] = z;
          pr[i] = rgb[0]; pg[i] = rgb[1]; pb[i] = rgb[2];
          pa[i] = 1.0; psize[i] = 2.40;
          if (isLand && lat < 0.72 && fbm3(x * 10.5, y * 10.5, z * 10.5, 2, 313) > 0.53 && rand() > 0.32) {
            pcity[i] = 1; pflag[i] = 2.0;
          }
        }
        let cIdx = surfCount;
        for (let i = 0; i < cloudCount && cIdx < count; i++) {
          if((i&511)===0)yield;
          const y = clamp(1 - (i / Math.max(1, cloudCount - 1)) * 2 + (rand() - 0.5) * 0.015, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + 1.1 + (rand() - 0.5) * 0.03;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const wx = fbm3(x * 1.8, y * 1.8, z * 1.8, 2, 401) - 0.5;
          const cl = fbm3(x * 4.6 + wx, y * 4.6 + wx, z * 4.6, 4, 211);
          if (cl < 0.49) continue;
          const cs = Math.round(218 + (cl - 0.49) * 70);
          px[cIdx] = x * 1.032; py[cIdx] = y * 1.032; pz[cIdx] = z * 1.032;
          pr[cIdx] = cs; pg[cIdx] = cs + 4; pb[cIdx] = 252;
          pa[cIdx] = clamp((cl - 0.49) * 1.7, 0.14, 0.72);
          psize[cIdx] = 2.0; player[cIdx] = 1;
          cIdx++;
        }
        while (cIdx < count) {
          if((cIdx&511)===0)yield;
          const arc = (rand() - 0.5) * 1.75 + 2.35;
          const curtain = fbm3(Math.cos(arc) * 4.2, rand() * 1.5, Math.sin(arc) * 4.2, 2, 505);
          if (curtain < 0.48) {
            const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1), rr = 1.008 + rand() * 0.016;
            px[cIdx] = Math.sin(ph) * Math.cos(th) * rr;
            py[cIdx] = Math.cos(ph) * rr;
            pz[cIdx] = Math.sin(ph) * Math.sin(th) * rr;
            pr[cIdx] = 96; pg[cIdx] = 165; pb[cIdx] = 250;
            pa[cIdx] = 0.012; psize[cIdx] = 1.3; player[cIdx] = 2;
            cIdx++;
            continue;
          }
          const hRay = Math.pow(rand(), 1.6) * 0.065;
          const r = 1.012 + hRay;
          const y = (cIdx % 3 === 0 ? -1 : 1) * (0.82 + rand() * 0.11);
          const ringR = Math.sqrt(Math.max(0.01, r * r - y * y));
          px[cIdx] = Math.cos(arc) * ringR; py[cIdx] = y; pz[cIdx] = Math.sin(arc) * ringR;
          pr[cIdx] = 52; pg[cIdx] = 211; pb[cIdx] = 153;
          pa[cIdx] = (0.016 + (curtain - 0.48) * 0.08) * (1.0 - hRay / 0.07);
          psize[cIdx] = 1.35; player[cIdx] = 2;
          cIdx++;
        }
      } else {
        const rand = createSeededRandom(90210);
        const surfCount = count;
        const craters = [];
        for (let k = 0; k < 140; k++) {
          const th = rand() * TAU, ph = Math.acos(rand() * 2 - 1);
          craters.push({ x: Math.sin(ph) * Math.cos(th), y: Math.cos(ph), z: Math.sin(ph) * Math.sin(th), r: 0.035 + Math.pow(rand(), 3.2) * 0.19 });
        }
        for (let i = 0; i < surfCount; i++) {
          if((i&511)===0)yield;
          const y = clamp(1 - (i / (surfCount - 1)) * 2 + (rand() - 0.5) * 0.012, -1, 1);
          const rad = Math.sqrt(Math.max(0, 1 - y * y));
          const theta = GOLDEN_ANGLE * i + (rand() - 0.5) * 0.025;
          const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
          const base = fbm3(x * 3.6, y * 3.6, z * 3.6, 4, 17);
          const maria = fbm3(x * 1.55 + 3, y * 1.55, z * 1.55, 3, 29);
          const grit = fbm3(x * 14.0, y * 14.0, z * 14.0, 2, 73);
          let v = 0.62 + (base - 0.5) * 0.36 + (grit - 0.5) * 0.16;
          if (maria < 0.46) v *= 0.54 + maria * 0.42;
          for (let k = 0; k < craters.length; k++) {
            const c = craters[k], dist = Math.hypot(x - c.x, y - c.y, z - c.z);
            if (dist > c.r * 1.35) continue;
            const d = dist / c.r;
            if (d < 0.72) v *= 0.72 + d * 0.18;
            else if (d < 1.05) v *= 1.18;
          }
          const luma = Math.round(clamp(v, 0.18, 1.0) * 246);
          px[i] = x; py[i] = y; pz[i] = z;
          pr[i] = luma; pg[i] = Math.round(luma * 0.99); pb[i] = Math.round(luma * 0.96);
          pa[i] = 1.0; psize[i] = 2.40;
        }
      }

      // 构建交错 GPU VBO (10 floats/particle: xyz, rgb, alpha/size/layer/flag)
      let vbo = null;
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
        vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW);
      }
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

      const rec = { count, px, py, pz, pr, pg, pb, pa, player, pcity, heroes, links, vbo, ranges: okContig ? ranges : null };
      this._bodyClouds[cacheKey] = rec;
      return rec;
    }

    _rebuildSatellites(countOverride) {
      const target = countOverride !== undefined ? countOverride : this.satelliteCount;
      const count = target ? clamp(Math.round(target), 1, 25) : (1 + Math.floor(Math.random() * 5));
      const fleet = [];
      for (let i = 0; i < count; i++) {
        fleet.push({
          style: (i < 6 && count >= 6) ? i : Math.floor(Math.random() * 6),
          orbR: 1.20 + Math.random() * 0.58,
          tilt: (Math.random() - 0.5) * 1.65,
          incl: 0.24 + Math.random() * 0.42,
          speed: (0.18 + Math.random() * 0.28) * (Math.random() < 0.2 ? -1 : 1),
          phase: Math.random() * TAU,
          sizeMul: 0.72 + Math.random() * 0.46
        });
      }
      this._satFleet = fleet;
    }

    playCrown() {
      if (this.activeBody !== "astra" || this.astraStyle !== "crown") return;
      const still = this.reducedMotion || this.visualTuning.motionSpeed === 0;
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
      const cat = STEM_BANK[Math.floor(Math.random() * STEM_BANK.length)];
      const text = cat.items[Math.floor(Math.random() * cat.items.length)];
      let onLeft = Math.random() < 0.52;
      let ex = 0.08, ey = 0.18;
      for (let tries = 0; tries < 12; tries++) {
        onLeft = Math.random() < 0.52;
        ex = onLeft ? (0.06 + Math.random() * 0.16) : (0.62 + Math.random() * 0.18);
        ey = onLeft ? (0.14 + Math.random() * 0.26) : (0.58 + Math.random() * 0.24);
        const clash = this._omniGlyphs.some((g) => Math.abs(g.ey - ey) < 0.09 && Math.abs(g.ex - ex) < 0.26);
        if (!clash) break;
      }
      return {
        tag: cat.tag, color: cat.color, text: text, mode: 3,
        bornAt: t, life: 7.2 + Math.random() * 2.8,
        ex: ex, ey: ey, onLeft: onLeft,
        vy: (Math.random() - 0.5) * 0.008,
        tiltDir: Math.random() < 0.5 ? -1 : 1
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

    _bindParticles(cloud) {
      const gl=this._gl, res=this._glRes;
      gl.bindBuffer(gl.ARRAY_BUFFER, cloud.vbo);
      const stride = 40;
      const lPos = gl.getAttribLocation(res.pProg, "aPos");
      const lCol = gl.getAttribLocation(res.pProg, "aCol");
      const lMeta = gl.getAttribLocation(res.pProg, "aMeta");
      gl.enableVertexAttribArray(lPos);
      gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(lCol);
      gl.vertexAttribPointer(lCol, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(lMeta);
      gl.vertexAttribPointer(lMeta, 4, gl.FLOAT, false, stride, 24);
    }

    _drawTaskLight(cloud) {
      const gl=this._gl, res=this._glRes;
      gl.useProgram(res.pProg);
      this._bindParticles(cloud);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform2f(gl.getUniformLocation(res.pProg, "uTaskNebula"),this._rainbowMix,this._taskTime);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"),5);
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

      const drawQuad = (prg, fbo) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo ? fbo.fbo : null);
        gl.viewport(0, 0, fbo ? fbo.w : pw, fbo ? fbo.h : ph);
        gl.useProgram(prg);
        gl.bindBuffer(gl.ARRAY_BUFFER, res.quadBuf);
        const loc = gl.getAttribLocation(prg, "aQuad");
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
      const view=this._display, flight=this._flight;
      const bgRGB = view.bg || [[0.10, 0.08, 0.20], [0.05, 0.05, 0.12], [0.02, 0.02, 0.05]];
      gl.useProgram(res.bgProg);
      gl.uniform1f(gl.getUniformLocation(res.bgProg, "uCrownMix"), view.night);
      gl.uniform2f(gl.getUniformLocation(res.bgProg, "uAnchorNorm"), anchorX / w, anchorY / h);
      gl.uniform3fv(gl.getUniformLocation(res.bgProg, "uC0"), bgRGB[0]);
      gl.uniform3fv(gl.getUniformLocation(res.bgProg, "uC1"), bgRGB[1]);
      gl.uniform3fv(gl.getUniformLocation(res.bgProg, "uC2"), bgRGB[2]);
      drawQuad(res.bgProg, fbos.scene);

      // 1b. 10万~20万 GPU 点精灵粒子
      const modeMap = { astra: 0, sun: 1, terra: 2, luna: 3 };
      const mode = modeMap[profile.id] !== undefined ? modeMap[profile.id] : 0;
      const L = profile.light || { x: -0.5, y: -0.45, z: 0.72 };
      const ll = Math.hypot(L.x, L.y, L.z) || 1;

      gl.useProgram(res.pProg);
      gl.uniform4f(gl.getUniformLocation(res.pProg, "uCrown"), view.arc, view.time, pw/w, view.flare);
      gl.uniform4f(gl.getUniformLocation(res.pProg,"uFlight"),flight?.p??-1,flight?.variant??0,flight?.departing?0:1,Math.min(.156,.1+.04*w/h));
      if(flight){
        gl.uniform4fv(gl.getUniformLocation(res.pProg,"uRoute"),flight.route);
        gl.uniform3fv(gl.getUniformLocation(res.pProg,"uTint"),view.tint);
      }
      this._bindParticles(cloud);

      gl.uniform1f(gl.getUniformLocation(res.pProg, "uYaw"), yawB);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uPitch"), pitchB);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uCloudSpin"), spin * 0.15);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uTime"), t);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uFocus"), this.focusPull);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uRadius"), profile.id === "omni" ? radius * 1.42 : radius);
      gl.uniform2f(gl.getUniformLocation(res.pProg, "uAnchor"), profile.id === "omni" ? w * 0.72 : anchorX, profile.id === "omni" ? h * 0.28 : anchorY);
      gl.uniform2f(gl.getUniformLocation(res.pProg, "uRes"), w, h);
      gl.uniform4fv(gl.getUniformLocation(res.pProg, "uBh"), this.blackHole);
      gl.uniform4f(gl.getUniformLocation(res.pProg, "uBhParams"), this.bhParams.scale, this.bhParams.lensing, this.bhParams.diskGlow, 0.0);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uPointScale"), this.visualTuning.pointScale);
      const rainbowVal = view.style === "rainbow" && (profile.id === "astra" || profile.id === "omni") ? 1 : 0;
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uRainbow"), rainbowVal);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uEggTime"), this._eggTime);
      gl.uniform1f(gl.getUniformLocation(res.pProg, "uBhTime"), this.blackHoleTime);
      gl.uniform3f(gl.getUniformLocation(res.pProg, "uLight"), L.x / ll, L.y / ll, L.z / ll);
      gl.uniform1i(gl.getUniformLocation(res.pProg, "uMode"), mode);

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
          gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 0.0);
          drawLayer(0);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 1.0);
          drawLayer(1);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
          gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 2.0);
          drawLayer(2);
          gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 3.0);
          drawLayer(3);
        }
        if (view.arc > 0) {
          gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 4);
          gl.drawArrays(gl.POINTS, 0, Math.min(cloud.count, 62000));
        }
      } else {
        // 实心球体先画深度层，再画叠加日冕/云气/极光
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 0.0);
        drawLayer(0);

        gl.depthMask(false);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 1.0);
        drawLayer(1);
        gl.uniform1f(gl.getUniformLocation(res.pProg, "uLayerPass"), 2.0);
        drawLayer(2);
        gl.depthMask(true);
        gl.disable(gl.DEPTH_TEST);
      }

      if(flight && flight.p<.82){
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
        gl.uniform1f(gl.getUniformLocation(res.pProg,"uLayerPass"),6);
        gl.drawArrays(gl.POINTS,0,Math.min(cloud.count,4608));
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
      gl.uniform1i(gl.getUniformLocation(res.detailProg, "uDetail"), 0);
      drawQuad(res.detailProg, fbos.scene);

      // Pass 2: HDR Bloom 亮部提取 + 双向高斯模糊
      gl.disable(gl.BLEND);
      gl.useProgram(res.thProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.scene.tex);
      gl.uniform1i(gl.getUniformLocation(res.thProg, "uTex"), 0);
      drawQuad(res.thProg, fbos.b0);

      gl.useProgram(res.blProg);
      gl.uniform1i(gl.getUniformLocation(res.blProg, "uTex"), 0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.b0.tex);
      gl.uniform2f(gl.getUniformLocation(res.blProg, "uDir"), 1.4 / fbos.bw, 0.0);
      drawQuad(res.blProg, fbos.b1);

      gl.bindTexture(gl.TEXTURE_2D, fbos.b1.tex);
      gl.uniform2f(gl.getUniformLocation(res.blProg, "uDir"), 0.0, 1.4 / fbos.bh);
      drawQuad(res.blProg, fbos.b0);

      // Pass 3: ACES Filmic 色调映射合成输出
      gl.useProgram(res.cpProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.scene.tex);
      gl.uniform1i(gl.getUniformLocation(res.cpProg, "uScene"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fbos.b0.tex);
      gl.uniform1i(gl.getUniformLocation(res.cpProg, "uBloom"), 1);
      gl.uniform1f(gl.getUniformLocation(res.cpProg, "uBloomK"), (profile.emissive ? 0.85 : 0.42) * this.visualTuning.bloom);
      gl.uniform4fv(gl.getUniformLocation(res.cpProg, "uBh"), this.blackHole);
      gl.uniform4f(gl.getUniformLocation(res.cpProg, "uBhParams"), this.bhParams.scale, this.bhParams.lensing, this.bhParams.diskGlow, 0.0);
      gl.uniform2f(gl.getUniformLocation(res.cpProg, "uRes"), w, h);
      gl.uniform1f(gl.getUniformLocation(res.cpProg, "uBhPulse"), this.blackHolePulse);
      gl.uniform1f(gl.getUniformLocation(res.cpProg, "uBhTime"), this.blackHoleTime);
      drawQuad(res.cpProg, null);
      // The scene and bloom textures remain intact until the next scene change.
      if (this.motionHeld) this._heldCloud=cloud;
      if (this._rainbowMix>0) this._drawTaskLight(cloud);

      return true;
    }

    // Keep the model selection synchronous. Only the renderer follows the old
    // body during departure, so input and host events never wait for the effect.
    orbitTo(tint,label,animate=true) {
      const source=this._display;
      const body=this.activeBody,style=this.astraStyle;
      this._tint=tint;
      if(!animate || !source || !this._gl || document.hidden || this.reducedMotion ||
          this.cinemaActive || !this.visualTuning.motionSpeed || this._frozen!=null){
        this._orbit=null;this._flight=null;return;
      }
      const current=this._orbit;
      if(current?.body===body && current.style===style)return;
      const duration=body===source.body && (!current || current.body===body) ? 800:1400;
      // Reverse from the visible envelope on a rapid retarget, never enqueue.
      const p=current?.p??0;
      const phase=p<=.4?p:.4*(1-p)/.6;
      const now=performance.now();
      if(body==="astra" && style==="crown")this.crownMix=1;
      const key=body==="omni"?"astra-omni":body==="astra" && style==="cluster"?"astra-cluster":body;
      const cached=this._bodyClouds[key+"@"+this.quality];
      this._orbit={source,body,style,tint,label,duration,started:now-phase*duration,
        changed:now,p:phase,quality:this.quality,fadeMs:Math.min(800,duration*(1-phase)),
        preparation:cached?null:this._buildBodyCloud(key)};
      this.wake();
    }

    _orbitalFrame(now,w,h) {
      const tr=this._orbit;
      if(tr && (document.hidden || this.cinemaActive || !this.visualTuning.motionSpeed ||
          this.reducedMotion || now-tr.started>Math.max(1500,tr.duration))) this._orbit=null;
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
      const p=move?clamp((now-move.started)/move.duration,0,1):1;
      if(move)move.p=p;
      const from=move?.source;
      const departing=p<.4;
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
        let f=clamp((now-move.changed)/move.fadeMs,0,1);
        f=f*f*(3-2*f);
        bg=base.map((rgb,i)=>rgb.map((v,j)=>lerp(from.bg[i][j],v,f)));
        night=lerp(from.night,this.crownMix,f);
        tint=tint.map((v,i)=>lerp(from.tint[i],v,f));
      }
      const origin=(id,kind)=>{
        if(id==="omni")return [.72,.28];
        if(id==="astra" && kind==="crown")return [.5,Math.max(.218,Math.min(114/h,.29))];
        if(this.atlasMode)return [.5,.5];
        return id==="astra"?[.6,.48]:[.62,.44];
      };
      const variant=crown?3:body==="astra" && style==="cluster"?1:body==="astra" && style==="rainbow"?2:0;
      this._display={body,style,arc:envelope,bg,night,tint,
        time:departing?from.time:this.crownTime,flare:departing?from.flare:this.crownFlare};
      if(!move || p>=1){this._flight=null;return;}
      const local=departing?1-p/.4:(p-.4)/.6;
      this._flight={p,variant,departing,local,route:[...origin(from.body,from.style),...origin(move.body,move.style)]};
    }

    _orbitalLabel(ctx,w,h,now){
      const tr=this._orbit;
      if(!tr || !tr.label || w<620 || h<360)return;
      const age=now-tr.started;
      const a=clamp((age-tr.duration*.39)/235,0,1)*clamp((1500-age)/350,0,1);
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
      const yawB = (this.atlasMode ? this.yaw : 0.35) + spin;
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
      this.quality = q;
      this.wake();
      this._buildBgStars();
      this.resize();
      if (this.reducedMotion) this.renderFrame(performance.now());
    }

    setCelestialBody(b) {
      if (!CELESTIAL_PROFILES[b]) return;
      const changed = b !== this.activeBody;
      this.activeBody = b;
      if (changed) this.syncCrown();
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
      this._pCanvas.width = pw;
      this._pCanvas.height = ph;
      this._pImg = this._pCtx.createImageData(pw, ph);
      this._zBuf = new Float32Array(pw * ph);

      if (this.reducedMotion) this.renderFrame(performance.now());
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
        transition:this._flight?{destination:this.activeBody,progress:+this._flight.p.toFixed(3),duration:this._orbit.duration}:null,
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
        if(this._rainbowMix>0) this._taskTime+=dt;
        const held=this._rainbowMix===1;
        if (held!==this.motionHeld) {
          this.motionHeld=held;
          this.onMotionChange?.();
        }
        const simDt=dt*(1-this._rainbowMix);
        this.motionClock+=simDt*1000;
        if (this.crownMix > 0) {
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
        const interval=1000/60;
        if(now+1.0>=this._nextFrameAt){
          this._nextFrameAt+=interval;
          if(this._nextFrameAt<now-interval)this._nextFrameAt=now+interval;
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
      if(this.reducedMotion && !document.hidden)this._frameCount++;
    }

    stop() {
      this._running=false;
      if(this._onVisibility) document.removeEventListener("visibilitychange",this._onVisibility);
      this.onMotionChange=null;
      if(this.rafId!=null)cancelAnimationFrame(this.rafId);
      this.rafId=null;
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
    version: "1.8.27",
    CELESTIAL_PROFILES: CELESTIAL_PROFILES,
    QUALITY_PRESETS: QUALITY_PRESETS,
    MirageAstrophysicsEngine: MirageAstrophysicsEngine
  };
})(window);