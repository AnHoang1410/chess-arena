/**
 * Procedural Web Audio API sound effects (zero external mp3 files).
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  _ensureCtx() {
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

  _tone(freqStart, freqEnd, duration, type = 'triangle', gainPeak = 0.14, delay = 0) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playMove() {
    this._tone(240, 115, 0.075, 'triangle', 0.15);
  }

  playCapture() {
    this._tone(190, 72, 0.11, 'sawtooth', 0.13);
    this._tone(340, 140, 0.06, 'triangle', 0.09, 0.015);
  }

  playCastle() {
    this._tone(230, 110, 0.07, 'triangle', 0.13, 0);
    this._tone(290, 130, 0.07, 'triangle', 0.13, 0.09);
  }

  playCheck() {
    this._tone(580, 520, 0.14, 'sine', 0.12, 0);
    this._tone(780, 700, 0.18, 'sine', 0.1, 0.08);
  }

  playGameOver() {
    this._tone(440, 440, 0.22, 'triangle', 0.12, 0);
    this._tone(370, 370, 0.22, 'triangle', 0.12, 0.14);
    this._tone(293, 293, 0.35, 'triangle', 0.14, 0.28);
  }
}

export const soundEngine = new SoundEngine();
