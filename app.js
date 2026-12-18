(function () {
  'use strict';

  var EngineLib = window.TrafficLightEngine;
  var STORAGE_KEY = 'kids_traffic_light_v1';

  var defaultPrefs = {
    redSec: EngineLib.DEFAULT_CONFIG.redSec,
    greenSec: EngineLib.DEFAULT_CONFIG.greenSec,
    yellowSec: EngineLib.DEFAULT_CONFIG.yellowSec,
    rightMode: EngineLib.DEFAULT_CONFIG.rightMode,
    voiceEnabled: true,
    sfxEnabled: true,
    childLock: false,
  };

  function loadPrefs() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, defaultPrefs);
      var parsed = JSON.parse(raw);
      return {
        redSec: typeof parsed.redSec === 'number' ? parsed.redSec : defaultPrefs.redSec,
        greenSec: typeof parsed.greenSec === 'number' ? parsed.greenSec : defaultPrefs.greenSec,
        yellowSec: typeof parsed.yellowSec === 'number' ? parsed.yellowSec : defaultPrefs.yellowSec,
        rightMode: parsed.rightMode === 'sync_main' ? 'sync_main' : 'always_green',
        voiceEnabled: parsed.voiceEnabled !== false,
        sfxEnabled: parsed.sfxEnabled !== false,
        childLock: Boolean(parsed.childLock),
      };
    } catch (_) {
      return Object.assign({}, defaultPrefs);
    }
  }

  function savePrefs(prefs) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch (_) {
      // Ignore private-mode storage restrictions
    }
  }

  var prefs = loadPrefs();
  var engine = new EngineLib.TrafficEngine(prefs);
  prefs.redSec = engine.config.redSec;
  prefs.greenSec = engine.config.greenSec;
  prefs.yellowSec = engine.config.yellowSec;
  prefs.rightMode = engine.config.rightMode;

  /* ---------------- Audio & Chinese Speech Manager ---------------- */
  function AudioManager() {
    this.ctx = null;
    this.unlocked = false;
    this.zhVoice = null;
    this.speechTimer = null;
    this._setupVoices();
  }

  AudioManager.prototype._setupVoices = function () {
    if (!('speechSynthesis' in window)) return;
    var self = this;
    function pickVoice() {
      try {
        var voices = window.speechSynthesis.getVoices() || [];
        var zh =
          voices.find(function (v) {
            return /^zh[-_]CN/i.test(v.lang);
          }) ||
          voices.find(function (v) {
            return /^zh/i.test(v.lang);
          }) ||
          null;
        self.zhVoice = zh;
      } catch (_) {}
    }
    pickVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    } else {
      window.speechSynthesis.onvoiceschanged = pickVoice;
    }
  };

  AudioManager.prototype.unlock = function () {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx && !this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () {});
      }
      this.unlocked = true;
    } catch (_) {}
  };

  AudioManager.prototype._playTone = function (freq, durationSec, delaySec, gainVal, type) {
    if (!prefs.sfxEnabled || !this.ctx) return;
    try {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () {});
      }
      var startAt = this.ctx.currentTime + (delaySec || 0);
      var osc = this.ctx.createOscillator();
      var gain = this.ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(gainVal || 0.16, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + durationSec + 0.02);
    } catch (_) {}
  };

  AudioManager.prototype.playCountdownTick = function (secLeft) {
    var freq = secLeft === 1 ? 988 : 784;
    this._playTone(freq, 0.12, 0, 0.14, 'triangle');
  };

  AudioManager.prototype.playPhaseChime = function (phaseId) {
    if (!prefs.sfxEnabled || !this.ctx) return;
    if (phaseId === 'MAIN_GREEN' || phaseId === 'LEFT_GREEN' || phaseId === 'MANUAL_MAIN_GREEN' || phaseId === 'MANUAL_LEFT_GREEN') {
      this._playTone(523.25, 0.13, 0, 0.15, 'triangle');
      this._playTone(659.25, 0.13, 0.09, 0.15, 'triangle');
      this._playTone(783.99, 0.22, 0.18, 0.16, 'triangle');
    } else if (phaseId === 'MAIN_YELLOW' || phaseId === 'LEFT_YELLOW' || phaseId === 'MANUAL_MAIN_YELLOW' || phaseId === 'YELLOW_FLASH') {
      this._playTone(659.25, 0.14, 0, 0.14, 'sine');
      this._playTone(587.33, 0.18, 0.12, 0.14, 'sine');
    } else if (phaseId === 'ALL_RED' || phaseId === 'MANUAL_ALL_RED') {
      this._playTone(440, 0.15, 0, 0.14, 'sine');
      this._playTone(349.23, 0.22, 0.12, 0.14, 'sine');
    }
  };

  AudioManager.prototype.speak = function (text) {
    if (!prefs.voiceEnabled || !text || !('speechSynthesis' in window)) return;
    var self = this;
    try {
      if (self.speechTimer) {
        clearTimeout(self.speechTimer);
        self.speechTimer = null;
      }
      var synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
      // iOS WebKit bug workaround: avoid synchronous cancel() + speak()
      self.speechTimer = setTimeout(function () {
        try {
          var u = new SpeechSynthesisUtterance(text);
          u.lang = 'zh-CN';
          if (self.zhVoice) u.voice = self.zhVoice;
          u.rate = 0.96;
          u.pitch = 1.12;
          u.volume = 1.0;
          synth.speak(u);
        } catch (_) {}
      }, 35);
    } catch (_) {}
  };

  AudioManager.prototype.stopAll = function () {
    if (this.speechTimer) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    try {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {}
  };

  var audio = new AudioManager();

  /* ---------------- Wake Lock Manager ---------------- */
  var wakeSentinel = null;
  var wakeStatusEl = document.getElementById('wake-status');

  function updateWakeBadge(text) {
    if (wakeStatusEl) wakeStatusEl.textContent = text;
  }

  function requestWakeLock() {
    if (!('wakeLock' in navigator)) {
      updateWakeBadge('浏览器暂不支持');
      return;
    }
    navigator.wakeLock
      .request('screen')
      .then(function (sentinel) {
        wakeSentinel = sentinel;
        updateWakeBadge('已开启常亮');
        sentinel.addEventListener('release', function () {
          wakeSentinel = null;
          if (document.visibilityState === 'visible') {
            updateWakeBadge('已释放');
          }
        });
      })
      .catch(function () {
        updateWakeBadge('受限（可调 iPad 锁定）');
      });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && started && !wakeSentinel) {
      requestWakeLock();
    }
  });

  /* ---------------- DOM References ---------------- */
  var el = {
    scene: document.getElementById('scene'),
    banner: document.getElementById('status-banner'),
    bannerEmoji: document.getElementById('banner-emoji'),
    bannerText: document.getElementById('banner-text'),
    pausedBadge: document.getElementById('paused-badge'),

    mainLed: document.getElementById('main-led'),
    mainDigits: document.getElementById('main-digits'),
    mainRed: document.getElementById('main-lamp-red'),
    mainYellow: document.getElementById('main-lamp-yellow'),
    mainGreen: document.getElementById('main-lamp-green'),

    leftLamp: document.getElementById('left-lamp'),
    leftLed: document.getElementById('left-led'),
    leftDigits: document.getElementById('left-digits'),

    rightLamp: document.getElementById('right-lamp'),
    rightLed: document.getElementById('right-led'),
    rightDigits: document.getElementById('right-digits'),

    quickMuteBtn: document.getElementById('quick-mute-btn'),
    quickMuteIcon: document.getElementById('quick-mute-icon'),
    settingsBtn: document.getElementById('settings-btn'),
    holdProgress: document.getElementById('hold-ring-progress'),
    holdTip: document.getElementById('hold-tip'),

    startOverlay: document.getElementById('start-overlay'),
    startSoundBtn: document.getElementById('start-sound-btn'),
    startSilentBtn: document.getElementById('start-silent-btn'),

    drawerBackdrop: document.getElementById('drawer-backdrop'),
    drawer: document.getElementById('parent-drawer'),
    drawerCloseBtn: document.getElementById('drawer-close-btn'),
    cycleSummary: document.getElementById('cycle-summary'),
    pauseBtn: document.getElementById('pause-btn'),
    restartBtn: document.getElementById('restart-btn'),
    yellowFlashBtn: document.getElementById('yellow-flash-btn'),
    resumeAutoBtn: document.getElementById('resume-auto-btn'),
    resetDurationsBtn: document.getElementById('reset-durations-btn'),
    redAdjustedNote: document.getElementById('red-adjusted-note'),

    valRed: document.getElementById('val-redSec'),
    valGreen: document.getElementById('val-greenSec'),
    valYellow: document.getElementById('val-yellowSec'),

    toggleVoice: document.getElementById('toggle-voice'),
    toggleSfx: document.getElementById('toggle-sfx'),
    toggleChildLock: document.getElementById('toggle-child-lock'),
  };

  var manualButtons = Array.prototype.slice.call(document.querySelectorAll('[data-manual]'));
  var segButtons = Array.prototype.slice.call(document.querySelectorAll('[data-right-mode]'));
  var stepButtons = Array.prototype.slice.call(document.querySelectorAll('.step-btn'));

  function formatDisplay(info) {
    if (info.seconds !== null && info.seconds !== undefined) {
      return { text: String(info.seconds).padStart(2, '0'), isText: false };
    }
    if (info.label) {
      return { text: info.label, isText: true };
    }
    return { text: '--', isText: true };
  }

  function render() {
    var st = engine.getState();

    // Banner
    el.scene.setAttribute('data-tone', st.banner.tone);
    el.banner.setAttribute('data-tone', st.banner.tone);
    el.bannerEmoji.textContent = st.banner.emoji;
    el.bannerText.textContent = st.banner.text;
    el.pausedBadge.hidden = !st.paused;

    // Main lamps
    el.mainRed.setAttribute('data-lit', st.main.color === 'red' ? 'true' : 'false');
    el.mainYellow.setAttribute('data-lit', st.main.color === 'yellow' ? 'true' : 'false');
    el.mainGreen.setAttribute('data-lit', st.main.color === 'green' ? 'true' : 'false');

    el.mainRed.classList.toggle('blinking', st.main.blinking && st.main.color === 'red');
    el.mainYellow.classList.toggle('blinking', st.main.blinking && st.main.color === 'yellow');
    el.mainGreen.classList.toggle('blinking', st.main.blinking && st.main.color === 'green');

    var mainDisp = formatDisplay(st.main);
    el.mainLed.setAttribute('data-color', st.main.color);
    el.mainDigits.textContent = mainDisp.text;
    el.mainDigits.classList.toggle('led-text', mainDisp.isText);

    // Left lamp
    el.leftLamp.setAttribute('data-color', st.left.color);
    el.leftLamp.classList.toggle('blinking', Boolean(st.left.blinking));
    var leftDisp = formatDisplay(st.left);
    el.leftLed.setAttribute('data-color', st.left.color);
    el.leftDigits.textContent = leftDisp.text;
    el.leftDigits.classList.toggle('led-text', leftDisp.isText);

    // Right lamp
    el.rightLamp.setAttribute('data-color', st.right.color);
    el.rightLamp.classList.toggle('blinking', Boolean(st.right.blinking));
    var rightDisp = formatDisplay(st.right);
    el.rightLed.setAttribute('data-color', st.right.color);
    el.rightDigits.textContent = rightDisp.text;
    el.rightDigits.classList.toggle('led-text', rightDisp.isText);

    // Quick mute button icon
    var anySound = prefs.voiceEnabled || prefs.sfxEnabled;
    el.quickMuteIcon.textContent = anySound ? '🔊' : '🔇';

    // Drawer controls state
    el.pauseBtn.textContent = st.paused ? '▶ 继续计时' : '⏸ 暂停计时';
    el.pauseBtn.classList.toggle('active', st.paused);
    el.yellowFlashBtn.classList.toggle('active', st.mode === 'yellow_flash');
    el.resumeAutoBtn.hidden = st.mode === 'auto';

    manualButtons.forEach(function (btn) {
      var key = btn.getAttribute('data-manual');
      btn.classList.toggle('active', st.mode === 'manual' && st.manualKey === key);
    });

    segButtons.forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-right-mode') === st.config.rightMode);
    });

    el.valRed.textContent = st.config.redSec + 's';
    el.valGreen.textContent = st.config.greenSec + 's';
    el.valYellow.textContent = st.config.yellowSec + 's';

    el.cycleSummary.textContent =
      '当前周期：红 ' +
      st.effectiveRedSec +
      's · 绿 ' +
      st.config.greenSec +
      's · 黄 ' +
      st.config.yellowSec +
      's';

    if (st.adjustedNotice) {
      el.redAdjustedNote.hidden = false;
      el.redAdjustedNote.textContent =
        '提示：为了让主灯和左转错峰安全放行，实际红灯需 ≥ 绿灯 + 黄灯（当前已自动按 ' +
        st.effectiveRedSec +
        's 运行）。';
    } else {
      el.redAdjustedNote.hidden = true;
    }

    el.toggleVoice.checked = prefs.voiceEnabled;
    el.toggleSfx.checked = prefs.sfxEnabled;
    el.toggleChildLock.checked = prefs.childLock;
  }

  /* ---------------- Start & Drawer Management ---------------- */
  var started = false;
  var lastTime = performance.now();

  function startSimulator(withSound) {
    started = true;
    el.startOverlay.hidden = true;
    if (withSound) {
      prefs.voiceEnabled = true;
      prefs.sfxEnabled = true;
    } else {
      prefs.voiceEnabled = false;
      prefs.sfxEnabled = false;
    }
    savePrefs(prefs);
    audio.unlock();
    requestWakeLock();
    lastTime = performance.now();
    render();
    if (withSound) {
      var st = engine.getState();
      audio.playPhaseChime(st.phaseId);
      audio.speak(EngineLib.SPEECH_PROMPTS[st.phaseId] || EngineLib.SPEECH_PROMPTS.MAIN_GREEN);
    }
  }

  el.startSoundBtn.addEventListener('click', function () {
    startSimulator(true);
  });

  el.startSilentBtn.addEventListener('click', function () {
    startSimulator(false);
  });

  function openDrawer() {
    el.drawerBackdrop.hidden = false;
    el.drawer.classList.add('open');
    el.drawer.setAttribute('aria-hidden', 'false');
    render();
  }

  function closeDrawer() {
    el.drawer.classList.remove('open');
    el.drawer.setAttribute('aria-hidden', 'true');
    el.drawerBackdrop.hidden = true;
  }

  el.drawerCloseBtn.addEventListener('click', closeDrawer);
  el.drawerBackdrop.addEventListener('click', closeDrawer);

  /* Quick Mute */
  el.quickMuteBtn.addEventListener('click', function () {
    audio.unlock();
    var anyOn = prefs.voiceEnabled || prefs.sfxEnabled;
    if (anyOn) {
      prefs.voiceEnabled = false;
      prefs.sfxEnabled = false;
      audio.stopAll();
    } else {
      prefs.voiceEnabled = true;
      prefs.sfxEnabled = true;
      var st = engine.getState();
      audio.playPhaseChime(st.phaseId);
    }
    savePrefs(prefs);
    render();
  });

  /* Settings Button (Single tap vs 1.2s Hold when Child Lock enabled) */
  var holdTimer = null;
  var holdRaf = null;
  var holdStart = 0;
  var tipTimer = null;
  var HOLD_DURATION = 1200;
  var RING_CIRCUMFERENCE = 119.38;

  function resetHoldUI() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (holdRaf) {
      cancelAnimationFrame(holdRaf);
      holdRaf = null;
    }
    el.settingsBtn.classList.remove('holding');
    el.holdProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  }

  function showHoldTip() {
    el.holdTip.classList.add('visible');
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(function () {
      el.holdTip.classList.remove('visible');
    }, 1800);
  }

  el.settingsBtn.addEventListener('click', function (e) {
    if (!prefs.childLock) {
      openDrawer();
      return;
    }
    e.preventDefault();
  });

  el.settingsBtn.addEventListener('pointerdown', function (e) {
    if (!prefs.childLock) return;
    e.preventDefault();
    holdStart = performance.now();
    el.settingsBtn.classList.add('holding');

    function animateRing() {
      var elapsed = performance.now() - holdStart;
      var pct = Math.min(1, elapsed / HOLD_DURATION);
      el.holdProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - pct));
      if (pct < 1 && holdTimer) {
        holdRaf = requestAnimationFrame(animateRing);
      }
    }
    holdRaf = requestAnimationFrame(animateRing);

    holdTimer = setTimeout(function () {
      resetHoldUI();
      openDrawer();
    }, HOLD_DURATION);
  });

  el.settingsBtn.addEventListener('pointerup', function () {
    if (!prefs.childLock) return;
    if (holdTimer) {
      resetHoldUI();
      showHoldTip();
    }
  });

  el.settingsBtn.addEventListener('pointercancel', resetHoldUI);
  el.settingsBtn.addEventListener('pointerleave', resetHoldUI);

  /* Drawer Interactions */
  el.pauseBtn.addEventListener('click', function () {
    audio.unlock();
    engine.setPaused(!engine.paused);
    render();
  });

  el.restartBtn.addEventListener('click', function () {
    audio.unlock();
    var res = engine.restart();
    render();
    audio.playPhaseChime(res.state.phaseId);
    audio.speak(res.speech);
  });

  el.yellowFlashBtn.addEventListener('click', function () {
    audio.unlock();
    var nextFlash = engine.mode !== 'yellow_flash';
    var res = engine.setYellowFlash(nextFlash);
    render();
    audio.playPhaseChime(res.state.phaseId);
    audio.speak(res.speech);
  });

  el.resumeAutoBtn.addEventListener('click', function () {
    audio.unlock();
    var res = engine.resumeAuto();
    render();
    audio.playPhaseChime(res.state.phaseId);
    audio.speak(res.speech);
  });

  manualButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      audio.unlock();
      var key = btn.getAttribute('data-manual');
      var res = engine.setManual(key);
      render();
      audio.playPhaseChime(res.state.phaseId);
      audio.speak(res.speech);
    });
  });

  stepButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-dur');
      var delta = Number(btn.getAttribute('data-delta'));
      var patch = {};
      patch[key] = (engine.config[key] || 0) + delta;
      var st = engine.setConfig(patch);
      prefs.redSec = st.config.redSec;
      prefs.greenSec = st.config.greenSec;
      prefs.yellowSec = st.config.yellowSec;
      savePrefs(prefs);
      render();
    });
  });

  el.resetDurationsBtn.addEventListener('click', function () {
    var st = engine.setConfig({
      redSec: EngineLib.DEFAULT_CONFIG.redSec,
      greenSec: EngineLib.DEFAULT_CONFIG.greenSec,
      yellowSec: EngineLib.DEFAULT_CONFIG.yellowSec,
    });
    prefs.redSec = st.config.redSec;
    prefs.greenSec = st.config.greenSec;
    prefs.yellowSec = st.config.yellowSec;
    savePrefs(prefs);
    render();
  });

  segButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var mode = btn.getAttribute('data-right-mode');
      var st = engine.setConfig({ rightMode: mode });
      prefs.rightMode = st.config.rightMode;
      savePrefs(prefs);
      render();
    });
  });

  el.toggleVoice.addEventListener('change', function () {
    audio.unlock();
    prefs.voiceEnabled = el.toggleVoice.checked;
    if (!prefs.voiceEnabled) audio.stopAll();
    savePrefs(prefs);
    render();
  });

  el.toggleSfx.addEventListener('change', function () {
    audio.unlock();
    prefs.sfxEnabled = el.toggleSfx.checked;
    savePrefs(prefs);
    render();
  });

  el.toggleChildLock.addEventListener('change', function () {
    prefs.childLock = el.toggleChildLock.checked;
    savePrefs(prefs);
    render();
  });

  /* ---------------- Preview Query Params (Non-intrusive) ---------------- */
  try {
    var params = new URLSearchParams(window.location.search);
    var previewPhase = params.get('phase');
    if (previewPhase === 'YELLOW_FLASH') {
      engine.setYellowFlash(true);
    } else if (previewPhase) {
      engine.jumpToPhaseForPreview(previewPhase);
    }
    if (params.get('autostart') === '1') {
      started = true;
      el.startOverlay.hidden = true;
    }
    if (params.get('drawer') === '1') {
      started = true;
      el.startOverlay.hidden = true;
      openDrawer();
    }
  } catch (_) {}

  /* ---------------- Main Loop ---------------- */
  function frame(now) {
    var dt = now - lastTime;
    lastTime = now;

    if (started && dt > 0) {
      var events = engine.tick(dt);
      if (events.phaseChange) {
        audio.playPhaseChime(events.phaseChange.to);
        audio.speak(events.phaseChange.speech);
      } else if (events.countdownBeep.length > 0) {
        audio.playCountdownTick(events.countdownBeep[0].seconds);
      }
      render();
    }

    requestAnimationFrame(frame);
  }

  render();
  requestAnimationFrame(frame);
})();
