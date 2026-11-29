export const FPS = 12;
export const MAX_SECONDS = 30;
export const EXAMPLE_SECONDS = 5;
const MIN_VISUAL_SECONDS = 2.4;
const END_HOLD_SECONDS = 0.45;
const MEL_BINS = 64;
const ZOOM_MEL_BINS = 96;
// Original Joy scale settings, used consistently for custom excerpts.
const ZOOM = {crops: [512, 406, 300], smoothSeconds: 0.5, holdSeconds: 0.6, thresholds: [0.50, 0.86]};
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
  const signal = new Float32Array(sampleRate * EXAMPLE_SECONDS);
  const notes = [146.83, 220, 293.66, 329.63, 440, 369.99, 293.66, 220];
  for (let i = 0; i < signal.length; i++) {
    const time = i / sampleRate;
    const note = Math.floor(time / 0.58);
    const local = time - note * 0.58;
    const frequency = notes[note % notes.length];
    const envelope = (1 - Math.exp(-local * 55)) * Math.exp(-local * 4);
    const tone = Math.sin(2 * Math.PI * frequency * time) + 0.25 * Math.sin(4 * Math.PI * frequency * time);
    signal[i] = (0.19 * envelope * tone + 0.06 * Math.sin(2 * Math.PI * 73.42 * time))
      * Math.min(1, time * 10, (EXAMPLE_SECONDS - time) * 5);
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

function percentile(sorted, share) {
  const index = (sorted.length - 1) * share;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

function extractAudio(pcm, sampleRate) {
  const windowLength = 2 * Math.floor(sampleRate / 30);
  const fftSize = 2 ** Math.ceil(Math.log2(windowLength));
  const window = Float32Array.from({length: windowLength}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / windowLength));
  const maxMel = Math.log1p(sampleRate / 1400);
  const banks = [MEL_BINS, ZOOM_MEL_BINS].map(count => {
    const filters = Array.from({length: count}, () => []);
    for (let bin = 1; bin < fftSize / 2; bin++) {
      const position = Math.log1p(bin * sampleRate / fftSize / 700) * (count + 1) / maxMel;
      for (let band = Math.max(0, Math.floor(position) - 1); band <= Math.min(count - 1, Math.floor(position)); band++) {
        filters[band].push([bin, Math.max(0, 1 - Math.abs(position - (band + 1)))]);
      }
    }
    return filters;
  });
  const bands = [];
  const zoomSpectrum = [];
  const frames = Math.ceil(pcm.length / sampleRate * FPS);
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let frame = 0; frame < frames; frame++) {
    const center = Math.round(frame * sampleRate / FPS);
    const values = new Float32Array(fftSize);
    for (let i = 0; i < window.length; i++) {
      const offset = center + i - windowLength / 2;
      const index = offset < 0 ? -offset : offset >= pcm.length ? 2 * (pcm.length - 1) - offset : offset;
      values[i] = (pcm[index] ?? 0) * window[i];
    }
    const power = fftPower(values);
    const [colors, zoom] = banks.map(filters => filters.map(filter =>
      Math.log(1e-9 + filter.reduce((sum, [bin, weight]) => sum + power[bin] * weight, 0))));
    minimum = Math.min(minimum, ...colors);
    maximum = Math.max(maximum, ...colors);
    bands.push(colors);
    zoomSpectrum.push(zoom);
  }
  const scale = Math.max(maximum - minimum, 1e-8);
  const normalized = bands.map(frame => frame.map(value => (value - minimum) / scale));
  return {bands: normalized, peaks: normalized.map(frame => Math.max(...frame)), levels: zoomLevels(zoomSpectrum)};
}

