// Result sounds.  One AudioContext, one sound at a time: a new result cuts off
// the old one so fast scanning never builds up a queue.
//
// Pitches stay above about 120 Hz because phone speakers cannot play lower.

// [wave, start Hz, end Hz, start s, length s, level]
const NOTES = {
  coin: [["square", 988, 988, 0, 0.07, 0.35], ["square", 1319, 1319, 0.07, 0.26, 0.35]],
  jackpot: [
    ["square", 523, 523, 0, 0.09, 0.35], ["square", 659, 659, 0.09, 0.09, 0.35],
    ["square", 784, 784, 0.18, 0.09, 0.35], ["square", 1047, 1047, 0.27, 0.12, 0.35],
    ["square", 784, 784, 0.39, 0.09, 0.35], ["square", 1047, 1047, 0.48, 0.5, 0.4],
    ["triangle", 1319, 1319, 0.48, 0.5, 0.4],
  ],
  "soft-up": [["sine", 440, 440, 0, 0.11, 0.6], ["sine", 660, 660, 0.11, 0.2, 0.6]],
  "double-beep": [["triangle", 740, 740, 0, 0.1, 0.9], ["triangle", 740, 740, 0.18, 0.1, 0.9]],
  "low-thud": [["triangle", 260, 125, 0, 0.26, 1], ["square", 130, 125, 0, 0.12, 0.25]],
  chime: [["sine", 1568, 1568, 0, 0.5, 0.5], ["sine", 2349, 2349, 0, 0.3, 0.2]],
  // Used only if the recorded files cannot be loaded.
  "pickup-mid": [["triangle", 660, 880, 0, 0.22, 0.8]],
  "pickup-high": [["triangle", 880, 1320, 0, 0.16, 0.8], ["triangle", 1320, 1760, 0.16, 0.22, 0.8]],
};
const RECORDED = {
  "pickup-mid": "./sounds/pickup_mid.wav",
  "pickup-high": "./sounds/pickup_high.wav",
  "confirm-beep": "./sounds/scan.wav",
};

export class SoundPlayer {
  /** getSettings returns settings.sound. */
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.context = null;
    this.buffers = new Map();
    this.current = null;
    this.lastPlayed = null;
  }

  /** Must be called from a tap or key press: browsers block sound until then. */
  unlock() {
    if (!this.context) {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!Context) return;
      this.context = new Context();
      for (const [id, url] of Object.entries(RECORDED)) {
        fetch(url)
          .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((bytes) => this.context.decodeAudioData(bytes))
          .then((buffer) => this.buffers.set(id, buffer))
          .catch((error) => console.warn(`sound ${id} could not be loaded`, error));
      }
    }
    this.#resume();
  }

  play(id, { preview = false } = {}) {
    const { enabled, volume } = this.getSettings();
    this.stop();
    this.lastPlayed = id;
    if (!this.context || id === "none" || (!enabled && !preview)) return;
    this.#resume(); // phones suspend audio when the page goes to the background

    const output = this.context.createGain();
    output.gain.value = volume;
    output.connect(this.context.destination);
    const sources = this.buffers.has(id) ? [this.#recorded(id, output)] : this.#synth(NOTES[id] ?? [], output);
    this.current = { output, sources };
  }

  stop() {
    if (!this.current) return;
    const { output, sources } = this.current;
    this.current = null;
    const now = this.context.currentTime;
    // A 15 ms fade avoids a click.
    output.gain.setValueAtTime(output.gain.value, now);
    output.gain.linearRampToValueAtTime(0, now + 0.015);
    for (const source of sources) {
      try {
        source.stop(now + 0.02);
      } catch {
        // Already finished.
      }
    }
    setTimeout(() => output.disconnect(), 60);
  }

  #resume() {
    if (this.context.state !== "running") this.context.resume().catch(() => {});
  }

  #recorded(id, output) {
    const source = this.context.createBufferSource();
    source.buffer = this.buffers.get(id);
    source.connect(output);
    source.start();
    return source;
  }

  #synth(notes, output) {
    const base = this.context.currentTime + 0.005;
    return notes.map(([type, from, to, at, length, level]) => {
      const start = base + at;
      const oscillator = this.context.createOscillator();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(from, start);
      if (to !== from) oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
      const envelope = this.context.createGain();
      envelope.gain.setValueAtTime(0, start);
      envelope.gain.linearRampToValueAtTime(level, start + 0.008);
      envelope.gain.setValueAtTime(level, start + length * 0.5);
      envelope.gain.exponentialRampToValueAtTime(0.001, start + length);
      oscillator.connect(envelope).connect(output);
      oscillator.start(start);
      oscillator.stop(start + length + 0.01);
      return oscillator;
    });
  }
}
