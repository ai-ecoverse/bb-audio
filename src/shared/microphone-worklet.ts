/**
 * Runs in an AudioWorklet: averages the input down to 24 kHz and posts 40 ms
 * blocks of 16-bit PCM with their peak level. Served by the plugin's own route
 * because a page's content security policy may refuse a blob: script.
 */
export const MICROPHONE_WORKLET = `
class BbMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 24000;
    this.block = new Int16Array(960);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.position = 0;
    this.peak = 0;
  }
  push(sample) {
    const value = Math.max(-1, Math.min(1, sample));
    this.peak = Math.max(this.peak, Math.abs(value));
    this.block[this.filled++] = Math.round(value * 32767);
    if (this.filled < this.block.length) return;
    this.port.postMessage({ pcm: this.block.buffer, peak: this.peak }, [this.block.buffer]);
    this.block = new Int16Array(960);
    this.filled = 0;
    this.peak = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i];
      this.count++;
      this.position++;
      if (this.position < this.ratio) continue;
      this.push(this.sum / this.count);
      this.position -= this.ratio;
      this.sum = 0;
      this.count = 0;
    }
    return true;
  }
}
registerProcessor("bb-microphone", BbMicrophone);
`;
