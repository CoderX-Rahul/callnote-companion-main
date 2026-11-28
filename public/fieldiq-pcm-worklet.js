/* global AudioWorkletProcessor, registerProcessor */
class FieldIqPcmProcessor extends AudioWorkletProcessor {
  block = new Float32Array(2048);
  length = 0;

  constructor() {
    super();
    this.port.onmessage = (event) => {
      if (event.data !== "flush") return;
      if (this.length) {
        const tail = this.block.slice(0, this.length);
        this.port.postMessage(tail, [tail.buffer]);
        this.length = 0;
      }
      this.port.postMessage("flushed");
    };
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.block[this.length++] = sample;
      if (this.length === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(2048);
        this.length = 0;
      }
    }
    return true;
  }
}
registerProcessor("fieldiq-pcm", FieldIqPcmProcessor);
