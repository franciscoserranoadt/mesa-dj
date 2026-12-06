// Keylock: corrector de tono en tiempo real (dos cabezales de lectura con fundido cruzado).
// El plato se reproduce más rápido o más lento (cambia tempo y tono) y aquí se devuelve el tono
// a su sitio: ratio = 1 / velocidad. Con ratio 1 solo aplica un retardo fijo de W/2, el mismo
// que el retardo medio cuando corrige, así los dos platos siguen cuadrados con SYNC.
class KeylockProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.W = 2048;                       // ventana (~46 ms): buen equilibrio para música electrónica
    this.N = 16384;                      // búfer circular
    this.buf = [new Float32Array(this.N), new Float32Array(this.N)];
    this.w = 0;                          // posición de escritura
    this.phase = 0;                      // fase del cabezal 1 (0..1); el 2 va desfasado 0,5
    this.ratio = 1;
    this.target = 1;

  }
  read(ch, delay) {
    let p = this.w - delay;
    while (p < 0) p += this.N;
    const i = Math.floor(p), f = p - i;
    const b = this.buf[ch];
    return b[i % this.N] * (1 - f) + b[(i + 1) % this.N] * f;
  }
  process(inputs, outputs, params) {
    this.target = params.ratio[0];
    const inp = inputs[0], out = outputs[0];
    if (!out || !out.length) return true;
    const n = out[0].length, W = this.W;
    for (let s = 0; s < n; s++) {
      // el ratio cambia suave (evita saltos al mover el pitch)
      this.ratio += (this.target - this.ratio) * 0.002;
      const r = this.ratio;
      for (let ch = 0; ch < 2; ch++) {
        const x = inp && inp.length ? (inp[Math.min(ch, inp.length - 1)][s] || 0) : 0;
        this.buf[ch][this.w] = x;
      }
      let y0, y1;
      if (Math.abs(1 - r) < 1e-4) {
        // sin corrección: un solo cabezal a retardo fijo W/2
        this.phase = 0.5;
        y0 = this.read(0, W * 0.5); y1 = this.read(1, W * 0.5);
      } else {
        this.phase += (1 - r) / W;
        this.phase -= Math.floor(this.phase);
        const p1 = this.phase, p2 = (this.phase + 0.5) % 1;
        const g1 = Math.sin(Math.PI * p1) ** 2, g2 = Math.sin(Math.PI * p2) ** 2;   // suman 1
        const d1 = 1 + p1 * (W - 2), d2 = 1 + p2 * (W - 2);
        y0 = this.read(0, d1) * g1 + this.read(0, d2) * g2;
        y1 = this.read(1, d1) * g1 + this.read(1, d2) * g2;
      }
      out[0][s] = y0;
      if (out[1]) out[1][s] = y1;
      this.w = (this.w + 1) % this.N;
    }
    return true;
  }
}
registerProcessor('keylock', KeylockProcessor);
