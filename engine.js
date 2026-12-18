(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TrafficLightEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_CONFIG = Object.freeze({
    redSec: 30,
    greenSec: 20,
    yellowSec: 5,
    rightMode: 'always_green', // 'always_green' | 'sync_main'
  });

  var LIMITS = Object.freeze({
    redSec: { min: 5, max: 120 },
    greenSec: { min: 5, max: 90 },
    yellowSec: { min: 2, max: 15 },
  });

  function clampInt(val, min, max, fallback) {
    var n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function sanitizeConfig(raw) {
    var src = raw || {};
    return {
      redSec: clampInt(src.redSec, LIMITS.redSec.min, LIMITS.redSec.max, DEFAULT_CONFIG.redSec),
      greenSec: clampInt(src.greenSec, LIMITS.greenSec.min, LIMITS.greenSec.max, DEFAULT_CONFIG.greenSec),
      yellowSec: clampInt(src.yellowSec, LIMITS.yellowSec.min, LIMITS.yellowSec.max, DEFAULT_CONFIG.yellowSec),
      rightMode: src.rightMode === 'sync_main' ? 'sync_main' : 'always_green',
    };
  }

  function computePhases(rawConfig) {
    var cfg = sanitizeConfig(rawConfig);
    var minRedForCycle = cfg.greenSec + cfg.yellowSec;
    var effectiveRedSec = Math.max(cfg.redSec, minRedForCycle);
    var allRedSec = effectiveRedSec - minRedForCycle;
    var adjustedNotice = cfg.redSec < minRedForCycle;

    var phases = [
      {
        id: 'MAIN_GREEN',
        durationSec: cfg.greenSec,
        durationMs: cfg.greenSec * 1000,
        mainColor: 'green',
        leftColor: 'red',
        activeTarget: 'main',
      },
      {
        id: 'MAIN_YELLOW',
        durationSec: cfg.yellowSec,
        durationMs: cfg.yellowSec * 1000,
        mainColor: 'yellow',
        leftColor: 'red',
        activeTarget: 'main',
      },
      {
        id: 'LEFT_GREEN',
        durationSec: cfg.greenSec,
        durationMs: cfg.greenSec * 1000,
        mainColor: 'red',
        leftColor: 'green',
        activeTarget: 'left',
      },
      {
        id: 'LEFT_YELLOW',
        durationSec: cfg.yellowSec,
        durationMs: cfg.yellowSec * 1000,
        mainColor: 'red',
        leftColor: 'yellow',
        activeTarget: 'left',
      },
    ];

    if (allRedSec > 0) {
      phases.push({
        id: 'ALL_RED',
        durationSec: allRedSec,
        durationMs: allRedSec * 1000,
        mainColor: 'red',
        leftColor: 'red',
        activeTarget: 'main',
      });
    }

    var totalCycleSec = phases.reduce(function (sum, p) {
      return sum + p.durationSec;
    }, 0);

    return {
      config: cfg,
      effectiveRedSec: effectiveRedSec,
      allRedSec: allRedSec,
      adjustedNotice: adjustedNotice,
      phases: phases,
      totalCycleSec: totalCycleSec,
      totalCycleMs: totalCycleSec * 1000,
    };
  }

  var BANNERS = {
    MAIN_GREEN: { text: '直行绿灯亮啦，小司机出发！', tone: 'green', emoji: '🚗' },
    MAIN_YELLOW: { text: '黄灯亮啦，慢慢减速停下来哦！', tone: 'yellow', emoji: '⚠️' },
    LEFT_GREEN: { text: '左转绿灯亮啦，可以向左转弯！', tone: 'left-green', emoji: '⬅️' },
    LEFT_YELLOW: { text: '左转黄灯亮啦，准备停下来哦！', tone: 'yellow', emoji: '⚠️' },
    ALL_RED: { text: '红灯停一停，安全等一等！', tone: 'red', emoji: '🛑' },
    YELLOW_FLASH: { text: '黄灯闪烁中，注意安全慢慢开！', tone: 'yellow', emoji: '✨' },
    MANUAL_MAIN_GREEN: { text: '家长控制：直行绿灯，出发！', tone: 'green', emoji: '🚗' },
    MANUAL_MAIN_YELLOW: { text: '家长控制：黄灯，注意减速！', tone: 'yellow', emoji: '⚠️' },
    MANUAL_LEFT_GREEN: { text: '家长控制：左转绿灯，向左转！', tone: 'left-green', emoji: '⬅️' },
    MANUAL_ALL_RED: { text: '家长控制：全部红灯，停一停！', tone: 'red', emoji: '🛑' },
  };

  var SPEECH_PROMPTS = {
    MAIN_GREEN: '绿灯亮啦，直行出发！',
    MAIN_YELLOW: '黄灯亮啦，慢一点停下来哦！',
    LEFT_GREEN: '左转绿灯亮啦，可以左转啦！',
    LEFT_YELLOW: '左转黄灯，准备停下来哦！',
    ALL_RED: '红灯停一停，等一等哦！',
    YELLOW_FLASH: '黄灯闪烁，小心慢行哦！',
    MANUAL_MAIN_GREEN: '绿灯亮啦，直行出发！',
    MANUAL_MAIN_YELLOW: '黄灯亮啦，慢一点哦！',
    MANUAL_LEFT_GREEN: '左转绿灯亮啦，可以左转啦！',
    MANUAL_ALL_RED: '红灯停一停，等一等哦！',
  };

  function ceilSeconds(ms, maxSec) {
    var s = Math.ceil(Math.max(0, ms) / 1000);
    if (s < 1) s = 1;
    if (typeof maxSec === 'number' && s > maxSec) s = maxSec;
    return s;
  }

  function TrafficEngine(initialConfig) {
    this.schedule = computePhases(initialConfig);
    this.config = this.schedule.config;
    this.mode = 'auto'; // 'auto' | 'manual' | 'yellow_flash'
    this.manualKey = 'MAIN_GREEN';
    this.paused = false;
    this.phaseIndex = 0;
    this.elapsedInPhaseMs = 0;
    this.flashElapsedMs = 0;
    this.lastBeepKey = null;
  }

  TrafficEngine.prototype._currentPhase = function () {
    return this.schedule.phases[this.phaseIndex] || this.schedule.phases[0];
  };

  TrafficEngine.prototype._computeAutoSeconds = function () {
    var phase = this._currentPhase();
    var cfg = this.config;
    var allRedSec = this.schedule.allRedSec;
    var effRed = this.schedule.effectiveRedSec;
    var elapsed = this.elapsedInPhaseMs;

    var mainSec = 1;
    var leftSec = 1;

    switch (phase.id) {
      case 'MAIN_GREEN':
        mainSec = ceilSeconds(cfg.greenSec * 1000 - elapsed, cfg.greenSec);
        leftSec = ceilSeconds((cfg.greenSec + cfg.yellowSec) * 1000 - elapsed, effRed);
        break;
      case 'MAIN_YELLOW':
        mainSec = ceilSeconds(cfg.yellowSec * 1000 - elapsed, cfg.yellowSec);
        leftSec = ceilSeconds(cfg.yellowSec * 1000 - elapsed, effRed);
        break;
      case 'LEFT_GREEN':
        mainSec = ceilSeconds((cfg.greenSec + cfg.yellowSec + allRedSec) * 1000 - elapsed, effRed);
        leftSec = ceilSeconds(cfg.greenSec * 1000 - elapsed, cfg.greenSec);
        break;
      case 'LEFT_YELLOW':
        mainSec = ceilSeconds((cfg.yellowSec + allRedSec) * 1000 - elapsed, effRed);
        leftSec = ceilSeconds(cfg.yellowSec * 1000 - elapsed, cfg.yellowSec);
        break;
      case 'ALL_RED':
        mainSec = ceilSeconds(allRedSec * 1000 - elapsed, effRed);
        leftSec = ceilSeconds((allRedSec + cfg.greenSec + cfg.yellowSec) * 1000 - elapsed, effRed);
        break;
    }

    return {
      mainSec: mainSec,
      leftSec: leftSec,
      activeSec: phase.activeTarget === 'left' ? leftSec : mainSec,
    };
  };

  TrafficEngine.prototype._checkBeep = function (events) {
    if (this.mode !== 'auto' || this.paused) return;
    var phase = this._currentPhase();
    var secs = this._computeAutoSeconds();
    var targetSec = secs.activeSec;
    if (targetSec >= 1 && targetSec <= 3) {
      var key = phase.id + ':' + targetSec;
      if (this.lastBeepKey !== key) {
        this.lastBeepKey = key;
        var activeColor = phase.activeTarget === 'left' ? phase.leftColor : phase.mainColor;
        events.countdownBeep.push({
          phaseId: phase.id,
          target: phase.activeTarget,
          color: activeColor,
          seconds: targetSec,
        });
      }
    }
  };

  TrafficEngine.prototype.tick = function (deltaMs) {
    var events = {
      phaseChange: null,
      countdownBeep: [],
      secondChanged: false,
    };

    if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
      return events;
    }

    if (this.mode === 'yellow_flash') {
      if (!this.paused) {
        this.flashElapsedMs = (this.flashElapsedMs + deltaMs) % 1000;
      }
      return events;
    }

    if (this.mode !== 'auto' || this.paused) {
      return events;
    }

    var prevState = this.getState();
    var prevPhaseId = prevState.phaseId;
    var prevMainSec = prevState.main.seconds;
    var prevLeftSec = prevState.left.seconds;

    if (deltaMs > 5000) {
      // Fast-forward cleanly (e.g. tab resumed after being backgrounded) without firing stale beeps.
      var totalMs = this.schedule.totalCycleMs;
      var remainingAdvance = deltaMs % totalMs;
      var phase = this._currentPhase();
      var leftInPhase = phase.durationMs - this.elapsedInPhaseMs;
      while (remainingAdvance >= leftInPhase) {
        remainingAdvance -= leftInPhase;
        this.phaseIndex = (this.phaseIndex + 1) % this.schedule.phases.length;
        this.elapsedInPhaseMs = 0;
        phase = this._currentPhase();
        leftInPhase = phase.durationMs;
      }
      this.elapsedInPhaseMs += remainingAdvance;
      this.lastBeepKey = null;

      var afterFast = this.getState();
      if (afterFast.phaseId !== prevPhaseId) {
        events.phaseChange = {
          from: prevPhaseId,
          to: afterFast.phaseId,
          speech: SPEECH_PROMPTS[afterFast.phaseId] || '',
        };
      }
      events.secondChanged =
        afterFast.main.seconds !== prevMainSec || afterFast.left.seconds !== prevLeftSec;
      return events;
    }

    var remaining = deltaMs;
    while (remaining > 0.0001) {
      var curr = this._currentPhase();
      var timeToEnd = curr.durationMs - this.elapsedInPhaseMs;
      var step = Math.min(remaining, timeToEnd, 200);
      this.elapsedInPhaseMs += step;
      remaining -= step;

      if (this.elapsedInPhaseMs >= curr.durationMs - 0.0001) {
        var oldId = curr.id;
        this.phaseIndex = (this.phaseIndex + 1) % this.schedule.phases.length;
        this.elapsedInPhaseMs = 0;
        this.lastBeepKey = null;
        var nextPhase = this._currentPhase();
        events.phaseChange = {
          from: oldId,
          to: nextPhase.id,
          speech: SPEECH_PROMPTS[nextPhase.id] || '',
        };
      }
      this._checkBeep(events);
    }

    var nextState = this.getState();
    events.secondChanged =
      nextState.main.seconds !== prevMainSec || nextState.left.seconds !== prevLeftSec;

    return events;
  };

  TrafficEngine.prototype.setConfig = function (partial) {
    var merged = Object.assign({}, this.config, partial || {});
    this.schedule = computePhases(merged);
    this.config = this.schedule.config;
    if (this.phaseIndex >= this.schedule.phases.length) {
      this.phaseIndex = 0;
      this.elapsedInPhaseMs = 0;
    } else {
      var p = this._currentPhase();
      if (this.elapsedInPhaseMs >= p.durationMs) {
        this.elapsedInPhaseMs = 0;
      }
    }
    this.lastBeepKey = null;
    return this.getState();
  };

  TrafficEngine.prototype.setPaused = function (paused) {
    this.paused = Boolean(paused);
    return this.getState();
  };

  TrafficEngine.prototype.restart = function () {
    this.mode = 'auto';
    this.paused = false;
    this.phaseIndex = 0;
    this.elapsedInPhaseMs = 0;
    this.lastBeepKey = null;
    return {
      state: this.getState(),
      speech: SPEECH_PROMPTS.MAIN_GREEN,
    };
  };

  TrafficEngine.prototype.resumeAuto = function () {
    return this.restart();
  };

  TrafficEngine.prototype.setManual = function (manualKey) {
    var allowed = ['MAIN_GREEN', 'MAIN_YELLOW', 'LEFT_GREEN', 'ALL_RED'];
    this.manualKey = allowed.indexOf(manualKey) !== -1 ? manualKey : 'MAIN_GREEN';
    this.mode = 'manual';
    this.paused = false;
    this.lastBeepKey = null;
    return {
      state: this.getState(),
      speech: SPEECH_PROMPTS['MANUAL_' + this.manualKey] || '',
    };
  };

  TrafficEngine.prototype.setYellowFlash = function (enabled) {
    if (enabled) {
      this.mode = 'yellow_flash';
      this.paused = false;
      this.flashElapsedMs = 0;
      this.lastBeepKey = null;
      return {
        state: this.getState(),
        speech: SPEECH_PROMPTS.YELLOW_FLASH,
      };
    }
    return this.restart();
  };

  TrafficEngine.prototype.jumpToPhaseForPreview = function (phaseId) {
    var idx = this.schedule.phases.findIndex(function (p) {
      return p.id === phaseId;
    });
    this.mode = 'auto';
    this.phaseIndex = idx >= 0 ? idx : 0;
    this.elapsedInPhaseMs = 0;
    this.lastBeepKey = null;
    return this.getState();
  };

  TrafficEngine.prototype.getState = function () {
    var rightMode = this.config.rightMode;
    var stateBase = {
      mode: this.mode,
      paused: this.paused,
      config: Object.assign({}, this.config),
      effectiveRedSec: this.schedule.effectiveRedSec,
      allRedSec: this.schedule.allRedSec,
      adjustedNotice: this.schedule.adjustedNotice,
      totalCycleSec: this.schedule.totalCycleSec,
    };

    if (this.mode === 'yellow_flash') {
      var flashOn = this.flashElapsedMs < 550;
      return Object.assign(stateBase, {
        phaseId: 'YELLOW_FLASH',
        main: { color: flashOn ? 'yellow' : 'off', seconds: null, blinking: true },
        left: { color: flashOn ? 'yellow' : 'off', seconds: null, blinking: true },
        right:
          rightMode === 'always_green'
            ? { color: 'green', seconds: null, label: '常绿', blinking: false }
            : { color: flashOn ? 'yellow' : 'off', seconds: null, label: '黄闪', blinking: true },
        banner: BANNERS.YELLOW_FLASH,
      });
    }

    if (this.mode === 'manual') {
      var mColor = 'red';
      var lColor = 'red';
      if (this.manualKey === 'MAIN_GREEN') {
        mColor = 'green';
      } else if (this.manualKey === 'MAIN_YELLOW') {
        mColor = 'yellow';
      } else if (this.manualKey === 'LEFT_GREEN') {
        lColor = 'green';
      }

      var rightManual =
        rightMode === 'always_green'
          ? { color: 'green', seconds: null, label: '常绿', blinking: false }
          : { color: mColor, seconds: null, label: '手动', blinking: false };

      return Object.assign(stateBase, {
        phaseId: 'MANUAL_' + this.manualKey,
        manualKey: this.manualKey,
        main: { color: mColor, seconds: null, label: '手动', blinking: false },
        left: { color: lColor, seconds: null, label: '手动', blinking: false },
        right: rightManual,
        banner: BANNERS['MANUAL_' + this.manualKey] || BANNERS.MANUAL_MAIN_GREEN,
      });
    }

    // Auto cycle mode
    var phase = this._currentPhase();
    var secs = this._computeAutoSeconds();
    var mainBlinking =
      !this.paused &&
      (phase.id === 'MAIN_GREEN' || phase.id === 'MAIN_YELLOW') &&
      secs.mainSec <= 3;
    var leftBlinking =
      !this.paused &&
      (phase.id === 'LEFT_GREEN' || phase.id === 'LEFT_YELLOW') &&
      secs.leftSec <= 3;

    var rightAuto =
      rightMode === 'always_green'
        ? { color: 'green', seconds: null, label: '常绿', blinking: false }
        : {
            color: phase.mainColor,
            seconds: secs.mainSec,
            label: null,
            blinking: mainBlinking,
          };

    return Object.assign(stateBase, {
      phaseId: phase.id,
      main: {
        color: phase.mainColor,
        seconds: secs.mainSec,
        label: null,
        blinking: mainBlinking,
      },
      left: {
        color: phase.leftColor,
        seconds: secs.leftSec,
        label: null,
        blinking: leftBlinking,
      },
      right: rightAuto,
      banner: BANNERS[phase.id],
    });
  };

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    LIMITS: LIMITS,
    SPEECH_PROMPTS: SPEECH_PROMPTS,
    computePhases: computePhases,
    sanitizeConfig: sanitizeConfig,
    TrafficEngine: TrafficEngine,
  };
});
