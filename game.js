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
    MAX_COLLISIONS: 6,
    STABILITY_DRAIN_PER_BAD_NODE: 6.5,
    STABILITY_RECOVERY_PER_SEC: 5.5,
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
      // setting in [0.1, 1.0]: conductance g = 1 / R
      this.setting = clamp(initialSetting, 0.1, 1.0);
      this.isHovered = false;
      this.isDragging = false;
      this.isSelected = false;
    }

    getResistance() {
      return 1 / this.setting;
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
  // 3.4 Energy Pod Sprite System (Distinct Designs + Collision/Objective Ready)
  // ---------------------------------------------------------------------------
  const POD_TYPES = Object.freeze({
    spore: { label: 'Spore', color: '#3ef0c8', core: '#ccfbf1', energyValue: 10, radius: 7.5 },
    amber: { label: 'Amber', color: '#fde68a', core: '#fffbeb', energyValue: 15, radius: 8.0 },
    prism: { label: 'Prism', color: '#c4b5fd', core: '#f5f3ff', energyValue: 20, radius: 8.5 },
    bloom: { label: 'Bloom', color: '#fb7185', core: '#fff1f2', energyValue: 25, radius: 8.0 },
  });
  const POD_TYPE_KEYS = Object.keys(POD_TYPES);

  let nextPodId = 1;

  class EnergyPod {
    constructor(typeKey, u = 0, phase = 0) {
      this.id = nextPodId++;
      this.type = POD_TYPES[typeKey] ? typeKey : 'spore';
      const spec = POD_TYPES[this.type];
      this.color = spec.color;
      this.core = spec.core;
      this.energyValue = spec.energyValue;
      this.radius = spec.radius;

      // Normalized progress along conveyor [0, 1] and tracked world coordinates
      this.u = clamp(u, 0, 1);
      this.x = 0;
      this.y = 0;
      this.vx = 0;
      this.vy = 0;
      this.pulsePhase = phase;
      this.rot = Math.random() * Math.PI * 2;

      // State flags for future collision detection & level objectives
      this.active = true;
      this.collected = false;
      this.lastCollisionKey = null;
    }

    update(dt, du, belt) {
      if (!this.active) return;
      const prevX = this.x;
      const prevY = this.y;

      this.u += du;
      if (this.u > 1) this.u -= 1;
      if (this.u < 0) this.u += 1;

      this.pulsePhase += dt * 4.2;
      this.rot += dt * (belt.dir * 1.4);

      const minX = belt.x + 16;
      const maxX = belt.x + belt.width - 16;
      const bob = Math.sin(this.pulsePhase) * 1.6;
      this.x = minX + clamp(this.u, 0, 1) * (maxX - minX);
      this.y = belt.y - 7 + bob;

      if (dt > 0) {
        this.vx = (this.x - prevX) / dt;
        this.vy = (this.y - prevY) / dt;
      }
    }

    getBounds() {
      return { x: this.x, y: this.y, radius: this.radius, type: this.type, id: this.id };
    }

    intersectsPoint(px, py) {
      return this.active && distSq(px, py, this.x, this.y) <= this.radius * this.radius;
    }

    intersectsCircle(cx, cy, cr) {
      if (!this.active) return false;
      const r = this.radius + cr;
      return distSq(cx, cy, this.x, this.y) <= r * r;
    }

    draw(ctx) {
      if (!this.active) return;
      const { x, y, radius, color, core, type } = this;
      const glow = 0.65 + 0.35 * Math.sin(this.pulsePhase * 1.3);

      ctx.save();
      // Soft bioluminescent halo
      const halo = ctx.createRadialGradient(x, y, 1, x, y, radius * 2.6);
      halo.addColorStop(0, color);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.24 + glow * 0.22;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, radius * 2.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.96;
      ctx.translate(x, y);

      if (type === 'spore') {
        // Orb with glowing nucleus and twin orbiting spore specks
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(-1.5, -1.5, radius * 0.42, 0, Math.PI * 2);
        ctx.fill();

        const ox = Math.cos(this.rot) * (radius + 2.5);
        const oy = Math.sin(this.rot) * (radius + 2.5);
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(ox, oy, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'amber') {
        // Hexagonal amber crystal pod
        ctx.rotate(this.rot * 0.25);
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          const px = Math.cos(a) * radius;
          const py = Math.sin(a) * radius;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.38, 0, Math.PI * 2);
        ctx.fill();
      } else if (type === 'prism') {
        // Diamond prism pod with crisp inner facet
        ctx.rotate(Math.sin(this.pulsePhase * 0.6) * 0.18);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, -radius * 1.15);
        ctx.lineTo(radius * 0.85, 0);
        ctx.lineTo(0, radius * 1.15);
        ctx.lineTo(-radius * 0.85, 0);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.moveTo(0, -radius * 0.52);
        ctx.lineTo(radius * 0.36, 0);
        ctx.lineTo(0, radius * 0.52);
        ctx.lineTo(-radius * 0.36, 0);
        ctx.closePath();
        ctx.fill();
      } else {
        // Bloom: 4-petal coral lotus bud
        ctx.rotate(this.rot * 0.4);
        ctx.fillStyle = color;
        for (let i = 0; i < 4; i++) {
          ctx.save();
          ctx.rotate((Math.PI / 2) * i);
          ctx.beginPath();
          ctx.ellipse(0, -radius * 0.48, radius * 0.38, radius * 0.62, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.36, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // 3.5 Conveyor Belt System (Energy Pod Transport)
  // ---------------------------------------------------------------------------
  class ConveyorBelt {
    constructor({ x, y, width, height = 16, dir = 1, speed = 40, podCount = 4, accent = '#3ef0c8', podTypes = null }) {
      this.x = x;
      this.y = y;
      this.width = width;
      this.height = height;
      this.dir = dir >= 0 ? 1 : -1;
      this.baseSpeed = speed;
      this.speed = speed;
      this.resistance = 1.0;
      this.accent = accent;
      this.treadOffset = 0;
      this.rollerAngle = 0;
      this.jammed = false;
      this.jamTimer = 0;

      const count = Math.max(2, podCount);
      const types = podTypes && podTypes.length ? podTypes : POD_TYPE_KEYS;
      this.pods = Array.from({ length: count }, (_, i) => {
        const typeKey = types[i % types.length];
        const pod = new EnergyPod(typeKey, i / count, i * 1.3 + Math.random() * 0.8);
        pod.update(0, 0, this);
        return pod;
      });
    }

    applyResistance(resistance) {
      const r = clamp(resistance, 1.0, 10.0);
      this.resistance = r;
      // Consistent gameplay formula: speed = baseSpeed / resistance
      this.speed = this.baseSpeed / r;
    }

    jam(duration = 1.6) {
      this.jammed = true;
      this.jamTimer = duration;
    }

    getActivePods() {
      return this.pods.filter((p) => p.active);
    }

    update(dt) {
      if (this.jammed) {
        this.jamTimer -= dt;
        if (this.jamTimer <= 0) {
          this.jammed = false;
          this.jamTimer = 0;
        }
        return;
      }
      const spacing = 22;
      const move = this.speed * dt;
      this.treadOffset = (this.treadOffset + move * this.dir) % spacing;
      if (this.treadOffset < 0) this.treadOffset += spacing;

      const rollerRadius = this.height * 0.5;
      this.rollerAngle += (move / rollerRadius) * this.dir;

      const pathLen = Math.max(1, this.width - 32);
      const du = (move / pathLen) * this.dir;

      for (const pod of this.pods) {
        pod.update(dt, du, this);
      }
    }

    draw(ctx) {
      const { x, y, width, height, dir, accent } = this;
      const r = height * 0.5;
      const spacing = 22;

      ctx.save();
      // Housing track
      ctx.fillStyle = this.jammed ? '#2a1218' : '#112229';
      ctx.strokeStyle = this.jammed ? '#fb7185' : 'rgba(94, 234, 212, 0.28)';
      ctx.lineWidth = this.jammed ? 2.4 : 1.6;
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, r);
      ctx.fill();
      ctx.stroke();

      if (this.jammed) {
        ctx.fillStyle = '#fb7185';
        ctx.font = '800 9px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('HALTED', x + width * 0.5, y - 18);
      }

      // Clip interior so treads stay strictly inside the designated belt path
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x + 2, y + 2, width - 4, height - 4, r - 2);
      ctx.clip();

      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = 2;
      for (let tx = x + this.treadOffset - spacing; tx < x + width + spacing; tx += spacing) {
        ctx.beginPath();
        ctx.moveTo(tx - 3 * dir, y + 4);
        ctx.lineTo(tx + 3 * dir, y + r);
        ctx.lineTo(tx - 3 * dir, y + height - 4);
        ctx.stroke();
      }
      ctx.restore();

      // Rotating end rollers
      for (const rx of [x + r, x + width - r]) {
        ctx.fillStyle = '#1c3640';
        ctx.beginPath();
        ctx.arc(rx, y + r, r - 2.5, 0, Math.PI * 2);
        ctx.fill();

        const spokeX = Math.cos(this.rollerAngle) * (r - 4.5);
        const spokeY = Math.sin(this.rollerAngle) * (r - 4.5);
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(rx - spokeX, y + r - spokeY);
        ctx.lineTo(rx + spokeX, y + r + spokeY);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Direction indicator badge centered underneath the belt
      const midX = x + width * 0.5;
      const indY = y + height + 9;
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(midX - 10 * dir, indY);
      ctx.lineTo(midX + 10 * dir, indY);
      ctx.lineTo(midX + 5 * dir, indY - 3.5);
      ctx.moveTo(midX + 10 * dir, indY);
      ctx.lineTo(midX + 5 * dir, indY + 3.5);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Draw colorful EnergyPod sprites riding strictly inside belt bounds
      for (const pod of this.pods) {
        pod.draw(ctx);
      }
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // 3.6 Rhythm Cycle & Color-Coded Barrier Phases
  // ---------------------------------------------------------------------------
  const BARRIER_PHASES = Object.freeze([
    { key: 'red', label: 'RED BARRIER', color: '#fb7185', desc: 'Surge Gate' },
    { key: 'amber', label: 'AMBER BARRIER', color: '#fbbf24', desc: 'Shift Prism' },
    { key: 'cyan', label: 'CYAN BARRIER', color: '#22d3ee', desc: 'Harmony Veil' },
  ]);

  class RhythmCycle {
    constructor(bpm = 96, beatsPerPhase = 4) {
      this.bpm = bpm;
      this.beatsPerPhase = beatsPerPhase;
      this.beatDuration = 60 / bpm;
      this.intervalPattern = [1.0];
      this.patternIndex = 0;
      this.beatElapsed = 0;
      this.currentInterval = this.beatDuration;
      this.elapsed = 0;
      this.beatIndex = 0;
      this.beatPhase = 0;
      this.beatPulse = 0;
      this.phaseIndex = 0;
      this.phaseBeat = 0;
      this.phaseTransition = 0;
      this.feedback = null; // { label, color, age, duration }
      this.combo = 0;
    }

    setPace(bpm, beatsPerPhase, intervalPattern = [1.0]) {
      this.bpm = bpm;
      this.beatsPerPhase = beatsPerPhase;
      this.beatDuration = 60 / bpm;
      this.intervalPattern = intervalPattern.length ? intervalPattern : [1.0];
      this.patternIndex = 0;
      this.beatElapsed = 0;
      this.currentInterval = this.beatDuration * this.intervalPattern[0];
      this.phaseBeat = this.beatIndex % this.beatsPerPhase;
      this.phaseIndex = Math.floor(this.beatIndex / this.beatsPerPhase) % BARRIER_PHASES.length;
    }

    getCurrentPhase() {
      return BARRIER_PHASES[this.phaseIndex % BARRIER_PHASES.length];
    }

    getNextPhase() {
      return BARRIER_PHASES[(this.phaseIndex + 1) % BARRIER_PHASES.length];
    }

    getPhaseTimeRemaining() {
      const beatsLeft = Math.max(0, this.beatsPerPhase - this.phaseBeat - this.beatPhase);
      return beatsLeft * this.currentInterval;
    }

    update(dt) {
      this.elapsed += dt;
      this.beatElapsed += dt;

      if (this.beatElapsed >= this.currentInterval) {
        this.beatElapsed -= this.currentInterval;
        const prevPhase = this.phaseIndex;
        this.beatIndex += 1;
        this.beatPulse = 1.0;
        this.patternIndex = (this.patternIndex + 1) % this.intervalPattern.length;
        this.currentInterval = this.beatDuration * this.intervalPattern[this.patternIndex];
        this.phaseBeat = this.beatIndex % this.beatsPerPhase;
        this.phaseIndex = Math.floor(this.beatIndex / this.beatsPerPhase) % BARRIER_PHASES.length;
        if (this.phaseIndex !== prevPhase) {
          this.phaseTransition = 1.0;
        }
      }

      this.beatPhase = clamp(this.beatElapsed / Math.max(0.05, this.currentInterval), 0, 1);
      this.beatPulse = Math.max(0, this.beatPulse - dt * 3.4);
      this.phaseTransition = Math.max(0, this.phaseTransition - dt * 2.2);

      if (this.feedback) {
        this.feedback.age += dt;
        if (this.feedback.age >= this.feedback.duration) {
          this.feedback = null;
        }
      }
    }

    evaluateTiming() {
      // Distance to nearest beat peak (0 = just after, 1 = just before)
      const dist = Math.min(this.beatPhase, 1 - this.beatPhase);
      if (dist <= 0.16) {
        this.combo += 1;
        this.feedback = { label: `PERFECT!`, color: '#fde68a', age: 0, duration: 0.72 };
        return { grade: 'PERFECT', multiplier: 1.5, bonus: 40 + Math.min(this.combo, 8) * 5 };
      }
      if (dist <= 0.32) {
        this.combo += 1;
        this.feedback = { label: `GOOD`, color: '#3ef0c8', age: 0, duration: 0.62 };
        return { grade: 'GOOD', multiplier: 1.2, bonus: 15 };
      }
      this.combo = 0;
      const hint = this.beatPhase < 0.5 ? 'LATE' : 'EARLY';
      this.feedback = { label: hint, color: '#fb7185', age: 0, duration: 0.55 };
      return { grade: 'OFF', multiplier: 1.0, bonus: 0 };
    }
  }

  // ---------------------------------------------------------------------------
  // 3.7 Moving Dormant Spore Dead-Ends (Level 2+ Obstacles)
  // ---------------------------------------------------------------------------
  class DormantSporeObstacle {
    constructor({ ax, ay, bx, by, radius = 19, idleTime = 2.6, warnTime = 0.9, moveTime = 1.4, phase = 0 }) {
      this.ax = ax;
      this.ay = ay;
      this.bx = bx;
      this.by = by;
      this.x = ax;
      this.y = ay;
      this.radius = radius;
      this.idleTime = idleTime;
      this.warnTime = warnTime;
      this.moveTime = moveTime;
      this.state = 'idle'; // 'idle' | 'warning' | 'moving'
      this.stateTimer = phase;
      this.atB = false;
      this.pulse = 0;
    }

    update(dt) {
      this.pulse += dt * 4.5;
      this.stateTimer += dt;

      if (this.state === 'idle') {
        this.x = this.atB ? this.bx : this.ax;
        this.y = this.atB ? this.by : this.ay;
        if (this.stateTimer >= this.idleTime) {
          this.state = 'warning';
          this.stateTimer = 0;
        }
      } else if (this.state === 'warning') {
        if (this.stateTimer >= this.warnTime) {
          this.state = 'moving';
          this.stateTimer = 0;
        }
      } else if (this.state === 'moving') {
        const t = clamp(this.stateTimer / this.moveTime, 0, 1);
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const fromX = this.atB ? this.bx : this.ax;
        const fromY = this.atB ? this.by : this.ay;
        const toX = this.atB ? this.ax : this.bx;
        const toY = this.atB ? this.ay : this.by;
        this.x = lerp(fromX, toX, eased);
        this.y = lerp(fromY, toY, eased);
        if (t >= 1) {
          this.atB = !this.atB;
          this.state = 'idle';
          this.stateTimer = 0;
        }
      }
    }

    draw(ctx) {
      const { x, y, radius, state } = this;
      const warnGlow = state === 'warning' ? 0.5 + 0.5 * Math.sin(this.pulse * 4) : 0;

      ctx.save();
      // Path rail showing where the dormant spore travels
      ctx.strokeStyle = state === 'warning' ? 'rgba(251, 113, 133, 0.5)' : 'rgba(196, 181, 253, 0.22)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 6]);
      ctx.beginPath();
      ctx.moveTo(this.ax, this.ay);
      ctx.lineTo(this.bx, this.by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Warning ring before moving
      if (state === 'warning') {
        ctx.strokeStyle = `rgba(253, 230, 138, ${0.45 + warnGlow * 0.5})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(x, y, radius + 8 + warnGlow * 5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#fde68a';
        ctx.font = '800 9px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('SHIFTING!', x, y - radius - 14);
      }

      // Outer dormant aura
      const aura = ctx.createRadialGradient(x, y, 4, x, y, radius * 1.9);
      aura.addColorStop(0, 'rgba(192, 132, 252, 0.38)');
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(x, y, radius * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // Core dark spore shell
      ctx.fillStyle = '#1d1226';
      ctx.strokeStyle = state === 'warning' ? '#fde68a' : '#c084fc';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Inner X dead-end emblem
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x - 6, y - 6);
      ctx.lineTo(x + 6, y + 6);
      ctx.moveTo(x + 6, y - 6);
      ctx.lineTo(x - 6, y + 6);
      ctx.stroke();
      ctx.restore();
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

    playBeatPulse(isAccent = false) {
      this.playChime(isAccent ? 146.83 : 110, 0.09, isAccent ? 0.055 : 0.032);
    }

    playBarrierShift(phaseKey) {
      const freq = phaseKey === 'red' ? 293.66 : phaseKey === 'amber' ? 369.99 : 440;
      this.playChime(freq, 0.16, 0.045);
    }

    playCollision() {
      this.playChime(130.81, 0.24, 0.09);
    }

    playDelivery() {
      this.playChime(659.25, 0.18, 0.065);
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
      this.conveyors = [];
      this.sporeObstacles = [];
      this.configureConveyorsForLevel(0);
      this.collisionEffects = [];
      this.resize();
    }

    configureConveyorsForLevel(levelIndex) {
      if (levelIndex === 0) {
        // Level 1: calm tutorial room with only 2 slow-moving conveyor belts and no dead-ends
        this.conveyors = [
          new ConveyorBelt({ x: 185, y: 632, width: 320, dir: 1, speed: 26, podCount: 3, accent: '#3ef0c8' }),
          new ConveyorBelt({ x: 775, y: 632, width: 320, dir: -1, speed: 26, podCount: 3, accent: '#c4b5fd' }),
        ];
        this.sporeObstacles = [];
      } else {
        this.conveyors = [
          new ConveyorBelt({ x: 140, y: 72, width: 280, dir: 1, speed: 40, podCount: 4, accent: '#3ef0c8' }),
          new ConveyorBelt({ x: 860, y: 72, width: 280, dir: -1, speed: 32, podCount: 4, accent: '#c4b5fd' }),
          new ConveyorBelt({ x: 175, y: 628, width: 290, dir: 1, speed: 44, podCount: 4, accent: '#3ef0c8' }),
          new ConveyorBelt({ x: 505, y: 668, width: 270, dir: 1, speed: 26, podCount: 3, accent: '#fde68a' }),
          new ConveyorBelt({ x: 815, y: 628, width: 290, dir: -1, speed: 48, podCount: 4, accent: '#a78bfa' }),
        ];
        // Moving dormant spore dead-ends introduced in Level 2+ with generous warning time
        this.sporeObstacles = [
          new DormantSporeObstacle({ ax: 245, ay: 622, bx: 405, by: 622, radius: 16, idleTime: 3.0, warnTime: 1.1, moveTime: 1.6, phase: 0.2 }),
          new DormantSporeObstacle({ ax: 890, ay: 622, bx: 1030, by: 622, radius: 16, idleTime: 3.0, warnTime: 1.1, moveTime: 1.6, phase: 1.8 }),
        ];
      }
    }

    spawnCollisionEffect(x, y, color = '#fb7185') {
      this.collisionEffects.push({ x, y, color, age: 0, duration: 0.45 });
    }

    updateEnvironment(dt, network = null) {
      if (network && network.targets && network.targets.length > 0) {
        // Connect each conveyor belt to its nearest rheostat dial and apply resistance formula
        for (const belt of this.conveyors) {
          const bx = belt.dir > 0 ? belt.x + belt.width - 14 : belt.x + 14;
          const by = belt.y + belt.height * 0.5;
          let nearestDial = network.targets[0].dial;
          let bestDist = distSq(bx, by, nearestDial.x, nearestDial.y);
          for (let i = 1; i < network.targets.length; i++) {
            const d = network.targets[i].dial;
            const dist = distSq(bx, by, d.x, d.y);
            if (dist < bestDist) {
              bestDist = dist;
              nearestDial = d;
            }
          }
          belt.applyResistance(nearestDial.getResistance());
        }
      }
      for (const belt of this.conveyors) {
        belt.update(dt);
      }
      for (const obs of this.sporeObstacles) {
        obs.update(dt);
      }
      for (let i = this.collisionEffects.length - 1; i >= 0; i--) {
        const fx = this.collisionEffects[i];
        fx.age += dt;
        if (fx.age >= fx.duration) {
          this.collisionEffects.splice(i, 1);
        }
      }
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

    render(network, time, isMenu = false, rhythm = null) {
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
      this._drawGroveEnvironment(ctx, time, isMenu);
      if (isMenu) {
        this._drawMenuGrove(ctx, time);
      } else {
        this._drawConveyorBridges(ctx, network, time);
        this._drawCrossLinks(ctx, network, time);
        if (rhythm) this._drawBarrierPhase(ctx, rhythm, time);
        this._drawFilaments(ctx, network);
        this._drawSource(ctx, network, time, rhythm);
        this._drawTargetsAndDials(ctx, network);
        this._drawCollisionEffects(ctx);
        if (rhythm) this._drawRhythmBar(ctx, rhythm);
        if (network.levelDef.name === 'First Tendrils' && this._tutorialState) {
          this._drawTutorialHint(ctx, this._tutorialState);
        }
        if (this._objectives && this._objectives.length) {
          this._drawObjectivesCard(ctx, this._objectives);
        }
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

    _drawGroveEnvironment(ctx, time, isMenu) {
      const w = CONFIG.LOGICAL_WIDTH;
      const h = CONFIG.LOGICAL_HEIGHT;
      const beat = 0.5 + 0.5 * Math.sin(time * 2.1);

      // Atmospheric volumetric light shafts from the upper cavern
      ctx.save();
      const shafts = [
        { x: 260, topW: 90, botW: 250, alpha: 0.055 },
        { x: 640, topW: 130, botW: 360, alpha: 0.065 },
        { x: 1020, topW: 85, botW: 230, alpha: 0.05 },
      ];
      for (let i = 0; i < shafts.length; i++) {
        const s = shafts[i];
        const shimmer = 0.75 + 0.25 * Math.sin(time * 0.7 + i * 1.9);
        const grad = ctx.createLinearGradient(s.x, 0, s.x, h * 0.85);
        grad.addColorStop(0, `rgba(94, 234, 212, ${s.alpha * shimmer})`);
        grad.addColorStop(0.55, `rgba(196, 181, 253, ${s.alpha * 0.35 * shimmer})`);
        grad.addColorStop(1, 'rgba(9, 17, 20, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(s.x - s.topW * 0.5, 0);
        ctx.lineTo(s.x + s.topW * 0.5, 0);
        ctx.lineTo(s.x + s.botW * 0.5, h);
        ctx.lineTo(s.x - s.botW * 0.5, h);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Interconnected background hyphae web (subtle behind gameplay)
      const webLines = [
        [0, 190, 220, 130, 380, 260, 560, 180],
        [560, 180, 740, 110, 910, 240, 1280, 160],
        [140, 560, 340, 480, 520, 590, 760, 520],
        [760, 520, 940, 460, 1110, 580, 1280, 500],
        [320, 120, 420, 310, 360, 460, 490, 620],
        [940, 140, 860, 320, 920, 460, 810, 620],
      ];
      ctx.save();
      ctx.globalAlpha = isMenu ? 0.24 : 0.14;
      for (let i = 0; i < webLines.length; i++) {
        const l = webLines[i];
        ctx.strokeStyle = i % 2 === 0 ? '#3ef0c8' : '#a78bfa';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(l[0], l[1]);
        ctx.bezierCurveTo(l[2], l[3], l[4], l[5], l[6], l[7]);
        ctx.stroke();

        // Traveling tiny bioluminescent pulse
        const t = (time * (0.14 + i * 0.025) + i * 0.31) % 1;
        const p = cubicBezierPoint(
          { x: l[0], y: l[1] },
          { x: l[2], y: l[3] },
          { x: l[4], y: l[5] },
          { x: l[6], y: l[7] },
          t
        );
        ctx.fillStyle = '#fde68a';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Fungal pillar / spire structures on far left and right
      const drawSpire = (baseX, baseY, height, width, flip = 1) => {
        ctx.save();
        ctx.fillStyle = '#0c181d';
        ctx.beginPath();
        ctx.moveTo(baseX - width * 0.55, baseY);
        ctx.quadraticCurveTo(baseX - width * 0.25 * flip, baseY - height * 0.55, baseX - width * 0.18, baseY - height);
        ctx.lineTo(baseX + width * 0.22, baseY - height);
        ctx.quadraticCurveTo(baseX + width * 0.35 * flip, baseY - height * 0.5, baseX + width * 0.6, baseY);
        ctx.closePath();
        ctx.fill();

        // Shelf fungi brackets on the spire
        const shelves = [0.28, 0.5, 0.72];
        for (let i = 0; i < shelves.length; i++) {
          const sy = baseY - height * shelves[i];
          const sr = width * (0.48 - i * 0.08);
          ctx.fillStyle = i % 2 === 0 ? 'rgba(62, 240, 200, 0.22)' : 'rgba(196, 181, 253, 0.2)';
          ctx.beginPath();
          ctx.ellipse(baseX + flip * width * 0.22, sy, sr, 9, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };
      drawSpire(64, h, 470, 92, 1);
      drawSpire(w - 58, h, 500, 98, -1);

      // Level 2+ deeper fungal grove structures: swaying spore lanterns & secondary arches
      if (!isMenu && this.conveyors.length >= 4) {
        const lanterns = [
          { x: 360, len: 105, hue: '#3ef0c8', phase: 0.4 },
          { x: 640, len: 86, hue: '#fde68a', phase: 1.8 },
          { x: 920, len: 112, hue: '#c4b5fd', phase: 3.1 },
        ];
        ctx.save();
        for (const lt of lanterns) {
          const sway = Math.sin(time * 0.9 + lt.phase) * 10;
          const bx = lt.x + sway;
          const by = lt.len;
          ctx.strokeStyle = 'rgba(94, 234, 212, 0.22)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(lt.x, 0);
          ctx.quadraticCurveTo(lt.x + sway * 0.4, by * 0.5, bx, by);
          ctx.stroke();

          const halo = ctx.createRadialGradient(bx, by, 2, bx, by, 30);
          halo.addColorStop(0, lt.hue);
          halo.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.globalAlpha = 0.22 + beat * 0.14;
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(bx, by, 30, 0, Math.PI * 2);
          ctx.fill();

          ctx.globalAlpha = 0.85;
          ctx.fillStyle = lt.hue;
          ctx.beginPath();
          ctx.arc(bx, by, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Glowing underground roots arching from the ceiling
      const roots = [
        [150, 0, 195, 110, 130, 200, 205, 290],
        [430, 0, 410, 75, 470, 130, 445, 190],
        [850, 0, 880, 70, 820, 135, 845, 195],
        [1130, 0, 1085, 115, 1150, 210, 1075, 300],
      ];
      ctx.save();
      ctx.lineCap = 'round';
      for (const r of roots) {
        ctx.strokeStyle = '#112026';
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(r[0], r[1]);
        ctx.bezierCurveTo(r[2], r[3], r[4], r[5], r[6], r[7]);
        ctx.stroke();

        ctx.strokeStyle = `rgba(94, 234, 212, ${0.12 + beat * 0.1})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(r[0], r[1]);
        ctx.bezierCurveTo(r[2], r[3], r[4], r[5], r[6], r[7]);
        ctx.stroke();
      }
      ctx.restore();

      // Stratified underground soil layers at the bottom
      const layers = [
        { y: 618, amp: 14, freq: 0.006, color: '#0f1d22' },
        { y: 650, amp: 12, freq: 0.0085, color: '#0b1519' },
        { y: 682, amp: 9, freq: 0.011, color: '#070e12' },
      ];
      for (let i = 0; i < layers.length; i++) {
        const ly = layers[i];
        ctx.fillStyle = ly.color;
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 32) {
          const wave = Math.sin(x * ly.freq + i * 1.4) * ly.amp + Math.cos(x * ly.freq * 2.1) * (ly.amp * 0.35);
          ctx.lineTo(x, ly.y + wave);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
      }

      // Animated subterranean conveyor belts carrying fungal energy pods
      for (const belt of this.conveyors) {
        belt.draw(ctx);
      }
      // Level 2+ moving dormant spore dead-ends
      for (const obs of this.sporeObstacles) {
        obs.draw(ctx);
      }

      // Ambient glowing mushroom clusters along the soil edge (only during gameplay; menu draws larger hero ones)
      if (!isMenu) {
        const clusters = [
          { x: 112, y: 650, h: 46, r: 22, hue: '#3ef0c8', p: 0.4 },
          { x: 152, y: 656, h: 30, r: 14, hue: '#c4b5fd', p: 1.7 },
          { x: 640, y: 678, h: 38, r: 18, hue: '#fde68a', p: 2.3 },
          { x: 1138, y: 656, h: 48, r: 23, hue: '#c4b5fd', p: 0.9 },
          { x: 1178, y: 648, h: 32, r: 15, hue: '#3ef0c8', p: 2.8 },
        ];
        for (const m of clusters) {
          const glow = 0.5 + 0.5 * Math.sin(time * 2.2 + m.p);
          const capY = m.y - m.h;
          ctx.save();
          const halo = ctx.createRadialGradient(m.x, capY, 2, m.x, capY, m.r * 2.2);
          halo.addColorStop(0, m.hue);
          halo.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.globalAlpha = 0.14 + glow * 0.12;
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(m.x, capY, m.r * 2.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.globalAlpha = 0.9;
          ctx.fillStyle = '#182b30';
          ctx.fillRect(m.x - m.r * 0.16, capY + 2, m.r * 0.32, m.h - 2);

          ctx.fillStyle = m.hue;
          ctx.beginPath();
          ctx.arc(m.x, capY + 4, m.r, Math.PI, 0, false);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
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

    _drawConveyorBridges(ctx, network, time) {
      if (!this.conveyors || !this.conveyors.length) return;
      const src = network.source;
      const targets = network.targets;

      // Link each conveyor belt midpoint/endpoint to the nearest control point (source or dial)
      for (let i = 0; i < this.conveyors.length; i++) {
        const b = this.conveyors[i];
        const anchor = {
          x: b.dir > 0 ? b.x + b.width - 14 : b.x + 14,
          y: b.y + b.height * 0.5,
        };

        // Pick closest node: source or a rheostat dial
        let end = src;
        let activeHighlight = false;
        let flowFactor = 0.65;
        let bestDist = distSq(anchor.x, anchor.y, src.x, src.y);

        for (const node of targets) {
          const d = distSq(anchor.x, anchor.y, node.dial.x, node.dial.y);
          if (d < bestDist) {
            bestDist = d;
            end = node.dial;
            activeHighlight = node.dial.isHovered || node.dial.isDragging;
            flowFactor = 0.4 + node.dial.setting * 0.8;
          }
        }

        const midX = lerp(anchor.x, end.x, 0.5);
        const cp1 = { x: anchor.x, y: lerp(anchor.y, end.y, 0.45) };
        const cp2 = { x: midX, y: lerp(anchor.y, end.y, 0.78) };

        ctx.save();
        ctx.lineCap = 'round';
        // Sheath
        ctx.strokeStyle = 'rgba(18, 38, 44, 0.85)';
        ctx.lineWidth = activeHighlight ? 7 : 5;
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
        ctx.stroke();

        // Glowing organic core
        ctx.strokeStyle = activeHighlight ? '#fde68a' : b.accent;
        ctx.globalAlpha = activeHighlight ? 0.65 : 0.28;
        ctx.lineWidth = activeHighlight ? 2.8 : 2.0;
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
        ctx.stroke();

        // Moving energy particles along bridge
        const count = 3;
        for (let k = 0; k < count; k++) {
          const t = (time * (0.2 + flowFactor * 0.22) + k / count + i * 0.17) % 1;
          const pt = cubicBezierPoint(anchor, cp1, cp2, end, t);
          ctx.globalAlpha = activeHighlight ? 0.95 : 0.75;
          ctx.fillStyle = activeHighlight ? '#fde68a' : b.accent;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, activeHighlight ? 3.2 : 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    _drawCrossLinks(ctx, network, time) {
      const targets = network.targets;
      if (targets.length < 2) return;

      // Subtle living cross-links between adjacent rheostat control points
      for (let i = 0; i < targets.length - 1; i++) {
        const a = targets[i].dial;
        const b = targets[i + 1].dial;
        const isActive = a.isHovered || a.isDragging || b.isHovered || b.isDragging;
        const midX = lerp(a.x, b.x, 0.5) + (i % 2 === 0 ? -36 : 36);
        const midY = lerp(a.y, b.y, 0.5);

        ctx.save();
        ctx.setLineDash([6, 8]);
        ctx.lineDashOffset = -time * 24;
        ctx.strokeStyle = isActive ? '#fde68a' : '#5eead4';
        ctx.globalAlpha = isActive ? 0.55 : 0.2;
        ctx.lineWidth = isActive ? 2.4 : 1.6;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(midX, midY, b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Energy bead oscillating across the cross-link
        const u = 0.5 + 0.5 * Math.sin(time * (1.2 + i * 0.2));
        const inv = 1 - u;
        const px = inv * inv * a.x + 2 * inv * u * midX + u * u * b.x;
        const py = inv * inv * a.y + 2 * inv * u * midY + u * u * b.y;
        ctx.globalAlpha = isActive ? 0.95 : 0.6;
        ctx.fillStyle = isActive ? '#fde68a' : '#c4b5fd';
        ctx.beginPath();
        ctx.arc(px, py, isActive ? 3.2 : 2.3, 0, Math.PI * 2);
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

    _drawObjectivesCard(ctx, objectives) {
      const x = 18;
      const y = 62;
      const w = 228;
      const rowH = 30;
      const h = 24 + objectives.length * rowH;

      ctx.save();
      ctx.fillStyle = 'rgba(7, 15, 19, 0.78)';
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.25)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fde68a';
      ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('OBJECTIVES', x + 12, y + 13);

      objectives.forEach((obj, i) => {
        const ry = y + 26 + i * rowH;
        const pct = Math.max(0, Math.min(1, obj.current / obj.target));
        const flash = obj.flashTimer > 0 ? obj.flashTimer : 0;

        // Label
        ctx.fillStyle = obj.done ? '#3ef0c8' : '#e6f4f1';
        ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${obj.done ? '✓' : '○'} ${obj.label}`, x + 12, ry + 6);

        // Reward / progress text
        ctx.fillStyle = obj.done ? '#3ef0c8' : '#8fb1aa';
        ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(obj.done ? `+${obj.reward}` : obj.display, x + w - 12, ry + 6);

        // Mini progress bar
        ctx.fillStyle = 'rgba(255,255,255,0.1)';
        ctx.beginPath();
        ctx.roundRect(x + 12, ry + 15, w - 24, 4, 2);
        ctx.fill();

        ctx.fillStyle = obj.done ? '#3ef0c8' : flash > 0 ? '#fde68a' : '#2dd4bf';
        ctx.beginPath();
        ctx.roundRect(x + 12, ry + 15, (w - 24) * pct, 4, 2);
        ctx.fill();
      });
      ctx.restore();
    }

    _drawTutorialHint(ctx, tut) {
      const cx = CONFIG.LOGICAL_WIDTH * 0.5;
      const y = 104;
      const done = tut.completed;
      const steps = [
        'STEP 1/4: Drag a dial, use sliders, or press ↑/↓ to adjust resistance (Ω).',
        'STEP 2/4: Shift resistance further to see the conveyor belt speed respond!',
        'STEP 3/4: Watch the glowing barrier change between RED, AMBER & CYAN.',
        'STEP 4/4: Adjust resistance as the beat markers meet the center diamond!',
      ];
      const text = done ? 'TUTORIAL COMPLETE! Balance both nodes to clear Level 1.' : steps[tut.step] || steps[0];

      ctx.save();
      ctx.fillStyle = done ? 'rgba(12, 38, 34, 0.88)' : 'rgba(7, 15, 19, 0.82)';
      ctx.strokeStyle = done ? '#3ef0c8' : 'rgba(253, 230, 138, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(cx - 295, y - 14, 590, 28, 14);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = done ? '#3ef0c8' : '#fde68a';
      ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cx, y + 0.5);
      ctx.restore();
    }

    _drawCollisionEffects(ctx) {
      for (const fx of this.collisionEffects) {
        const p = fx.age / fx.duration;
        const r = 8 + p * 34;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - p);
        ctx.strokeStyle = fx.color;
        ctx.lineWidth = 3.5 * (1 - p) + 1;
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    _drawBarrierPhase(ctx, rhythm, time) {
      const phase = rhythm.getCurrentPhase();
      const nextPhase = rhythm.getNextPhase();
      const pulse = rhythm.beatPulse;
      const trans = rhythm.phaseTransition || 0;
      const timeLeft = rhythm.getPhaseTimeRemaining();
      const x = CONFIG.LOGICAL_WIDTH * 0.5 + 150;
      const topY = 128;
      const botY = 588;

      ctx.save();
      // Phase-transition shockwave column flash
      if (trans > 0) {
        const flashW = 48 + (1 - trans) * 90;
        const flash = ctx.createLinearGradient(x - flashW, 0, x + flashW, 0);
        flash.addColorStop(0, 'rgba(0,0,0,0)');
        flash.addColorStop(0.5, phase.color);
        flash.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = trans * 0.34;
        ctx.fillStyle = flash;
        ctx.fillRect(x - flashW, topY - 12, flashW * 2, botY - topY + 24);
      }

      // Ambient tinted barrier column glow
      const glow = ctx.createLinearGradient(x - 44, 0, x + 44, 0);
      glow.addColorStop(0, 'rgba(0,0,0,0)');
      glow.addColorStop(0.5, phase.color);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.08 + pulse * 0.1 + trans * 0.14;
      ctx.fillStyle = glow;
      ctx.fillRect(x - 44, topY, 88, botY - topY);

      // Active barrier countdown badge above the column
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = 'rgba(7, 15, 19, 0.86)';
      ctx.strokeStyle = timeLeft < 0.7 ? nextPhase.color : phase.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(x - 52, topY - 26, 104, 20, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = phase.color;
      ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${phase.key.toUpperCase()} · ${timeLeft.toFixed(1)}s`, x, topY - 15.5);

      ctx.strokeStyle = phase.color;
      ctx.globalAlpha = 0.5 + pulse * 0.35 + trans * 0.15;

      if (phase.key === 'red') {
        // Surge Gate: twin vertical pulsing plasma bars with horizontal ticks
        ctx.lineWidth = 3.5;
        for (const ox of [-10, 10]) {
          ctx.beginPath();
          ctx.moveTo(x + ox, topY);
          ctx.lineTo(x + ox, botY);
          ctx.stroke();
        }
        ctx.lineWidth = 2;
        for (let y = topY + 20; y < botY; y += 36) {
          const shift = Math.sin(time * 6 + y * 0.08) * 4;
          ctx.beginPath();
          ctx.moveTo(x - 10, y + shift);
          ctx.lineTo(x + 10, y - shift);
          ctx.stroke();
        }
      } else if (phase.key === 'amber') {
        // Shift Prism: rotating amber diamonds stacked vertically
        ctx.lineWidth = 2.4;
        for (let y = topY + 28; y < botY; y += 48) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(time * 1.4 + y * 0.02);
          const r = 13 + pulse * 3;
          ctx.beginPath();
          ctx.moveTo(0, -r);
          ctx.lineTo(r, 0);
          ctx.lineTo(0, r);
          ctx.lineTo(-r, 0);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // Harmony Veil: smooth undulating cyan energy waves
        ctx.lineWidth = 2.6;
        for (const ox of [-8, 0, 8]) {
          ctx.beginPath();
          for (let y = topY; y <= botY; y += 14) {
            const wx = x + ox + Math.sin(y * 0.03 - time * 4 + ox) * 8;
            if (y === topY) ctx.moveTo(wx, y);
            else ctx.lineTo(wx, y);
          }
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    _drawRhythmBar(ctx, rhythm) {
      const cx = CONFIG.LOGICAL_WIDTH * 0.5;
      const y = 34;
      const halfW = 130;
      const pulse = rhythm.beatPulse;

      ctx.save();
      // Track pill background
      ctx.fillStyle = 'rgba(7, 15, 19, 0.78)';
      ctx.strokeStyle = `rgba(94, 234, 212, ${0.28 + pulse * 0.45})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(cx - halfW - 14, y - 14, (halfW + 14) * 2, 28, 14);
      ctx.fill();
      ctx.stroke();

      // Center guide line
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - halfW, y);
      ctx.lineTo(cx + halfW, y);
      ctx.stroke();

      // Incoming beat markers gliding from both sides toward center diamond
      const travel = 1 - rhythm.beatPhase;
      for (const side of [-1, 1]) {
        const mx = cx + side * travel * halfW;
        const alpha = 0.35 + (1 - travel) * 0.65;
        ctx.fillStyle = `rgba(62, 240, 200, ${alpha})`;
        ctx.beginPath();
        ctx.arc(mx, y, 4.5 + (1 - travel) * 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Center target diamond pulsing on beat
      const dr = 8 + pulse * 4;
      ctx.fillStyle = pulse > 0.4 ? '#fde68a' : '#3ef0c8';
      ctx.beginPath();
      ctx.moveTo(cx, y - dr);
      ctx.lineTo(cx + dr, y);
      ctx.lineTo(cx, y + dr);
      ctx.lineTo(cx - dr, y);
      ctx.closePath();
      ctx.fill();

      // Current Barrier Phase badge directly beneath the rhythm track
      const phase = rhythm.getCurrentPhase();
      const nextPhase = rhythm.getNextPhase();
      const timeLeft = rhythm.getPhaseTimeRemaining();
      const py = y + 26;
      const badgeW = 220;
      ctx.fillStyle = 'rgba(7, 15, 19, 0.82)';
      ctx.strokeStyle = rhythm.phaseTransition > 0.25 ? '#ffffff' : phase.color;
      ctx.lineWidth = rhythm.phaseTransition > 0.25 ? 2.2 : 1.4;
      ctx.beginPath();
      ctx.roundRect(cx - badgeW * 0.5, py - 11, badgeW, 22, 11);
      ctx.fill();
      ctx.stroke();

      // Glowing color indicator dot
      ctx.fillStyle = phase.color;
      ctx.beginPath();
      ctx.arc(cx - badgeW * 0.5 + 14, py, 4.4 + pulse * 1.3, 0, Math.PI * 2);
      ctx.fill();

      // Phase label + countdown timer
      ctx.fillStyle = phase.color;
      ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${phase.label}  ${timeLeft.toFixed(1)}s`, cx - badgeW * 0.5 + 25, py + 0.5);

      // Phase beat progress pips
      const pipCount = rhythm.beatsPerPhase;
      const pipsRight = cx + badgeW * 0.5 - 26;
      for (let i = 0; i < pipCount; i++) {
        const px = pipsRight - (pipCount - 1 - i) * 11;
        ctx.fillStyle = i <= rhythm.phaseBeat ? phase.color : 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Mini next-phase preview dot
      ctx.fillStyle = nextPhase.color;
      ctx.globalAlpha = timeLeft < 0.7 ? 1 : 0.55;
      ctx.beginPath();
      ctx.arc(cx + badgeW * 0.5 - 12, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Floating sync feedback label
      if (rhythm.feedback) {
        const progress = rhythm.feedback.age / rhythm.feedback.duration;
        const fy = y + 54 - progress * 14;
        ctx.globalAlpha = Math.max(0, 1 - progress);
        ctx.fillStyle = rhythm.feedback.color;
        ctx.font = '800 13px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          rhythm.combo > 1 ? `${rhythm.feedback.label} ×${rhythm.combo}` : rhythm.feedback.label,
          cx,
          fy
        );
      }
      ctx.restore();
    }

    _drawSource(ctx, network, time, rhythm = null) {
      const { x, y } = network.source;
      const beat = rhythm ? rhythm.beatPulse * 0.08 : 0;
      const pulse = 1 + Math.sin(time * 2.6) * 0.05 + beat;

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

        // Knob conductance % label and resistance (Ω) readout
        ctx.fillStyle = CONFIG.COLORS.text;
        ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.round(dial.setting * 100)}`, dial.x, dial.y + 1);

        ctx.fillStyle = dial.isSelected || dial.isHovered || dial.isDragging ? '#fde68a' : CONFIG.COLORS.textMuted;
        ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(`${dial.getResistance().toFixed(1)}Ω`, dial.x, dial.y + dial.radius + 11);

        if (dial.isSelected) {
          ctx.strokeStyle = '#fde68a';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(dial.x, dial.y, dial.radius + 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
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
      this.rhythm = new RhythmCycle(96);
      this.renderer = new Renderer(this.canvas);
      this.network = new HyphaeNetwork(0);
      this.state = GAME_STATE.MENU;

      this.levelIndex = 0;
      this.selectedDialIndex = 0;
      this.stability = 100;
      this.collisions = 0;
      this.deliveries = 0;
      this.rhythmAttempts = 0;
      this.rhythmHits = 0;
      this.completedLevels = new Set();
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
        hudCollisions: document.getElementById('hud-collisions'),
        hudPhaseDot: document.getElementById('hud-phase-dot'),
        hudPhase: document.getElementById('hud-phase'),
        hudResSpd: document.getElementById('hud-res-spd'),
        hudTimer: document.getElementById('hud-timer'),
        hudObjFill: document.getElementById('hud-obj-fill'),
        rheostatPanel: document.getElementById('rheostat-panel'),
        rheostatControls: document.getElementById('rheostat-controls'),
        menu: document.getElementById('overlay-menu'),
        instructions: document.getElementById('overlay-instructions'),
        soundBtn: document.getElementById('btn-sound'),
        soundState: document.getElementById('sound-state'),
        paused: document.getElementById('overlay-paused'),
        levelComplete: document.getElementById('overlay-level-complete'),
        levelCompleteTitle: document.getElementById('level-complete-title'),
        levelCompleteSummary: document.getElementById('level-complete-summary'),
        statScore: document.getElementById('stat-score'),
        statDeliveries: document.getElementById('stat-deliveries'),
        statCollisions: document.getElementById('stat-collisions'),
        statAccuracy: document.getElementById('stat-accuracy'),
        statGrade: document.getElementById('stat-grade'),
        btnNextLevel: document.getElementById('btn-next-level'),
        gameOver: document.getElementById('overlay-gameover'),
        gameOverTitle: document.getElementById('gameover-title'),
        gameOverSummary: document.getElementById('gameover-summary'),
        overScore: document.getElementById('over-score'),
        overDeliveries: document.getElementById('over-deliveries'),
        overCollisions: document.getElementById('over-collisions'),
        overAccuracy: document.getElementById('over-accuracy'),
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
      this.ui.soundBtn.addEventListener('click', () => this._toggleSound());
      const hudSoundBtn = document.getElementById('btn-hud-sound');
      if (hudSoundBtn) {
        this.ui.hudSoundBtn = hudSoundBtn;
        hudSoundBtn.addEventListener('click', () => this._toggleSound());
      }
      document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-resume').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-restart-pause').addEventListener('click', () => this._startLevel(this.levelIndex));
      document.getElementById('btn-menu-pause').addEventListener('click', () => this._setState(GAME_STATE.MENU));
      document.getElementById('btn-next-level').addEventListener('click', () => {
        this.levelIndex += 1;
        this._startLevel(this.levelIndex);
      });
      document.getElementById('btn-replay-level').addEventListener('click', () => {
        this._startLevel(this.levelIndex);
      });
      document.getElementById('btn-menu-complete').addEventListener('click', () => this._setState(GAME_STATE.MENU));
      document.getElementById('btn-retry').addEventListener('click', () => this._startLevel(this.levelIndex));
      document.getElementById('btn-menu-over').addEventListener('click', () => this._setState(GAME_STATE.MENU));
    }

    _toggleSound() {
      const on = this.sound.toggle();
      this.ui.soundState.textContent = on ? 'On' : 'Off';
      this.ui.soundBtn.setAttribute('aria-pressed', String(on));
      if (this.ui.hudSoundBtn) {
        this.ui.hudSoundBtn.textContent = on ? 'Sound: On' : 'Sound: Off';
      }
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
      } else if (this.state === GAME_STATE.PLAYING) {
        const count = this.network.targets.length;
        if (!count) return;
        if (k === 'tab') {
          this.selectedDialIndex = (this.selectedDialIndex + 1) % count;
          this._syncSelectedDial();
        } else if (k >= '1' && k <= '9') {
          const idx = parseInt(k, 10) - 1;
          if (idx < count) {
            this.selectedDialIndex = idx;
            this._syncSelectedDial();
          }
        } else if (k === 'arrowup' || k === 'arrowright' || k === 'w' || k === 'd') {
          // Lower resistance -> higher flow & faster conveyor speed
          const res = this._triggerRhythmReward();
          this.network.targets[this.selectedDialIndex].dial.adjust(0.06 * res.multiplier);
          this.sound.playChime(523.25 + this.selectedDialIndex * 40, 0.08, 0.04);
        } else if (k === 'arrowdown' || k === 'arrowleft' || k === 's' || k === 'a') {
          // Raise resistance -> lower flow & slower conveyor speed
          const res = this._triggerRhythmReward();
          this.network.targets[this.selectedDialIndex].dial.adjust(-0.06 * res.multiplier);
          this.sound.playChime(392 + this.selectedDialIndex * 30, 0.08, 0.04);
        }
      }
    }

    _triggerRhythmReward() {
      this.rhythmAttempts += 1;
      const res = this.rhythm.evaluateTiming();
      if (res.bonus > 0) {
        this.rhythmHits += 1;
        this.deliveries += 1;
        this.score += res.bonus;
        this.stability = Math.min(100, this.stability + (res.grade === 'PERFECT' ? 2.5 : 1.0));
        this.sound.playChime(res.grade === 'PERFECT' ? 783.99 : 659.25, 0.12, 0.06);
        if (this.tutorial && !this.tutorial.completed && this.tutorial.step === 3) {
          this.tutorial.completed = true;
          this.tutorialCompleted = true;
        }
        if (this.objectives) {
          const syncObj = this.objectives.find((o) => o.id === 'sync');
          if (syncObj && !syncObj.done) {
            syncObj.current = Math.min(syncObj.target, syncObj.current + 1);
            syncObj.display = `${Math.floor(syncObj.current)}/${syncObj.target}`;
            syncObj.flashTimer = 0.5;
            if (syncObj.current >= syncObj.target) {
              this._completeObjective(syncObj);
            }
          }
        }
      }
      return res;
    }

    _completeObjective(obj) {
      if (obj.done) return;
      obj.done = true;
      obj.flashTimer = 0.8;
      this.score += obj.reward;
      this.sound.playChime(880, 0.16, 0.07);
    }

    _updateObjectives(dt) {
      if (!this.objectives) return;
      const balanced = this.network.targets.filter((n) => n.status === 'ok').length;
      const targetHold = this.network.levelDef.holdDuration || CONFIG.HOLD_TARGET_SECONDS;

      for (const obj of this.objectives) {
        if (obj.flashTimer > 0) obj.flashTimer = Math.max(0, obj.flashTimer - dt);
        if (obj.done) continue;

        if (obj.id === 'tune') {
          obj.current = balanced;
          obj.display = `${balanced}/${obj.target}`;
          if (balanced >= obj.target) this._completeObjective(obj);
        } else if (obj.id === 'transport') {
          obj.current = Math.min(targetHold, this.holdTimer);
          obj.display = `${obj.current.toFixed(1)}s`;
          if (obj.current >= obj.target) this._completeObjective(obj);
        }
      }
    }

    _updateTutorial() {
      const tut = this.tutorial;
      if (!tut || tut.completed || !this.network.targets.length) return;
      const r0 = this.network.targets[0].dial.getResistance();

      if (tut.step === 0) {
        // Complete step 1 once any dial resistance changes noticeably
        if (Math.abs(r0 - tut.lastRes) >= 0.12 || this.network.targets.some((n, i) => i > 0 && Math.abs(n.dial.getResistance() - 1 / 0.8) >= 0.12)) {
          tut.step = 1;
          tut.lastRes = r0;
        }
      } else if (tut.step === 1) {
        // Complete step 2 after a clearer speed-changing resistance shift
        if (Math.abs(r0 - tut.lastRes) >= 0.6) {
          tut.step = 2;
          tut.phaseAtStep2 = this.rhythm.phaseIndex;
        }
      } else if (tut.step === 2) {
        // Complete step 3 once the player witnesses a barrier phase transition
        if (this.rhythm.phaseIndex !== tut.phaseAtStep2) {
          tut.step = 3;
        }
      }
    }

    _syncSelectedDial() {
      this.network.targets.forEach((node, i) => {
        node.dial.isSelected = i === this.selectedDialIndex;
      });
    }

    _startLevel(index) {
      this.network.loadLevel(index);
      this.renderer.configureConveyorsForLevel(index);
      // Faster, more dynamic barrier cycling and changing beat intervals in Level 2+
      if (index === 0) {
        this.rhythm.setPace(96, 4, [1.0]);
      } else if (index === 1) {
        this.rhythm.setPace(112, 2, [1.0, 0.78, 1.0, 0.78]);
      } else {
        this.rhythm.setPace(124, 2, [0.9, 0.72, 0.9, 0.68]);
      }
      this.tutorialCompleted = false;
      this.tutorial = index === 0
        ? {
            step: 0,
            completed: false,
            lastRes: this.network.targets[0]?.dial.getResistance() || 1,
            phaseAtStep2: this.rhythm.phaseIndex,
          }
        : null;
      this.renderer._tutorialState = this.tutorial;
      const holdTarget = this.network.levelDef.holdDuration || CONFIG.HOLD_TARGET_SECONDS;
      this.objectives = index === 0
        ? [
            { id: 'tune', label: 'Balance Nodes', current: 0, target: 2, display: '0/2', reward: 100, done: false, flashTimer: 0 },
            { id: 'sync', label: 'Rhythm Sync', current: 0, target: 2, display: '0/2', reward: 150, done: false, flashTimer: 0 },
            { id: 'transport', label: 'Safe Transport', current: 0, target: holdTarget, display: '0.0s', reward: 200, done: false, flashTimer: 0 },
          ]
        : [
            { id: 'tune', label: 'Balance Nodes', current: 0, target: this.network.targets.length, display: `0/${this.network.targets.length}`, reward: 150, done: false, flashTimer: 0 },
            { id: 'sync', label: 'Rhythm Sync', current: 0, target: index === 1 ? 4 : 5, display: `0/${index === 1 ? 4 : 5}`, reward: 220, done: false, flashTimer: 0 },
            { id: 'transport', label: 'Safe Transport', current: 0, target: holdTarget, display: '0.0s', reward: 250, done: false, flashTimer: 0 },
          ];
      this.renderer._objectives = this.objectives;
      this.selectedDialIndex = 0;
      this._buildRheostatPanel();
      this._syncSelectedDial();
      this.stability = 100;
      this.collisions = 0;
      this.deliveries = 0;
      this.rhythmAttempts = 0;
      this.rhythmHits = 0;
      this.holdTimer = 0;
      this._setState(GAME_STATE.PLAYING);
      this._syncHUD();
    }

    _buildRheostatPanel() {
      const container = this.ui.rheostatControls;
      container.innerHTML = '';
      this._panelCards = [];

      this.network.targets.forEach((node, idx) => {
        const card = document.createElement('div');
        card.className = 'rheostat-card';
        card.innerHTML = `
          <div class="rheostat-card-top">
            <span class="rheostat-name">NODE ${idx + 1}</span>
            <span class="rheostat-readouts">
              <span class="rheostat-res">1.0Ω</span>
              <span class="rheostat-spd">0 u/s</span>
            </span>
          </div>
          <div class="rheostat-slider-row">
            <button type="button" class="rheostat-step-btn" data-step="-0.5" aria-label="Decrease resistance">−</button>
            <input type="range" class="rheostat-slider" min="1" max="10" step="0.1" value="${node.dial.getResistance().toFixed(1)}" aria-label="Node ${idx + 1} resistance" />
            <button type="button" class="rheostat-step-btn" data-step="0.5" aria-label="Increase resistance">+</button>
          </div>
          <div class="rheostat-bar-track"><div class="rheostat-bar-fill"></div></div>
        `;

        const slider = card.querySelector('.rheostat-slider');
        const resEl = card.querySelector('.rheostat-res');
        const spdEl = card.querySelector('.rheostat-spd');
        const fillEl = card.querySelector('.rheostat-bar-fill');

        const flashCard = () => {
          card.classList.remove('flash');
          void card.offsetWidth;
          card.classList.add('flash');
          clearTimeout(card._flashTimer);
          card._flashTimer = setTimeout(() => card.classList.remove('flash'), 180);
        };

        const applyResistanceValue = (nextR) => {
          const r = clamp(nextR, 1.0, 10.0);
          node.dial.setting = clamp(1 / r, 0.1, 1.0);
          this.selectedDialIndex = idx;
          this._syncSelectedDial();
          flashCard();
          this._syncRheostatPanel();
        };

        card.addEventListener('pointerdown', () => {
          this.selectedDialIndex = idx;
          this._syncSelectedDial();
        });

        slider.addEventListener('input', (e) => {
          applyResistanceValue(parseFloat(e.target.value));
        });

        card.querySelectorAll('.rheostat-step-btn').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const step = parseFloat(btn.dataset.step);
            this._triggerRhythmReward();
            applyResistanceValue(node.dial.getResistance() + step);
            this.sound.playChime(step < 0 ? 540 : 410, 0.08, 0.04);
          });
        });

        container.appendChild(card);
        this._panelCards.push({ card, slider, resEl, spdEl, fillEl, node });
      });

      this._syncRheostatPanel();
    }

    _syncRheostatPanel() {
      if (!this._panelCards) return;
      const baseConveyorSpeed = 46;
      this._panelCards.forEach((entry, idx) => {
        const r = entry.node.dial.getResistance();
        const speed = baseConveyorSpeed / r;
        const pct = ((r - 1) / 9) * 100;

        entry.card.classList.toggle('selected', idx === this.selectedDialIndex);
        entry.resEl.textContent = `${r.toFixed(1)}Ω`;
        entry.spdEl.textContent = `${Math.round(speed)} u/s`;
        entry.fillEl.style.width = `${clamp(pct, 6, 100)}%`;

        if (document.activeElement !== entry.slider) {
          entry.slider.value = r.toFixed(1);
        }
      });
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
      this.ui.rheostatPanel.classList.toggle('hidden', nextState !== GAME_STATE.PLAYING && nextState !== GAME_STATE.PAUSED);
      this.ui.menu.classList.toggle('hidden', nextState !== GAME_STATE.MENU);
      this.ui.instructions.classList.add('hidden');
      this.ui.paused.classList.toggle('hidden', nextState !== GAME_STATE.PAUSED);
      this.ui.levelComplete.classList.toggle('hidden', nextState !== GAME_STATE.LEVEL_COMPLETE);
      this.ui.gameOver.classList.toggle('hidden', nextState !== GAME_STATE.GAME_OVER);
    }

    _syncHUD() {
      const targetHold = this.network.levelDef.holdDuration || CONFIG.HOLD_TARGET_SECONDS;
      const clampedHold = Math.min(this.holdTimer, targetHold);
      const pct = targetHold > 0 ? (clampedHold / targetHold) * 100 : 0;
      const phase = this.rhythm.getCurrentPhase();

      // Average resistance across network dials & average conveyor speed
      const dials = this.network.targets;
      const avgRes = dials.length
        ? dials.reduce((sum, n) => sum + n.dial.getResistance(), 0) / dials.length
        : 1.0;
      const avgSpd = this.renderer.conveyors.length
        ? this.renderer.conveyors.reduce((sum, b) => sum + (b.jammed ? 0 : b.speed), 0) /
          this.renderer.conveyors.length
        : 0;

      this.ui.hudLevel.textContent = `${this.levelIndex + 1}`;
      this.ui.hudScore.textContent = `${this.score}`;
      this.ui.hudStability.textContent = `${Math.round(this.stability)}%`;
      this.ui.hudStability.style.color =
        this.stability < 35 ? '#fb7185' : this.stability < 65 ? '#fde68a' : '#3ef0c8';
      this.ui.hudCollisions.textContent = `${this.collisions}/${CONFIG.MAX_COLLISIONS}`;
      this.ui.hudPhaseDot.style.background = phase.color;
      this.ui.hudPhaseDot.style.color = phase.color;
      this.ui.hudPhase.textContent = phase.key.toUpperCase();
      this.ui.hudPhase.style.color = phase.color;
      this.ui.hudResSpd.textContent = `${avgRes.toFixed(1)}Ω · ${Math.round(avgSpd)}`;
      this.ui.hudTimer.textContent = `${clampedHold.toFixed(1)}s`;
      this.ui.hudObjFill.style.width = `${pct}%`;
      this._syncRheostatPanel();
    }

    startLoop() {
      this.lastTimestamp = performance.now();
      const tick = (now) => {
        const rawDt = (now - this.lastTimestamp) / 1000;
        this.lastTimestamp = now;
        const dt = Math.min(Math.max(rawDt, 0), CONFIG.MAX_DT);

        this.update(dt);
        this.renderer.render(
          this.network,
          this.totalTime,
          this.state === GAME_STATE.MENU,
          this.state === GAME_STATE.PLAYING ? this.rhythm : null
        );

        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    update(dt) {
      if (this.state === GAME_STATE.PAUSED) return;

      this.totalTime += dt;
      const prevBeat = this.rhythm.beatIndex;
      const prevPhase = this.rhythm.phaseIndex;
      this.rhythm.update(dt);
      if (this.state === GAME_STATE.PLAYING) {
        if (this.rhythm.beatIndex !== prevBeat) {
          this.sound.playBeatPulse(this.rhythm.phaseBeat === 0);
        }
        if (this.rhythm.phaseIndex !== prevPhase) {
          this.sound.playBarrierShift(this.rhythm.getCurrentPhase().key);
        }
      }
      this.renderer.updateEnvironment(dt, this.network);
      this.network.update(dt);

      if (this.state !== GAME_STATE.PLAYING) return;

      this._checkPodBarrierCollisions();
      this._updateTutorial();
      this._updateObjectives(dt);
      this.input.updateDialInteractions(this.network);

      if (this.network.allBalanced()) {
        this.holdTimer += dt;
        this.stability = Math.min(100, this.stability + CONFIG.STABILITY_RECOVERY_PER_SEC * dt);

        if (this.holdTimer >= this.network.levelDef.holdDuration) {
          const bonus = Math.round(250 + this.stability * 5);
          this.score += bonus;
          this.deliveries += this.network.targets.length * 2;
          this.completedLevels.add(this.levelIndex);

          const acc = this.rhythmAttempts > 0
            ? Math.round((this.rhythmHits / this.rhythmAttempts) * 100)
            : 100;
          const grade =
            this.collisions === 0 && acc >= 75
              ? 'S · Harmonic Master'
              : this.collisions <= 1 && acc >= 50
                ? 'A · Steady Conductor'
                : this.collisions <= 3
                  ? 'B · Balanced'
                  : 'C · Needs Calibration';

          this.ui.levelCompleteTitle.textContent = `Level ${this.levelIndex + 1} Complete`;
          this.ui.levelCompleteSummary.textContent =
            `${this.network.levelDef.name} stabilized! +${bonus} equilibrium bonus.`;
          this.ui.statScore.textContent = `${this.score}`;
          this.ui.statDeliveries.textContent = `${this.deliveries}`;
          this.ui.statCollisions.textContent = `${this.collisions}`;
          this.ui.statAccuracy.textContent = `${acc}%`;
          this.ui.statGrade.textContent = grade;
          this.ui.btnNextLevel.textContent = `Continue to Level ${this.levelIndex + 2}`;

          this._setState(GAME_STATE.LEVEL_COMPLETE);
        }
      } else {
        this.holdTimer = Math.max(0, this.holdTimer - dt * 0.6);
        const badCount = this.network.countOutOfRange();
        this.stability = Math.max(0, this.stability - badCount * CONFIG.STABILITY_DRAIN_PER_BAD_NODE * dt);

      if (this.stability <= 0 || this.collisions >= CONFIG.MAX_COLLISIONS) {
        const reason =
          this.collisions >= CONFIG.MAX_COLLISIONS
            ? `Collision limit reached (${this.collisions}/${CONFIG.MAX_COLLISIONS}).`
            : 'Network stability depleted.';
        this._triggerGameOver(reason);
      }
      }

      this._syncHUD();
    }

    _triggerGameOver(reason) {
      if (this.state === GAME_STATE.GAME_OVER) return;
      const acc = this.rhythmAttempts > 0
        ? Math.round((this.rhythmHits / this.rhythmAttempts) * 100)
        : 0;
      this.ui.gameOverTitle.textContent = `Level ${this.levelIndex + 1} Failed`;
      this.ui.gameOverSummary.textContent = reason;
      this.ui.overScore.textContent = `${this.score}`;
      this.ui.overDeliveries.textContent = `${this.deliveries}`;
      this.ui.overCollisions.textContent = `${this.collisions}/${CONFIG.MAX_COLLISIONS}`;
      this.ui.overAccuracy.textContent = `${acc}%`;
      this._setState(GAME_STATE.GAME_OVER);
    }

    _isPodIncompatible(podType, phaseKey) {
      if (phaseKey === 'red') return podType === 'spore' || podType === 'prism';
      if (phaseKey === 'amber') return podType === 'bloom';
      if (phaseKey === 'cyan') return podType === 'amber';
      return false;
    }

    _checkPodBarrierCollisions() {
      const phase = this.rhythm.getCurrentPhase();
      const barrierX = CONFIG.LOGICAL_WIDTH * 0.5 + 150;
      const barrierHalfW = 18;
      const cycleKey = `${Math.floor(this.rhythm.beatIndex / this.rhythm.beatsPerPhase)}-${phase.key}`;

      for (const belt of this.renderer.conveyors) {
        if (belt.jammed) continue;
        for (const pod of belt.getActivePods()) {
          const hitX = Math.abs(pod.x - barrierX) <= barrierHalfW + pod.radius;
          if (!hitX) continue;
          if (!this._isPodIncompatible(pod.type, phase.key)) continue;
          if (pod.lastCollisionKey === cycleKey) continue;

          // Single-fire collision registration for this pod & barrier phase
          pod.lastCollisionKey = cycleKey;
          belt.jam(1.6);
          this.renderer.spawnCollisionEffect(pod.x, pod.y, phase.color);
          this.collisions += 1;
          this.stability = Math.max(0, this.stability - 8);
          this.rhythm.combo = 0;
          this.sound.playChime(196, 0.22, 0.08);

          if (this.stability <= 0) {
            this.ui.gameOverSummary.textContent = `Final Score: ${this.score} · Reached Level ${this.levelIndex + 1}`;
            this._setState(GAME_STATE.GAME_OVER);
            return;
          }
          break;
        }
      }

      // Check Level 2+ moving dormant spore dead-end collisions
      for (const obs of this.renderer.sporeObstacles) {
        for (const belt of this.renderer.conveyors) {
          if (belt.jammed) continue;
          for (const pod of belt.getActivePods()) {
            if (!pod.intersectsCircle(obs.x, obs.y, obs.radius)) continue;
            if (pod.lastSporeHitTime && this.totalTime - pod.lastSporeHitTime < 2.2) continue;

            pod.lastSporeHitTime = this.totalTime;
            belt.jam(1.5);
            this.renderer.spawnCollisionEffect(pod.x, pod.y, '#c084fc');
            this.collisions += 1;
            this.stability = Math.max(0, this.stability - 10);
            this.rhythm.combo = 0;
            this.sound.playChime(164.81, 0.24, 0.08);

            if (this.stability <= 0) {
              this.ui.gameOverSummary.textContent = `Final Score: ${this.score} · Reached Level ${this.levelIndex + 1}`;
              this._setState(GAME_STATE.GAME_OVER);
              return;
            }
            break;
          }
        }
      }
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    new Game();
  });
})();