function zoomLevels(spectrum) {
  const all = spectrum.flat().sort((a, b) => a - b);
  const floor = percentile(all, 0.02);
  const scale = Math.max(percentile(all, 0.98) - floor, 1e-8);
  const values = spectrum.map(frame => {
    const sorted = [...frame].sort((a, b) => a - b);
    return percentile(sorted.map(value => clamp((value - floor) / scale, 0, 1)), 0.75);
  });
  const window = Math.min(values.length, Math.max(1, Math.round(FPS * ZOOM.smoothSeconds)));
  const smoothed = values.map((_, index) => {
    const start = Math.max(0, index - Math.floor(window / 2));
    const end = Math.min(values.length, index + Math.ceil(window / 2));
    return values.slice(start, end).reduce((sum, value) => sum + value, 0) / (end - start);
  });
  const sorted = [...smoothed].sort((a, b) => a - b);
  const lower = percentile(sorted, 0.05);
  const range = percentile(sorted, 0.95) - lower;
  if (range < 1e-3) return new Array(values.length).fill(0);
  const signal = smoothed.map(value => clamp((value - lower) / range, 0, 1));
  const ordered = [...signal].sort((a, b) => a - b);
  const [low, high] = ZOOM.thresholds.map(share => percentile(ordered, share));
  const hold = Math.round(ZOOM.holdSeconds * FPS);
  const direct = value => value > high ? 2 : value > low ? 1 : 0;
  let level = direct(signal[0]);
  let lastChange = 0;
  return signal.map((value, index) => {
    if (index - lastChange < hold) return level;
    const next = direct(value);
    if (next !== level) lastChange = index;
    level = next;
    return level;
  });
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
    this.input = new Float32Array(SPATIAL + MEL_BINS + ZOOM.crops.length);
    const dimensions = [this.input.length, 64, 48, 32, 3];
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
    const rate = step < 640 ? 0.0035 : 0.0014;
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

function sampleGrid(values, width, height, stride, channel, x, y) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fractionX = x - x0;
  const top = values[(y0 * width + x0) * stride + channel] * (1 - fractionX)
    + values[(y0 * width + x1) * stride + channel] * fractionX;
  const bottom = values[(y1 * width + x0) * stride + channel] * (1 - fractionX)
    + values[(y1 * width + x1) * stride + channel] * fractionX;
  return top * (1 - y + y0) + bottom * (y - y0);
}

function makeTargets(image, motion) {
  const size = GRID_X * GRID_Y;
  const gray = Float32Array.from({length: size}, (_, index) => {
    const x = (index % GRID_X) * (image.width - 1) / (GRID_X - 1);
    const y = Math.floor(index / GRID_X) * (image.height - 1) / (GRID_Y - 1);
    return [0.2126, 0.7152, 0.0722].reduce((sum, weight, c) =>
      sum + weight * sampleGrid(image.data, image.width, image.height, 4, c, x, y), 0);
  });
  const edge = gray.map((_, index) => {
    const x = index % GRID_X;
    const y = Math.floor(index / GRID_X);
    const dx = gray[index + (x < GRID_X - 1 ? 1 : 0)] - gray[index - (x > 0 ? 1 : 0)];
    const dy = gray[index + (y < GRID_Y - 1 ? GRID_X : 0)] - gray[index - (y > 0 ? GRID_X : 0)];
    return Math.hypot(dx, dy);
  });
  const maximum = Math.max(1e-8, ...edge);
  const importance = edge.map(value => 0.3 + value / maximum);
  const edgeCutoff = percentile([...edge].sort((a, b) => a - b), 0.4);
  const smoothAreas = edge.map((_, index) => {
    const x = index % GRID_X;
    const y = Math.floor(index / GRID_X);
    let hits = 0;
    let total = 0;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const weight = 1 / (1 + dx * dx + dy * dy);
        const neighbor = clamp(y + dy, 0, GRID_Y - 1) * GRID_X + clamp(x + dx, 0, GRID_X - 1);
        if (edge[neighbor] <= edgeCutoff) hits += weight;
        total += weight;
      }
    }
    return hits / total;
  });
  const cutoff = percentile([...smoothAreas].sort((a, b) => a - b), 0.60);
  const regionSpan = Math.max(...smoothAreas) - cutoff;
  const region = smoothAreas.map(value => regionSpan < 1e-6 ? 0 : Math.max(0, (value - cutoff) / regionSpan) ** 0.35);
  const targets = ZOOM.crops.map(crop => {
    const trainingRatio = 1 - (1 - crop / 512) * Math.min(1.3, motion / 2);
    const pixels = new Float32Array(size * 3);
    const areas = new Float32Array(size);
    for (let index = 0; index < size; index++) {
      const x = 0.5 + (index % GRID_X / (GRID_X - 1) - 0.5) * trainingRatio;
      const y = 0.5 + (Math.floor(index / GRID_X) / (GRID_Y - 1) - 0.5) * trainingRatio;
      for (let c = 0; c < 3; c++) {
        pixels[index * 3 + c] = sampleGrid(image.data, image.width, image.height, 4, c, x * (image.width - 1), y * (image.height - 1)) / 255;
      }
      areas[index] = sampleGrid(region, GRID_X, GRID_Y, 1, 0, x * (GRID_X - 1), y * (GRID_Y - 1));
    }
    return {pixels, areas};
  });
  return {targets, importance};
}

