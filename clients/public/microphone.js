// An AudioContext configured at 16 kHz provides resampled mono data.
// Transfer each 100 ms block, including a short final block on key release.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new DataView(new ArrayBuffer(3200));
    this.offset = 0;
    this.closed = false;
    this.paused = false;
    this.peak = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') {
        this.closed = true;
        this.flush();
        this.port.postMessage({ done: true });
      } else this.paused = data === 'pause';
    };
  }
  flush() {
    if (!this.offset) return;
    const bytes = new Uint8Array(this.samples.buffer.slice(0, this.offset));
    this.port.postMessage({ bytes, peak: this.peak }, [bytes.buffer]);
    this.peak = 0;
    this.offset = 0;
  }
  process(inputs) {
    if (this.closed) return false;
    if (!this.paused && inputs[0]?.[0])
      for (const sample of inputs[0][0]) {
        const value = Math.max(-1, Math.min(1, sample));
        this.peak = Math.max(Math.abs(value), this.peak);
        this.samples.setInt16(this.offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
        this.offset += 2;
        if (this.offset === 3200) this.flush();
      }
    return true;
  }
}
registerProcessor('microphone', Microphone);
