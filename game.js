/**
 * Hyphae Network Rheostat
 * Modular 2D HTML5 Canvas game using vanilla JavaScript.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Configuration & Constants
  // ---------------------------------------------------------------------------
  const CONFIG = {
    LOGICAL_WIDTH: 1280,
    LOGICAL_HEIGHT: 720,
    MAX_DT: 0.05,
    DIAL_RADIUS: 24,
    HOLD_TARGET_SECONDS: 6.0,
    STABILITY_DRAIN_PER_BAD_NODE: 9.0,
    STABILITY_RECOVERY_PER_SEC: 4.5,
    COLORS: {
      bgTop: '#102024',
      bgBottom: '#091114',
      grid: 'rgba(94, 234, 212, 0.045)',
      filamentBase: '#1b3539',
      filamentGlow: '#3ef0c8',
      sourceCore: '#5eead4',
      nodeOk: '#3ef0c8',
      nodeLow: '#60a5fa',
      nodeHigh: '#fb7185',
      dialBg: '#0c181b',
      dialTrack: '#223d42',
      dialActive: '#3ef0c8',
      dialHover: '#fde68a',
      text: '#e6f4f1',
      textMuted: '#8fb1aa',
    },
  };

  const GAME_STATE = Object.freeze({
    MENU: 'MENU',
    PLAYING: 'PLAYING',
    PAUSED: 'PAUSED',
    LEVEL_COMPLETE: 'LEVEL_COMPLETE',
    GAME_OVER: 'GAME_OVER',
  });

  // Hand-crafted level blueprints in logical coordinates (1280 x 720)
  const LEVELS = [
    {
      name: 'First Tendrils',
      sourceSupply: 100,
      holdDuration: 5.5,
      surgeAmp: 0,
      surgeSpeed: 0,
      source: { x: 240, y: 360 },
      targets: [
        { x: 960, y: 210, minFlow: 42, maxFlow: 58, initialSetting: 0.25 },
        { x: 960, y: 510, minFlow: 42, maxFlow: 58, initialSetting: 0.8 },
      ],
    },
    {
      name: 'Triad Junction',
      sourceSupply: 120,
      holdDuration: 6.5,
      surgeAmp: 6,
      surgeSpeed: 0.7,
      source: { x: 220, y: 360 },
      targets: [
        { x: 940, y: 170, minFlow: 32, maxFlow: 48, initialSetting: 0.2 },
        { x: 1010, y: 360, minFlow: 32, maxFlow: 48, initialSetting: 0.9 },
        { x: 940, y: 550, minFlow: 32, maxFlow: 48, initialSetting: 0.45 },
      ],
    },
    {
      name: 'Asymmetric Canopy',
      sourceSupply: 140,
      holdDuration: 7.5,
      surgeAmp: 10,
      surgeSpeed: 0.95,
      source: { x: 200, y: 360 },
      targets: [
        { x: 860, y: 150, minFlow: 46, maxFlow: 62, initialSetting: 0.2 },
        { x: 1040, y: 295, minFlow: 20, maxFlow: 34, initialSetting: 0.85 },
        { x: 1040, y: 465, minFlow: 20, maxFlow: 34, initialSetting: 0.75 },
        { x: 860, y: 590, minFlow: 28, maxFlow: 42, initialSetting: 0.35 },
      ],
    },
  ];

  // ---------------------------------------------------------------------------
  // 2. Utilities
  // ---------------------------------------------------------------------------
  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function distSq(ax, ay, bx, by) {
    const dx = ax - bx;
    const dy = ay - by;
    return dx * dx + dy * dy;
  }

  function cubicBezierPoint(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
      y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Domain Models (Network, Rheostat, Particles)
  // ---------------------------------------------------------------------------
  class RheostatDial {
    constructor(x, y, initialSetting = 0.5) {
      this.x = x;
      this.y = y;
      this.radius = CONFIG.DIAL_RADIUS;
      // setting in [0.1, 1.0]: conductance control
      this.setting = clamp(initialSetting, 0.1, 1.0);
      this.isHovered = false;
      this.isDragging = false;
    }

    adjust(delta) {
      this.setting = clamp(this.setting + delta, 0.1, 1.0);
    }

    contains(px, py) {
      return distSq(px, py, this.x, this.y) <= (this.radius + 10) * (this.radius + 10);
    }
  }

  class TargetNode {
    constructor(config, source) {
      this.x = config.x;
      this.y = config.y;
      this.minFlow = config.minFlow;
      this.maxFlow = config.maxFlow;
      this.currentFlow = 0;
      this.status = 'ok'; // 'low' | 'ok' | 'high'
      this.pulsePhase = Math.random() * Math.PI * 2;

      // Build smooth organic curve from source to target
      const midX = lerp(source.x, this.x, 0.5);
      const midY = lerp(source.y, this.y, 0.5);
      const curveOffset = (this.y - source.y) * 0.18;

      this.cp1 = { x: lerp(source.x, midX, 0.7), y: source.y + curveOffset };
      this.cp2 = { x: lerp(midX, this.x, 0.35), y: this.y - curveOffset * 0.5 };

      const dialPos = cubicBezierPoint(source, this.cp1, this.cp2, this, 0.5);
      this.dial = new RheostatDial(dialPos.x, dialPos.y, config.initialSetting);

      // Nutrient pulse particles traveling along this filament
      this.particles = Array.from({ length: 7 }, (_, i) => ({
        t: i / 7,
        speedOffset: 0.85 + Math.random() * 0.3,
      }));
    }

    evaluateStatus() {
      if (this.currentFlow < this.minFlow) {
        this.status = 'low';
      } else if (this.currentFlow > this.maxFlow) {
        this.status = 'high';
      } else {
        this.status = 'ok';
      }
      return this.status;
    }
  }

  class HyphaeNetwork {
    constructor(levelIndex) {
      this.loadLevel(levelIndex);
    }

    loadLevel(levelIndex) {
      const idx = levelIndex % LEVELS.length;
      this.levelDef = LEVELS[idx];
      this.source = { x: this.levelDef.source.x, y: this.levelDef.source.y };
      this.targets = this.levelDef.targets.map((t) => new TargetNode(t, this.source));
      this.time = 0;
      this.currentSupply = this.levelDef.sourceSupply;
      this.recomputeFlows();
    }

    recomputeFlows() {
      const totalConductance = this.targets.reduce((sum, node) => sum + node.dial.setting, 0);
      if (totalConductance <= 0) return;

      for (const node of this.targets) {
        node.currentFlow = (node.dial.setting / totalConductance) * this.currentSupply;
        node.evaluateStatus();
      }
    }

    update(dt) {
      this.time += dt;
      const { sourceSupply, surgeAmp, surgeSpeed } = this.levelDef;
      this.currentSupply = sourceSupply + Math.sin(this.time * surgeSpeed) * surgeAmp;
      this.recomputeFlows();

      for (const node of this.targets) {
        node.pulsePhase += dt * (1.8 + node.currentFlow * 0.03);
        const speed = 0.14 + (node.currentFlow / 100) * 0.42;
        for (const p of node.particles) {
          p.t = (p.t + speed * p.speedOffset * dt) % 1;
        }
      }
    }

    allBalanced() {
      return this.targets.every((n) => n.status === 'ok');
    }

    countOutOfRange() {
      return this.targets.filter((n) => n.status !== 'ok').length;
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Input Manager (Pointer, Drag, Wheel, Keyboard)
  // ---------------------------------------------------------------------------
  class InputManager {
    constructor(canvas, getTransform, onKeyAction) {
      this.canvas = canvas;
      this.getTransform = getTransform;
      this.onKeyAction = onKeyAction;
      this.pointer = { x: 0, y: 0, down: false };
      this.activeDial = null;
      this.lastDragY = 0;

      this._bindEvents();
    }

    _toLogical(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const t = this.getTransform();
      const sx = (clientX - rect.left) * t.dpr;
      const sy = (clientY - rect.top) * t.dpr;
      return {
        x: (sx - t.offsetX) / t.scale,
        y: (sy - t.offsetY) / t.scale,
      };
    }

    _bindEvents() {
      this.canvas.addEventListener('pointermove', (e) => {
        const pt = this._toLogical(e.clientX, e.clientY);
        this.pointer.x = pt.x;
        this.pointer.y = pt.y;

        if (this.activeDial) {
          const deltaY = this.lastDragY - pt.y;
          this.lastDragY = pt.y;
          this.activeDial.adjust(deltaY * 0.0045);
        }
      });

      this.canvas.addEventListener('pointerdown', (e) => {
        const pt = this._toLogical(e.clientX, e.clientY);
        this.pointer.x = pt.x;
        this.pointer.y = pt.y;
        this.pointer.down = true;
        this.lastDragY = pt.y;
        this.canvas.setPointerCapture?.(e.pointerId);
      });

      this.canvas.addEventListener('pointerup', (e) => {
        this.pointer.down = false;
        if (this.activeDial) {
          this.activeDial.isDragging = false;
          this.activeDial = null;
        }
        this.canvas.releasePointerCapture?.(e.pointerId);
      });

      this.canvas.addEventListener('pointercancel', () => {
        this.pointer.down = false;
        if (this.activeDial) {
          this.activeDial.isDragging = false;
          this.activeDial = null;
        }
      });

      this.canvas.addEventListener(
        'wheel',
        (e) => {
          const pt = this._toLogical(e.clientX, e.clientY);
          this.pointer.x = pt.x;
          this.pointer.y = pt.y;
          if (this._wheelHandler) {
            const consumed = this._wheelHandler(pt.x, pt.y, e.deltaY);
            if (consumed) e.preventDefault();
          }
        },
        { passive: false }
      );

      window.addEventListener('keydown', (e) => {
        if (e.repeat) return;
        this.onKeyAction(e.key);
      });
    }

    onWheel(handler) {
      this._wheelHandler = handler;
    }

    updateDialInteractions(network) {
      let hoveringAny = false;
      for (const node of network.targets) {
        const dial = node.dial;
        dial.isHovered = dial.contains(this.pointer.x, this.pointer.y);
        if (dial.isHovered) hoveringAny = true;

        if (this.pointer.down && !this.activeDial && dial.isHovered) {
          this.activeDial = dial;
          dial.isDragging = true;
          this.lastDragY = this.pointer.y;
        }
      }
      this.canvas.style.cursor = this.activeDial
        ? 'ns-resize'
        : hoveringAny
          ? 'grab'
          : 'default';
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Sound Manager (Lightweight Web Audio chimes)
  // ---------------------------------------------------------------------------
  class SoundManager {
    constructor() {
      this.enabled = true;
      this.ctx = null;
    }

    _ensureContext() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    toggle() {
      this.enabled = !this.enabled;
      if (this.enabled) {
        this.playChime(587.33, 0.12, 0.07);
      }
      return this.enabled;
    }

    playChime(freq = 523.25, duration = 0.14, gainPeak = 0.06) {
      const ctx = this._ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.12, now + duration);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Renderer (Responsive DPR-aware Canvas)
  // ---------------------------------------------------------------------------
  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.transform = { scale: 1, offsetX: 0, offsetY: 0, dpr: 1 };
      this.spores = Array.from({ length: 64 }, () => ({
        x: Math.random() * CONFIG.LOGICAL_WIDTH,
        y: Math.random() * CONFIG.LOGICAL_HEIGHT,
        r: 1 + Math.random() * 2.6,
        alpha: 0.12 + Math.random() * 0.28,
        speed: 8 + Math.random() * 18,
        drift: 0.4 + Math.random() * 1.1,
        hue: Math.random() < 0.25 ? '#fde68a' : Math.random() < 0.45 ? '#c4b5fd' : '#5eead4',
      }));
      this.mushrooms = [
        { x: 118, y: 690, stemH: 135, capR: 58, hue: '#3ef0c8', phase: 0.2 },
        { x: 205, y: 705, stemH: 88, capR: 36, hue: '#a78bfa', phase: 1.5 },
        { x: 285, y: 710, stemH: 58, capR: 24, hue: '#5eead4', phase: 2.7 },
        { x: 1165, y: 695, stemH: 150, capR: 62, hue: '#c4b5fd', phase: 0.9 },
        { x: 1072, y: 708, stemH: 96, capR: 40, hue: '#3ef0c8', phase: 2.1 },
        { x: 992, y: 712, stemH: 62, capR: 26, hue: '#fde68a', phase: 3.4 },
      ];
      this.resize();
    }

    resize() {
      const parent = this.canvas.parentElement;
      const cssW = parent.clientWidth || window.innerWidth;
      const cssH = parent.clientHeight || window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);

      const scale = Math.min(
        this.canvas.width / CONFIG.LOGICAL_WIDTH,
        this.canvas.height / CONFIG.LOGICAL_HEIGHT
      );
      const offsetX = (this.canvas.width - CONFIG.LOGICAL_WIDTH * scale) * 0.5;
      const offsetY = (this.canvas.height - CONFIG.LOGICAL_HEIGHT * scale) * 0.5;

      this.transform = { scale, offsetX, offsetY, dpr };
    }

    getTransform() {
      return this.transform;
    }

    render(network, time, isMenu = false) {
      const ctx = this.ctx;
      const { scale, offsetX, offsetY } = this.transform;

      // Clear full canvas
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = CONFIG.COLORS.bgBottom;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

      // Apply logical coordinate transform
      ctx.translate(offsetX, offsetY);
      ctx.scale(scale, scale);

      this._drawBackground(ctx, time, isMenu);
      if (isMenu) {
        this._drawMenuGrove(ctx, time);
      } else {
        this._drawFilaments(ctx, network);
        this._drawSource(ctx, network, time);
        this._drawTargetsAndDials(ctx, network);
      }

      ctx.restore();
    }

    _drawBackground(ctx, time, isMenu) {
      const grad = ctx.createRadialGradient(
        CONFIG.LOGICAL_WIDTH * 0.5,
        CONFIG.LOGICAL_HEIGHT * (isMenu ? 0.42 : 0.5),
        80,
        CONFIG.LOGICAL_WIDTH * 0.5,
        CONFIG.LOGICAL_HEIGHT * 0.5,
        CONFIG.LOGICAL_WIDTH * 0.72
      );
      grad.addColorStop(0, isMenu ? '#142c33' : CONFIG.COLORS.bgTop);
      grad.addColorStop(0.55, isMenu ? '#0b1820' : '#0b1518');
      grad.addColorStop(1, CONFIG.COLORS.bgBottom);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CONFIG.LOGICAL_WIDTH, CONFIG.LOGICAL_HEIGHT);

      // Subtle bio-grid
      ctx.strokeStyle = CONFIG.COLORS.grid;
      ctx.lineWidth = 1;
      const step = 64;
      ctx.beginPath();
      for (let x = step; x < CONFIG.LOGICAL_WIDTH; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, CONFIG.LOGICAL_HEIGHT);
      }
      for (let y = step; y < CONFIG.LOGICAL_HEIGHT; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(CONFIG.LOGICAL_WIDTH, y);
      }
      ctx.stroke();

      // Ambient drifting spores
      for (const s of this.spores) {
        const y =
          (s.y - time * s.speed + Math.sin(time * s.drift + s.x * 0.02) * 10 + CONFIG.LOGICAL_HEIGHT * 20) %
          CONFIG.LOGICAL_HEIGHT;
        const x = s.x + Math.sin(time * s.drift * 0.8 + s.y * 0.015) * 14;
        const twinkle = 0.65 + Math.sin(time * 2.4 + s.x) * 0.35;
        ctx.save();
        ctx.globalAlpha = s.alpha * twinkle;
        ctx.fillStyle = s.hue;
        ctx.beginPath();
        ctx.arc(x, y, s.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    _drawMenuGrove(ctx, time) {
      const w = CONFIG.LOGICAL_WIDTH;
      const h = CONFIG.LOGICAL_HEIGHT;
      const beat = 0.5 + 0.5 * Math.sin(time * 2.8);

      // Soft pulsing rhythm rings behind the menu card
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const ringR = 175 + i * 78 + ((time * 28) % 78);
        const alpha = Math.max(0, 0.16 - ringR * 0.00032);
        ctx.strokeStyle = i % 2 === 0 ? `rgba(62, 240, 200, ${alpha})` : `rgba(196, 181, 253, ${alpha})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.48, ringR, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // Underground hanging roots from ceiling
      const roots = [
        [80, 0, 140, 120, 90, 240, 170, 320],
        [240, 0, 210, 95, 290, 180, 260, 260],
        [1040, 0, 1080, 100, 990, 190, 1020, 280],
        [1200, 0, 1130, 130, 1210, 250, 1120, 340],
      ];
      ctx.save();
      ctx.lineCap = 'round';
      for (const r of roots) {
        ctx.strokeStyle = '#101f24';
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(r[0], r[1]);
        ctx.bezierCurveTo(r[2], r[3], r[4], r[5], r[6], r[7]);
        ctx.stroke();

        ctx.strokeStyle = `rgba(94, 234, 212, ${0.14 + beat * 0.14})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(r[0], r[1]);
        ctx.bezierCurveTo(r[2], r[3], r[4], r[5], r[6], r[7]);
        ctx.stroke();
      }
      ctx.restore();

      // Glowing subterranean hyphae network arcs
      const hyphae = [
        [118, 690, 310, 520, 480, 620, 640, 540],
        [1165, 695, 970, 530, 800, 620, 640, 540],
        [205, 705, 360, 420, 490, 220, 640, 180],
        [1072, 708, 920, 420, 790, 220, 640, 180],
      ];
      for (let i = 0; i < hyphae.length; i++) {
        const c = hyphae[i];
        ctx.save();
        ctx.strokeStyle = i % 2 === 0 ? '#3ef0c8' : '#c4b5fd';
        ctx.globalAlpha = 0.22 + beat * 0.2;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(c[0], c[1]);
        ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
        ctx.stroke();

        // Traveling pulse bead along hyphae
        const t = (time * (0.22 + i * 0.04) + i * 0.25) % 1;
        const p = cubicBezierPoint(
          { x: c[0], y: c[1] },
          { x: c[2], y: c[3] },
          { x: c[4], y: c[5] },
          { x: c[6], y: c[7] },
          t
        );
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = '#fde68a';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Ground mound
      ctx.fillStyle = '#070e12';
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, 675);
      ctx.quadraticCurveTo(w * 0.25, 650, w * 0.5, 682);
      ctx.quadraticCurveTo(w * 0.78, 705, w, 668);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // Glowing mushrooms
      for (const m of this.mushrooms) {
        const glow = 0.55 + 0.45 * Math.sin(time * 2.2 + m.phase);
        const capY = m.y - m.stemH;

        ctx.save();
        // Soft bioluminescent halo
        const halo = ctx.createRadialGradient(m.x, capY, 6, m.x, capY, m.capR * 2.1);
        halo.addColorStop(0, m.hue);
        halo.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = 0.16 + glow * 0.14;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(m.x, capY, m.capR * 2.1, 0, Math.PI * 2);
        ctx.fill();

        // Stem
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#182b30';
        ctx.beginPath();
        ctx.moveTo(m.x - m.capR * 0.2, m.y);
        ctx.quadraticCurveTo(m.x - m.capR * 0.14, m.y - m.stemH * 0.5, m.x - m.capR * 0.1, capY + 6);
        ctx.lineTo(m.x + m.capR * 0.1, capY + 6);
        ctx.quadraticCurveTo(m.x + m.capR * 0.16, m.y - m.stemH * 0.5, m.x + m.capR * 0.22, m.y);
        ctx.closePath();
        ctx.fill();

        // Cap glow underside
        ctx.fillStyle = m.hue;
        ctx.globalAlpha = 0.45 + glow * 0.35;
        ctx.beginPath();
        ctx.ellipse(m.x, capY + 4, m.capR * 0.92, m.capR * 0.24, 0, 0, Math.PI * 2);
        ctx.fill();

        // Cap dome
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = m.hue;
        ctx.beginPath();
        ctx.arc(m.x, capY + 4, m.capR, Math.PI, 0, false);
        ctx.closePath();
        ctx.fill();

        // Cap dark rim highlight
        ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.beginPath();
        ctx.arc(m.x - m.capR * 0.32, capY - m.capR * 0.38, m.capR * 0.13, 0, Math.PI * 2);
        ctx.arc(m.x + m.capR * 0.22, capY - m.capR * 0.5, m.capR * 0.09, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    _drawFilaments(ctx, network) {
      const src = network.source;
      for (const node of network.targets) {
        const width = 4 + node.dial.setting * 10;

        // Outer base sheath
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = CONFIG.COLORS.filamentBase;
        ctx.lineWidth = width + 6;
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.bezierCurveTo(node.cp1.x, node.cp1.y, node.cp2.x, node.cp2.y, node.x, node.y);
        ctx.stroke();

        // Active glowing core
        const statusColor =
          node.status === 'ok'
            ? CONFIG.COLORS.nodeOk
            : node.status === 'low'
              ? CONFIG.COLORS.nodeLow
              : CONFIG.COLORS.nodeHigh;

        ctx.strokeStyle = statusColor;
        ctx.globalAlpha = 0.25 + node.dial.setting * 0.45;
        ctx.lineWidth = Math.max(2, width * 0.55);
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.bezierCurveTo(node.cp1.x, node.cp1.y, node.cp2.x, node.cp2.y, node.x, node.y);
        ctx.stroke();
        ctx.restore();

        // Flowing nutrient particles
        for (const p of node.particles) {
          const pt = cubicBezierPoint(src, node.cp1, node.cp2, node, p.t);
          ctx.fillStyle = statusColor;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 2.5 + node.dial.setting * 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    _drawSource(ctx, network, time) {
      const { x, y } = network.source;
      const pulse = 1 + Math.sin(time * 2.6) * 0.06;

      // Halo
      const halo = ctx.createRadialGradient(x, y, 16, x, y, 76 * pulse);
      halo.addColorStop(0, 'rgba(94, 234, 212, 0.35)');
      halo.addColorStop(1, 'rgba(94, 234, 212, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, 76 * pulse, 0, Math.PI * 2);
      ctx.fill();

      // Core node
      ctx.fillStyle = '#0d2326';
      ctx.strokeStyle = CONFIG.COLORS.sourceCore;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, 38, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = CONFIG.COLORS.text;
      ctx.font = '700 18px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(Math.round(network.currentSupply).toString(), x, y - 6);

      ctx.fillStyle = CONFIG.COLORS.textMuted;
      ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('SUPPLY', x, y + 13);
    }

    _drawTargetsAndDials(ctx, network) {
      for (const node of network.targets) {
        const statusColor =
          node.status === 'ok'
            ? CONFIG.COLORS.nodeOk
            : node.status === 'low'
              ? CONFIG.COLORS.nodeLow
              : CONFIG.COLORS.nodeHigh;

        // Target Node
        const ringPulse = node.status === 'ok' ? 1 + Math.sin(node.pulsePhase) * 0.04 : 1;
        ctx.save();
        ctx.fillStyle = '#0d1d20';
        ctx.strokeStyle = statusColor;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(node.x, node.y, 34 * ringPulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Current flow readout
        ctx.fillStyle = CONFIG.COLORS.text;
        ctx.font = '700 18px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.round(node.currentFlow).toString(), node.x, node.y - 6);

        // Target band readout
        ctx.fillStyle = statusColor;
        ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(`${node.minFlow}–${node.maxFlow}`, node.x, node.y + 13);
        ctx.restore();

        // Rheostat Dial
        const dial = node.dial;
        const startAngle = Math.PI * 0.75;
        const totalSweep = Math.PI * 1.5;
        const valAngle = startAngle + ((dial.setting - 0.1) / 0.9) * totalSweep;

        ctx.save();
        ctx.fillStyle = CONFIG.COLORS.dialBg;
        ctx.strokeStyle = dial.isHovered || dial.isDragging ? CONFIG.COLORS.dialHover : statusColor;
        ctx.lineWidth = dial.isHovered || dial.isDragging ? 3 : 2;
        ctx.beginPath();
        ctx.arc(dial.x, dial.y, dial.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Track arc
        ctx.strokeStyle = CONFIG.COLORS.dialTrack;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(dial.x, dial.y, dial.radius - 7, startAngle, startAngle + totalSweep);
        ctx.stroke();

        // Active conductance arc
        ctx.strokeStyle = dial.isHovered || dial.isDragging ? CONFIG.COLORS.dialHover : CONFIG.COLORS.dialActive;
        ctx.beginPath();
        ctx.arc(dial.x, dial.y, dial.radius - 7, startAngle, valAngle);
        ctx.stroke();

        // Knob percentage label
        ctx.fillStyle = CONFIG.COLORS.text;
        ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.round(dial.setting * 100)}`, dial.x, dial.y + 1);
        ctx.restore();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Game Controller (State Machine + requestAnimationFrame Loop)
  // ---------------------------------------------------------------------------
  class Game {
    constructor() {
      this.canvas = document.getElementById('gameCanvas');
      this.sound = new SoundManager();
      this.renderer = new Renderer(this.canvas);
      this.network = new HyphaeNetwork(0);
      this.state = GAME_STATE.MENU;

      this.levelIndex = 0;
      this.stability = 100;
      this.holdTimer = 0;
      this.score = 0;
      this.totalTime = 0;
      this.lastTimestamp = 0;
      this.rafId = null;

      this.ui = {
        hud: document.getElementById('hud'),
        hudLevel: document.getElementById('hud-level'),
        hudStability: document.getElementById('hud-stability'),
        hudScore: document.getElementById('hud-score'),
        hudTimer: document.getElementById('hud-timer'),
        menu: document.getElementById('overlay-menu'),
        instructions: document.getElementById('overlay-instructions'),
        soundBtn: document.getElementById('btn-sound'),
        soundState: document.getElementById('sound-state'),
        paused: document.getElementById('overlay-paused'),
        levelComplete: document.getElementById('overlay-level-complete'),
        levelCompleteSummary: document.getElementById('level-complete-summary'),
        gameOver: document.getElementById('overlay-gameover'),
        gameOverSummary: document.getElementById('gameover-summary'),
      };

      this.input = new InputManager(
        this.canvas,
        () => this.renderer.getTransform(),
        (key) => this._handleKey(key)
      );

      this.input.onWheel((x, y, deltaY) => {
        if (this.state !== GAME_STATE.PLAYING) return false;
        for (const node of this.network.targets) {
          if (node.dial.contains(x, y)) {
            node.dial.adjust(deltaY < 0 ? 0.05 : -0.05);
            return true;
          }
        }
        return false;
      });

      this._bindUI();
      this._handleResize();
      window.addEventListener('resize', () => this._handleResize());
      this._setState(GAME_STATE.MENU);
      this.startLoop();
    }

    _bindUI() {
      document.getElementById('btn-start').addEventListener('click', () => {
        this.sound.playChime(523.25, 0.18, 0.08);
        this.levelIndex = 0;
        this.score = 0;
        this._startLevel(this.levelIndex);
      });
      document.getElementById('btn-instructions').addEventListener('click', () => {
        this.sound.playChime(440, 0.12, 0.06);
        this.ui.menu.classList.add('hidden');
        this.ui.instructions.classList.remove('hidden');
      });
      document.getElementById('btn-close-instructions').addEventListener('click', () => {
        this.sound.playChime(392, 0.12, 0.06);
        this.ui.instructions.classList.add('hidden');
        this.ui.menu.classList.remove('hidden');
      });
      this.ui.soundBtn.addEventListener('click', () => {
        const on = this.sound.toggle();
        this.ui.soundState.textContent = on ? 'On' : 'Off';
        this.ui.soundBtn.setAttribute('aria-pressed', String(on));
      });
      document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-resume').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-restart-pause').addEventListener('click', () => this._startLevel(this.levelIndex));
      document.getElementById('btn-menu-pause').addEventListener('click', () => this._setState(GAME_STATE.MENU));
      document.getElementById('btn-next-level').addEventListener('click', () => {
        this.levelIndex += 1;
        this._startLevel(this.levelIndex);
      });
      document.getElementById('btn-menu-complete').addEventListener('click', () => this._setState(GAME_STATE.MENU));
      document.getElementById('btn-retry').addEventListener('click', () => this._startLevel(this.levelIndex));
      document.getElementById('btn-menu-over').addEventListener('click', () => this._setState(GAME_STATE.MENU));
    }

    _handleResize() {
      this.renderer.resize();
    }

    _handleKey(key) {
      const k = key.toLowerCase();
      if (k === 'p' || k === 'escape') {
        if (this.state === GAME_STATE.PLAYING || this.state === GAME_STATE.PAUSED) {
          this.togglePause();
        }
      } else if (k === 'r') {
        if (this.state === GAME_STATE.PLAYING || this.state === GAME_STATE.PAUSED || this.state === GAME_STATE.GAME_OVER) {
          this._startLevel(this.levelIndex);
        }
      } else if (k === ' ' && this.state === GAME_STATE.MENU) {
        this.levelIndex = 0;
        this.score = 0;
        this._startLevel(0);
      }
    }

    _startLevel(index) {
      this.network.loadLevel(index);
      this.stability = 100;
      this.holdTimer = 0;
      this._setState(GAME_STATE.PLAYING);
      this._syncHUD();
    }

    togglePause() {
      if (this.state === GAME_STATE.PLAYING) {
        this._setState(GAME_STATE.PAUSED);
      } else if (this.state === GAME_STATE.PAUSED) {
        this._setState(GAME_STATE.PLAYING);
      }
    }

    _setState(nextState) {
      this.state = nextState;
      this.ui.hud.classList.toggle('hidden', nextState !== GAME_STATE.PLAYING && nextState !== GAME_STATE.PAUSED);
      this.ui.menu.classList.toggle('hidden', nextState !== GAME_STATE.MENU);
      this.ui.instructions.classList.add('hidden');
      this.ui.paused.classList.toggle('hidden', nextState !== GAME_STATE.PAUSED);
      this.ui.levelComplete.classList.toggle('hidden', nextState !== GAME_STATE.LEVEL_COMPLETE);
      this.ui.gameOver.classList.toggle('hidden', nextState !== GAME_STATE.GAME_OVER);
    }

    _syncHUD() {
      const targetHold = this.network.levelDef.holdDuration || CONFIG.HOLD_TARGET_SECONDS;
      this.ui.hudLevel.textContent = `${this.levelIndex + 1}`;
      this.ui.hudStability.textContent = `${Math.round(this.stability)}%`;
      this.ui.hudScore.textContent = `${this.score}`;
      this.ui.hudTimer.textContent = `${Math.min(this.holdTimer, targetHold).toFixed(1)}s / ${targetHold.toFixed(1)}s`;
    }

    startLoop() {
      this.lastTimestamp = performance.now();
      const tick = (now) => {
        const rawDt = (now - this.lastTimestamp) / 1000;
        this.lastTimestamp = now;
        const dt = Math.min(Math.max(rawDt, 0), CONFIG.MAX_DT);

        this.update(dt);
        this.renderer.render(this.network, this.totalTime, this.state === GAME_STATE.MENU);

        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    update(dt) {
      if (this.state === GAME_STATE.PAUSED) return;

      this.totalTime += dt;
      this.network.update(dt);

      if (this.state !== GAME_STATE.PLAYING) return;

      this.input.updateDialInteractions(this.network);

      if (this.network.allBalanced()) {
        this.holdTimer += dt;
        this.stability = Math.min(100, this.stability + CONFIG.STABILITY_RECOVERY_PER_SEC * dt);

        if (this.holdTimer >= this.network.levelDef.holdDuration) {
          const bonus = Math.round(250 + this.stability * 5);
          this.score += bonus;
          this.ui.levelCompleteSummary.textContent =
            `${this.network.levelDef.name} stabilized! +${bonus} points (Total: ${this.score}).`;
          this._setState(GAME_STATE.LEVEL_COMPLETE);
        }
      } else {
        this.holdTimer = Math.max(0, this.holdTimer - dt * 0.6);
        const badCount = this.network.countOutOfRange();
        this.stability = Math.max(0, this.stability - badCount * CONFIG.STABILITY_DRAIN_PER_BAD_NODE * dt);

        if (this.stability <= 0) {
          this.ui.gameOverSummary.textContent = `Final Score: ${this.score} · Reached Level ${this.levelIndex + 1}`;
          this._setState(GAME_STATE.GAME_OVER);
        }
      }

      this._syncHUD();
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    new Game();
  });
})();