function setAudioInput(network, audio, frame) {
  network.input.set(audio.bands[frame], SPATIAL);
  const offset = SPATIAL + MEL_BINS;
  network.input.fill(0, offset);
  network.input[offset + audio.levels[frame]] = 1;
}

function train(network, audio, targets, importance, random, progress) {
  const grid = Array.from({length: GRID_X * GRID_Y}, (_, index) => {
    const encoded = new Float32Array(SPATIAL);
    encodePosition(encoded, (index % GRID_X) * 2 / (GRID_X - 1) - 1, Math.floor(index / GRID_X) * 2 / (GRID_Y - 1) - 1);
    return encoded;
  });
  const samples = [0, 1, 2].flatMap(level => {
    const frames = audio.levels.map((value, index) => value === level ? index : -1).filter(index => index >= 0);
    for (let i = frames.length - 1; i > 0; i--) {
      const other = Math.floor(random() * (i + 1));
      [frames[i], frames[other]] = [frames[other], frames[i]];
    }
    return frames.slice(0, 20);
  });
  const batchSize = 100;
  const steps = 900;
  for (let step = 1; step <= steps; step++) {
    const frame = samples[Math.floor(random() * samples.length)];
    const {pixels} = targets[audio.levels[frame]];
    setAudioInput(network, audio, frame);
    for (let sample = 0; sample < batchSize; sample++) {
      const index = Math.floor(random() * grid.length);
      network.input.set(grid[index]);
      network.accumulate(pixels.subarray(index * 3, index * 3 + 3), importance[index]);
    }
    network.step(step, batchSize);
    if (step % 20 === 0) progress('Training the color network', 8 + 71 * step / steps);
  }
}

function paintStroke(pixels, coverage, x, y, endX, endY, radius, rgb, opacity) {
  const dx = endX - x;
  const dy = endY - y;
  const lengthSquared = Math.max(1e-6, dx * dx + dy * dy);
  const r = rgb[0] * 255;
  const g = rgb[1] * 255;
  const b = rgb[2] * 255;
  const left = Math.max(0, Math.floor(Math.min(x, endX) - radius));
  const right = Math.min(WIDTH - 1, Math.ceil(Math.max(x, endX) + radius));
  const top = Math.max(0, Math.floor(Math.min(y, endY) - radius));
  const bottom = Math.min(HEIGHT - 1, Math.ceil(Math.max(y, endY) + radius));
  for (let yy = top; yy <= bottom; yy++) {
    for (let xx = left; xx <= right; xx++) {
      const along = clamp(((xx - x) * dx + (yy - y) * dy) / lengthSquared, 0, 1);
      const distance = (x + dx * along - xx) ** 2 + (y + dy * along - yy) ** 2;
      if (distance >= radius * radius) continue;
      const strength = clamp((radius * radius - distance) / radius, 0, 1) * opacity;
      const point = yy * WIDTH + xx;
      const index = point * 4;
      coverage[point] += (255 - coverage[point]) * strength;
      pixels[index] += (r - pixels[index]) * strength;
      pixels[index + 1] += (g - pixels[index + 1]) * strength;
      pixels[index + 2] += (b - pixels[index + 2]) * strength;
    }
  }
}

