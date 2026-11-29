export const FPS = 12;
export const MAX_SECONDS = 5;
const MEL_BINS = 24;
const WIDTH = 384;
const HEIGHT = 256;
const GRID_X = 112;
const GRID_Y = 75;
const FREQUENCIES = [1, 2, 4, 8, 16];
const SPATIAL = 2 + 4 * FREQUENCIES.length;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function randomGenerator(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function exampleAudio(sampleRate) {
  const signal = new Float32Array(sampleRate * MAX_SECONDS);
  const notes = [146.83, 220, 293.66, 329.63, 440, 369.99, 293.66, 220];
  for (let i = 0; i < signal.length; i++) {
    const time = i / sampleRate;
    const note = Math.floor(time / 0.58);
    const local = time - note * 0.58;
    const frequency = notes[note % notes.length];
    const envelope = (1 - Math.exp(-local * 55)) * Math.exp(-local * 4);
    const tone = Math.sin(2 * Math.PI * frequency * time) + 0.25 * Math.sin(4 * Math.PI * frequency * time);
    signal[i] = (0.19 * envelope * tone + 0.06 * Math.sin(2 * Math.PI * 73.42 * time))
      * Math.min(1, time * 10, (MAX_SECONDS - time) * 5);
  }
  return signal;
}

function fftPower(real) {
  const imaginary = new Float32Array(real.length);
  for (let i = 1, j = 0; i < real.length; i++) {
    let bit = real.length >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let length = 2; length <= real.length; length *= 2) {
    const half = length / 2;
    for (let offset = 0; offset < half; offset++) {
      const angle = -2 * Math.PI * offset / length;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      for (let start = offset; start < real.length; start += length) {
        const end = start + half;
        const r = real[end] * cosine - imaginary[end] * sine;
        const im = real[end] * sine + imaginary[end] * cosine;
        real[end] = real[start] - r;
        imaginary[end] = imaginary[start] - im;
        real[start] += r;
        imaginary[start] += im;
      }
    }
  }
  return real.subarray(0, real.length / 2).map((r, i) => r * r + imaginary[i] * imaginary[i]);
}

function extractAudio(pcm, sampleRate) {
  const fftSize = 2048;
  const maxMel = 2595 * Math.log10(1 + Math.min(8500, sampleRate / 2) / 700);
  const maxFrames = Math.max(1, Math.ceil(pcm.length / sampleRate * FPS));
  const window = Float32Array.from({length: fftSize}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (fftSize - 1)));
  const melBanks = Array.from({length: MEL_BINS}, () => []);
  for (let bin = 1; bin < fftSize / 2; bin++) {
    const position = 2595 * Math.log10(1 + bin * sampleRate / fftSize / 700) * (MEL_BINS + 1) / maxMel;
    for (let band = Math.max(0, Math.floor(position) - 1); band <= Math.min(MEL_BINS - 1, Math.floor(position)); band++) {
      melBanks[band].push([bin, Math.max(0, 1 - Math.abs(position - (band + 1)))]);
    }
  }
  const bands = [];
  const energy = [];
  let largest = 0;
  for (let frame = 0; frame < maxFrames; frame++) {
    const center = Math.round((frame + 0.5) * sampleRate / FPS);
    const values = window.map((weight, i) => (pcm[center + i - fftSize / 2] ?? 0) * weight);
    const power = fftPower(values);
    const current = melBanks.map(bank => Math.log1p(bank.reduce((sum, [bin, weight]) => sum + power[bin] * weight, 0)));
    largest = Math.max(largest, ...current);
    bands.push(current);
    energy.push(current.reduce((sum, value, i) => sum + value * (i < 8 ? 1.5 : 1), 0));
  }
  const sorted = [...energy].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) * 0.1)];
  const high = sorted[Math.floor((sorted.length - 1) * 0.9)];
  return {
    bands: bands.map(row => row.map(value => value / Math.max(largest, 1e-6))),
    energy: energy.map((value, i) => {
      const smooth = (value * 2 + (energy[i - 1] ?? value) + (energy[i + 1] ?? value)) / 4;
      return clamp((smooth - low) / Math.max(high - low, 1e-6), 0, 1);
    }),
  };
}

function encodePosition(input, x, y) {
  input[0] = x;
  input[1] = y;
  let index = 2;
  for (const frequency of FREQUENCIES) {
    const angle = Math.PI * frequency;
    input[index++] = Math.sin(x * angle);
    input[index++] = Math.sin(y * angle);
    input[index++] = Math.cos(x * angle);
    input[index++] = Math.cos(y * angle);
  }
}

class ColorNetwork {
  constructor(random) {
    this.input = new Float32Array(SPATIAL + MEL_BINS);
    const dimensions = [this.input.length, 36, 24, 3];
    this.layers = dimensions.slice(1).map((count, index) => {
      const inputs = dimensions[index];
      const stride = inputs + 1;
      const scale = Math.sqrt(6 / (inputs + count));
      const weights = Float32Array.from({length: stride * count}, () => (random() * 2 - 1) * scale);
      return {
        count, inputs, stride, weights,
        grad: new Float32Array(weights.length),
        first: new Float32Array(weights.length),
        second: new Float32Array(weights.length),
        values: new Float32Array(count),
        delta: new Float32Array(count),
      };
    });
  }

  forward() {
    let input = this.input;
    for (let depth = 0; depth < this.layers.length; depth++) {
      const {count, inputs, stride, weights, values} = this.layers[depth];
      for (let unit = 0; unit < count; unit++) {
        const base = unit * stride;
        let sum = weights[base + inputs];
        for (let i = 0; i < inputs; i++) sum += input[i] * weights[base + i];
        values[unit] = depth === this.layers.length - 1 ? 1 / (1 + Math.exp(-sum)) : Math.tanh(sum);
      }
      input = values;
    }
    return input;
  }

  accumulate(rgb, importance) {
    const values = this.forward();
    let next = this.layers[this.layers.length - 1];
    for (let i = 0; i < 3; i++) {
      const error = values[i] - rgb[i];
      next.delta[i] = importance * (0.65 * error + 0.12 * Math.sign(error)) * values[i] * (1 - values[i]);
    }
    for (let depth = this.layers.length - 1; depth >= 0; depth--) {
      const layer = this.layers[depth];
      const previous = this.layers[depth - 1];
      const input = previous ? previous.values : this.input;
      if (previous) previous.delta.fill(0);
      for (let unit = 0; unit < layer.count; unit++) {
        const base = unit * layer.stride;
        const delta = layer.delta[unit];
        for (let i = 0; i < layer.inputs; i++) {
          layer.grad[base + i] += delta * input[i];
          if (previous) previous.delta[i] += delta * layer.weights[base + i];
        }
        layer.grad[base + layer.inputs] += delta;
      }
      if (previous) {
        for (let i = 0; i < previous.count; i++) previous.delta[i] *= 1 - previous.values[i] ** 2;
      }
    }
  }

  step(step, batch) {
    const firstCorrection = 1 - 0.9 ** step;
    const secondCorrection = 1 - 0.999 ** step;
    const rate = step < 330 ? 0.0035 : 0.0018;
    for (const {weights, grad, first, second} of this.layers) {
      for (let i = 0; i < weights.length; i++) {
        const slope = grad[i] / batch;
        first[i] = first[i] * 0.9 + slope * 0.1;
        second[i] = second[i] * 0.999 + slope * slope * 0.001;
        weights[i] -= rate * (first[i] / firstCorrection) / (Math.sqrt(second[i] / secondCorrection) + 1e-7);
        grad[i] = 0;
      }
    }
  }
}

function makeTrainingTargets(image, motion) {
  return [0, 0.5, 1].map(strength => {
    const pixels = new Float32Array(GRID_X * GRID_Y * 3);
    const importance = new Float32Array(GRID_X * GRID_Y);
    const inset = 0.10 * motion * strength;
    for (let y = 0; y < GRID_Y; y++) {
      for (let x = 0; x < GRID_X; x++) {
        const sx = Math.round((inset + x / (GRID_X - 1) * (1 - 2 * inset)) * (image.width - 1));
        const sy = Math.round((inset + y / (GRID_Y - 1) * (1 - 2 * inset)) * (image.height - 1));
        const index = y * GRID_X + x;
        const pixel = (sy * image.width + sx) * 4;
        for (let c = 0; c < 3; c++) pixels[index * 3 + c] = image.data[pixel + c] / 255;
        const neighbor = Math.min(sy + 2, image.height - 1) * image.width + sx;
        const edge = Math.abs(image.data[pixel] - image.data[neighbor * 4]) / 255;
        importance[index] = 0.7 + 1.4 * edge;
      }
    }
    return {pixels, importance};
  });
}