function render(network, audio, targets, duration, settings, random, progress) {
  const canvas = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < canvas.length; i += 4) canvas[i + 3] = 255;
  const walkers = Array.from({length: 56}, (_, i) => ({
    x: ((i % 8 + random()) / 8) * (WIDTH - 1),
    y: ((Math.floor(i / 8) + random()) / 7) * (HEIGHT - 1),
    heading: random() * Math.PI * 2,
  }));
  const frames = [];
  const coverage = new Uint8ClampedArray(WIDTH * HEIGHT);
  const frameCount = Math.ceil(duration * FPS);
  const paintFrames = frameCount - Math.round(END_HOLD_SECONDS * FPS);
  const budget = Math.max(29000 + settings.density * 4500, (145 + settings.density * 80) * paintFrames);
  const firstPass = Math.round(Math.min(1900, budget * 0.07));
  let attempted = 0;
  for (let frame = 0; frame < paintFrames; frame++) {
    const soundFrame = Math.min(frame, audio.bands.length - 1);
    const peak = frame < audio.bands.length ? audio.peaks[soundFrame] : 0;
    const intensity = clamp(peak * settings.motion / 2, 0, 1);
    const areas = targets[audio.levels[soundFrame]].areas;
    setAudioInput(network, audio, soundFrame);
    const endOfFrame = Math.round(firstPass + (budget - firstPass) * (frame + 1) / paintFrames);
    const strokes = endOfFrame - attempted;
    for (let stroke = 0; stroke < strokes; stroke++) {
      const walker = walkers[(attempted + stroke) % walkers.length];
      if (random() < 0.14) {
        // Extra strokes favor underpainted areas without substituting the source image.
        let best = 256;
        for (let attempt = 0; attempt < 4; attempt++) {
          const x = random() * (WIDTH - 1);
          const y = random() * (HEIGHT - 1);
          const ink = coverage[Math.floor(y) * WIDTH + Math.floor(x)];
          if (ink >= best) continue;
          best = ink;
          walker.x = x;
          walker.y = y;
        }
      }
      const gx = Math.round(walker.x * (GRID_X - 1) / (WIDTH - 1));
      const gy = Math.round(walker.y * (GRID_Y - 1) / (HEIGHT - 1));
      const area = areas[gy * GRID_X + gx];
      const weight = area >= 0.7 ? 1 : area;
      const spread = (0.02 + 2 * intensity) * (0.28 + 0.72 * weight);
      const noise = (random() + random() + random() + random() - 2) * Math.sqrt(3);
      walker.heading += noise * spread;
      // A minimum travel distance keeps quiet and very short clips painting.
      const distance = Math.max(2.8, (0.3 + 20 * intensity) * (0.30 + 0.70 * weight) * 0.58);
      let x = walker.x + Math.cos(walker.heading) * distance;
      let y = walker.y + Math.sin(walker.heading) * distance;
      if (x < 0 || x > WIDTH - 1) {
        x = x < 0 ? -x : 2 * (WIDTH - 1) - x;
        walker.heading = Math.PI - walker.heading;
      }
      if (y < 0 || y > HEIGHT - 1) {
        y = y < 0 ? -y : 2 * (HEIGHT - 1) - y;
        walker.heading = -walker.heading;
      }
      encodePosition(network.input, 2 * walker.x / (WIDTH - 1) - 1, 2 * walker.y / (HEIGHT - 1) - 1);
      const rgb = network.forward();
      const radius = (0.95 + 0.30 * settings.width + 1.38 * intensity) * (0.75 + 0.25 * weight);
      const opacity = 0.68 + 0.22 * weight;
      paintStroke(canvas, coverage, walker.x, walker.y, x, y, radius, rgb, opacity);
      walker.x = x;
      walker.y = y;
    }
    attempted = endOfFrame;
    frames.push(canvas.slice().buffer);
    if (frame % 4 === 0) progress('Painting to the music', 80 + 19 * (frame + 1) / paintFrames);
  }
  while (frames.length < frameCount) frames.push(frames.at(-1));
  return {frames, duration, width: WIDTH, height: HEIGHT, fps: FPS};
}

export function generatePainting(image, pcm, sampleRate, settings, progress = () => {}) {
  if (!pcm.length || !image.width || !image.height) throw new Error('The studio needs an image and a playable audio excerpt.');
  const random = randomGenerator(1729);
  progress('Reading the music', 4);
  const audio = extractAudio(pcm, sampleRate);
  if (settings.motion === 0) {
    audio.bands = audio.bands.map(() => new Float32Array(MEL_BINS));
    audio.levels.fill(0);
  }
  const duration = Math.max(MIN_VISUAL_SECONDS, pcm.length / sampleRate + END_HOLD_SECONDS);
  const network = new ColorNetwork(random);
  const {targets, importance} = makeTargets(image, settings.motion);
  train(network, audio, targets, importance, random, progress);
  return render(network, audio, targets, duration, settings, random, progress);
}