function train(network, image, audio, motion, random, progress) {
  const targets = makeTrainingTargets(image, motion);
  const grid = Array.from({length: GRID_X * GRID_Y}, (_, index) => {
    const encoded = new Float32Array(SPATIAL);
    encodePosition(encoded, (index % GRID_X) * 2 / (GRID_X - 1) - 1, Math.floor(index / GRID_X) * 2 / (GRID_Y - 1) - 1);
    return encoded;
  });
  const batchSize = 88;
  const steps = 600;
  for (let step = 1; step <= steps; step++) {
    const frame = Math.floor(random() * audio.bands.length);
    const level = Math.round(audio.energy[frame] * 2);
    const {pixels, importance} = targets[level];
    network.input.set(audio.bands[frame], SPATIAL);
    for (let sample = 0; sample < batchSize; sample++) {
      const index = Math.floor(random() * grid.length);
      network.input.set(grid[index]);
      network.accumulate(pixels.subarray(index * 3, index * 3 + 3), importance[index]);
    }
    network.step(step, batchSize);
    if (step % 20 === 0) progress('Training the color network', 8 + 71 * step / steps);
  }
}

function brush(pixels, x, y, radius, rgb, opacity) {
  for (let yy = Math.max(0, Math.floor(y - radius)); yy <= Math.min(HEIGHT - 1, Math.ceil(y + radius)); yy++) {
    for (let xx = Math.max(0, Math.floor(x - radius)); xx <= Math.min(WIDTH - 1, Math.ceil(x + radius)); xx++) {
      const strength = Math.max(0, 1 - ((x - xx) ** 2 + (y - yy) ** 2) / radius ** 2) * opacity;
      const index = (yy * WIDTH + xx) * 4;
      for (let c = 0; c < 3; c++) pixels[index + c] += (rgb[c] * 255 - pixels[index + c]) * strength;
    }
  }
}

function render(network, audio, settings, random, progress) {
  const canvas = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = 13;
    canvas[i + 1] = 17;
    canvas[i + 2] = 15;
    canvas[i + 3] = 255;
  }
  const walkers = Array.from({length: 56}, (_, i) => ({
    x: ((i % 8 + random()) / 8) * WIDTH,
    y: ((Math.floor(i / 8) + random()) / 7) * HEIGHT,
    heading: random() * Math.PI * 2,
  }));
  const frames = [];
  const regularSteps = 170 + settings.density * 115;
  for (let frame = 0; frame < audio.bands.length; frame++) {
    const energy = audio.energy[frame] * settings.motion / 2;
    network.input.set(audio.bands[frame].map(value => 0.5 + (value - 0.5) * settings.motion / 2), SPATIAL);
    const strokes = frame === 0 ? regularSteps * 8 : regularSteps;
    for (let stroke = 0; stroke < strokes; stroke++) {
      const walker = walkers[stroke % walkers.length];
      if (random() < 0.09) {
        walker.x = random() * WIDTH;
        walker.y = random() * HEIGHT;
      }
      walker.heading += (random() - 0.5) * (1.05 + energy);
      const distance = 1.5 + random() * 3 + energy * 3;
      const dx = Math.cos(walker.heading) * distance;
      const dy = Math.sin(walker.heading) * distance;
      if (walker.x + dx < 0 || walker.x + dx >= WIDTH || walker.y + dy < 0 || walker.y + dy >= HEIGHT) {
        walker.heading += Math.PI;
        continue;
      }
      encodePosition(network.input, 2 * walker.x / (WIDTH - 1) - 1, 2 * walker.y / (HEIGHT - 1) - 1);
      const rgb = network.forward();
      const radius = (0.85 + settings.width * 0.64) * (0.68 + random() * 0.58);
      const passes = Math.ceil(distance);
      for (let pass = 0; pass <= passes; pass++) {
        brush(canvas, walker.x + dx * pass / passes, walker.y + dy * pass / passes, radius, rgb, 0.30 + energy * 0.07);
      }
      walker.x += dx;
      walker.y += dy;
    }
    frames.push(canvas.slice().buffer);
    if (frame % 4 === 0) progress('Painting to the music', 80 + 19 * (frame + 1) / audio.bands.length);
  }
  return {frames, width: WIDTH, height: HEIGHT, fps: FPS};
}

export function generatePainting(image, pcm, sampleRate, settings, progress = () => {}) {
  if (!pcm.length || !image.width || !image.height) throw new Error('The studio needs an image and a playable audio excerpt.');
  const random = randomGenerator(1729);
  progress('Reading the music', 4);
  const audio = extractAudio(pcm, sampleRate);
  const network = new ColorNetwork(random);
  train(network, image, audio, settings.motion / 2, random, progress);
  return render(network, audio, settings, random, progress);
}
